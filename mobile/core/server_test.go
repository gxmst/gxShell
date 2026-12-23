package core

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"encoding/pem"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/cookiejar"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"gxShell/backend/backup"
	"gxShell/backend/config"
	"gxShell/backend/types"

	"github.com/coder/websocket"
	"golang.org/x/crypto/ssh"
)

func newTestServer(t *testing.T) (*Server, StartInfo, *http.Client) {
	t.Helper()
	srv, err := NewServer(Config{DataDir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = srv.Close() })
	info, err := srv.Start()
	if err != nil {
		t.Fatal(err)
	}
	jar, _ := cookiejar.New(nil)
	client := &http.Client{Jar: jar, Timeout: 10 * time.Second}
	return srv, info, client
}

func TestAuthCookieAndRejection(t *testing.T) {
	_, info, client := newTestServer(t)

	// Unauthenticated API call fails with 401.
	resp, err := client.Get(info.BaseURL + "/api/health")
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", resp.StatusCode)
	}

	// Wrong token query fails with 401.
	resp, err = client.Get(info.BaseURL + "/?token=wrong")
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 with wrong token, got %d", resp.StatusCode)
	}

	// Valid tokenized launch URL sets HttpOnly cookie and grants access.
	resp, err = client.Get(info.URL)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	resp, err = client.Get(info.BaseURL + "/api/health")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 after token exchange, got %d", resp.StatusCode)
	}
}

func TestProfileCRUDSecretIsolation(t *testing.T) {
	srv, info, client := newTestServer(t)
	auth := "Bearer " + info.Token

	payload := `{"name":"Web01","host":"10.0.0.5","port":2222,"username":"root","authType":"password","password":"super-secret-value","color":"red"}`
	req, _ := http.NewRequest("POST", info.BaseURL+"/api/profiles", strings.NewReader(payload))
	req.Header.Set("Authorization", auth)
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create failed: %d %s", resp.StatusCode, string(raw))
	}
	if strings.Contains(string(raw), "super-secret-value") {
		t.Fatalf("secret leaked in create response: %s", string(raw))
	}
	var created ProfileView
	if err := json.Unmarshal(raw, &created); err != nil {
		t.Fatal(err)
	}
	if !created.HasPassword || created.Color != "red" {
		t.Fatalf("unexpected created profile: %+v", created)
	}

	// Verify profiles.json on disk contains no plaintext password.
	onDisk, err := os.ReadFile(filepath.Join(srv.cfg.DataDir, "profiles.json"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(onDisk), "super-secret-value") {
		t.Fatal("plaintext password leaked into profiles.json")
	}

	// Verify secrets.enc exists and is encrypted (no plaintext).
	encDisk, err := os.ReadFile(filepath.Join(srv.cfg.DataDir, vaultFileName))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(encDisk, []byte("super-secret-value")) {
		t.Fatal("plaintext password leaked into secrets.enc")
	}
	if got := srv.vault.GetPassword(created.ID); got != "super-secret-value" {
		t.Fatalf("vault password mismatch: %q", got)
	}

	// Update host without sending password preserves existing secret.
	upd := `{"name":"Web01-renamed","host":"10.0.0.5","port":2222,"username":"root","authType":"password","color":"amber"}`
	req, _ = http.NewRequest("PUT", info.BaseURL+"/api/profiles/"+created.ID, strings.NewReader(upd))
	req.Header.Set("Authorization", auth)
	req.Header.Set("Content-Type", "application/json")
	resp, err = client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("update failed: %d", resp.StatusCode)
	}
	if got := srv.vault.GetPassword(created.ID); got != "super-secret-value" {
		t.Fatalf("update wiped saved password: %q", got)
	}

	// Delete removes both profile and vault secret.
	req, _ = http.NewRequest("DELETE", info.BaseURL+"/api/profiles/"+created.ID, nil)
	req.Header.Set("Authorization", auth)
	resp, err = client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if srv.vault.HasPassword(created.ID) {
		t.Fatal("vault still holds deleted profile password")
	}
}

func TestBackupImportRoundTrip(t *testing.T) {
	srv, info, client := newTestServer(t)
	auth := "Bearer " + info.Token

	pass := "mobile import passphrase"
	payload := backup.Payload{
		Format:         backup.Format,
		CreatedAt:      time.Now().UTC(),
		IncludesSecret: true,
		Settings:       config.DefaultSettings(),
		Profiles: []types.Profile{
			{ID: "jump1", Name: "Bastion", Host: "jump.example.test", Port: 22, Username: "ops", AuthType: types.AuthPassword, Password: "jump-pw-value"},
			{ID: "app1", Name: "App", Host: "app.example.test", Port: 22, Username: "ubuntu", AuthType: types.AuthPrivateKey, ProxyJumpID: "jump1", PrivateKeyPassphrase: "key-pp-value"},
		},
		Commands: []types.CommandTemplate{
			{ID: "cmd1", Name: "Disk Free", Command: "df -h", Category: "Ops"},
		},
		PrivateKeys: map[string][]byte{
			"app1": []byte("-----BEGIN OPENSSH PRIVATE KEY-----\nTEST\n-----END OPENSSH PRIVATE KEY-----\n"),
		},
		KnownHosts: "jump.example.test ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl\n",
	}
	plain, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	env, err := backup.Encrypt(plain, pass)
	if err != nil {
		t.Fatal(err)
	}
	fileBytes, err := json.Marshal(env)
	if err != nil {
		t.Fatal(err)
	}

	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	_ = mw.WriteField("passphrase", pass)
	_ = mw.WriteField("policy", "keep")
	fw, err := mw.CreateFormFile("file", "desktop.gxbak")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = fw.Write(fileBytes)
	_ = mw.Close()

	req, _ := http.NewRequest("POST", info.BaseURL+"/api/backup/preview", &body)
	req.Header.Set("Authorization", auth)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("preview failed: %d %s", resp.StatusCode, string(raw))
	}
	if strings.Contains(string(raw), "jump-pw-value") || strings.Contains(string(raw), "key-pp-value") {
		t.Fatalf("preview leaked credentials: %s", string(raw))
	}
	var preview BackupPreview
	if err := json.Unmarshal(raw, &preview); err != nil {
		t.Fatal(err)
	}
	if preview.Profiles != 2 || preview.Commands != 1 || preview.PrivateKeys != 1 || preview.KnownHosts != 1 {
		t.Fatalf("unexpected preview: %+v", preview)
	}

	applyBody, _ := json.Marshal(map[string]string{"token": preview.Token})
	req, _ = http.NewRequest("POST", info.BaseURL+"/api/backup/apply", bytes.NewReader(applyBody))
	req.Header.Set("Authorization", auth)
	req.Header.Set("Content-Type", "application/json")
	resp, err = client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("apply failed: %d", resp.StatusCode)
	}

	profiles, err := srv.store.ListProfiles()
	if err != nil || len(profiles) != 2 {
		t.Fatalf("expected 2 profiles, got %+v (err=%v)", profiles, err)
	}
	var bastionID string
	for _, p := range profiles {
		if p.Name == "Bastion" {
			bastionID = p.ID
			if srv.vault.GetPassword(p.ID) != "jump-pw-value" {
				t.Fatal("missing bastion password in vault")
			}
		}
	}
	for _, p := range profiles {
		if p.Name == "App" {
			if p.ProxyJumpID != bastionID {
				t.Fatalf("expected ProxyJumpID=%q, got %q", bastionID, p.ProxyJumpID)
			}
			if srv.vault.GetPassphrase(p.ID) != "key-pp-value" {
				t.Fatal("missing app key passphrase in vault")
			}
			if _, statErr := os.Stat(p.PrivateKeyPath); statErr != nil {
				t.Fatalf("imported private key missing at %q: %v", p.PrivateKeyPath, statErr)
			}
		}
	}
	kh, err := os.ReadFile(srv.knownHostsPath)
	if err != nil || !strings.Contains(string(kh), "jump.example.test") {
		t.Fatalf("expected merged known_hosts, got %q (err=%v)", string(kh), err)
	}
}

func TestPromptBrokerAndWSReplay(t *testing.T) {
	srv, info, _ := newTestServer(t)

	// Buffer output and subscribe via authenticated WebSocket.
	srv.buf.Append("sess-1", "hello from buffer\r\n")

	wsURL := "ws" + strings.TrimPrefix(info.BaseURL, "http") + "/ws"
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	headers := http.Header{"Authorization": []string{"Bearer " + info.Token}}
	conn, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{HTTPHeader: headers})
	if err != nil {
		t.Fatalf("ws dial failed: %v", err)
	}
	defer conn.Close(websocket.StatusNormalClosure, "")

	sub, _ := json.Marshal(wsClientMsg{Type: "terminal:subscribe", SessionID: "sess-1"})
	if err := conn.Write(ctx, websocket.MessageText, sub); err != nil {
		t.Fatal(err)
	}
	_, msg, err := conn.Read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(msg), "hello from buffer") {
		t.Fatalf("expected replayed buffer chunk, got %s", string(msg))
	}

	// Prompt broker approve flow.
	done := make(chan bool, 1)
	go func() {
		done <- srv.prompts.ConfirmHostKey("host.test:22", "SHA256:abc")
	}()
	deadline := time.Now().Add(2 * time.Second)
	var prompts []PendingPrompt
	for time.Now().Before(deadline) {
		prompts = srv.prompts.List()
		if len(prompts) == 1 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if len(prompts) != 1 {
		t.Fatalf("expected 1 pending prompt, got %d", len(prompts))
	}
	if err := srv.prompts.Resolve(prompts[0].ID, true, nil); err != nil {
		t.Fatal(err)
	}
	if approved := <-done; !approved {
		t.Fatal("expected prompt approval to return true")
	}
}

func testEd25519PEM(t *testing.T) string {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	block, err := ssh.MarshalPrivateKey(priv, "mobile-test")
	if err != nil {
		t.Fatal(err)
	}
	return string(pem.EncodeToMemory(block))
}

func TestManagedKeyUploadRejectionAndCleanup(t *testing.T) {
	srv, info, client := newTestServer(t)
	auth := "Bearer " + info.Token

	// Reject arbitrary client-supplied privateKeyPath outside managed dir.
	badPayload := `{"name":"Bad","host":"10.0.0.2","port":22,"username":"root","authType":"privateKey","privateKeyPath":"/etc/passwd"}`
	req, _ := http.NewRequest("POST", info.BaseURL+"/api/profiles", strings.NewReader(badPayload))
	req.Header.Set("Authorization", auth)
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for unmanaged privateKeyPath, got %d", resp.StatusCode)
	}

	// Upload valid PEM private key.
	pemText := testEd25519PEM(t)
	bodyBytes, _ := json.Marshal(map[string]any{
		"name":              "KeyHost",
		"host":              "10.0.0.8",
		"port":              22,
		"username":          "ubuntu",
		"authType":          "privateKey",
		"privateKeyContent": pemText,
	})
	req, _ = http.NewRequest("POST", info.BaseURL+"/api/profiles", bytes.NewReader(bodyBytes))
	req.Header.Set("Authorization", auth)
	req.Header.Set("Content-Type", "application/json")
	resp, err = client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 for valid PEM upload, got %d %s", resp.StatusCode, string(raw))
	}
	var view ProfileView
	if err := json.Unmarshal(raw, &view); err != nil {
		t.Fatal(err)
	}
	if !view.HasPrivateKey {
		t.Fatalf("expected hasPrivateKey=true, got %+v", view)
	}
	if view.PrivateKeyPath != "" {
		t.Fatalf("expected privateKeyPath stripped from response, got %q", view.PrivateKeyPath)
	}

	managedFile := filepath.Join(managedKeysDir(srv.cfg.DataDir), view.ID+".key")
	if _, err := os.Stat(managedFile); err != nil {
		t.Fatalf("expected managed key at %q: %v", managedFile, err)
	}

	// Deleting profile removes the managed key file.
	req, _ = http.NewRequest("DELETE", info.BaseURL+"/api/profiles/"+view.ID, nil)
	req.Header.Set("Authorization", auth)
	resp, err = client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if _, err := os.Stat(managedFile); !os.IsNotExist(err) {
		t.Fatalf("expected managed key removed after delete, err=%v", err)
	}
}

func TestMobileImportRejectsStaleOrFailedSnapshots(t *testing.T) {
	src, _, _ := newTestServer(t)
	const pass = "test mobile snapshot"
	profile := types.Profile{ID: "one", Name: "demo", Host: "one.invalid", Username: "test", AuthType: types.AuthPrivateKey, PrivateKeyPath: filepath.Join(managedKeysDir(src.cfg.DataDir), "one.key")}
	if err := src.store.SaveProfiles([]types.Profile{profile}); err != nil {
		t.Fatal(err)
	}
	if err := src.vault.SetPassword(profile.ID, "test value"); err != nil {
		t.Fatal(err)
	}
	missing, err := src.ExportBackup(pass, true, true)
	if err != nil || len(missing.Warnings) != 1 {
		t.Fatalf("missing key should be reported: %v %v", missing.Warnings, err)
	}
	if err := writeFileAtomic(profile.PrivateKeyPath, []byte(testEd25519PEM(t)), 0600); err != nil {
		t.Fatal(err)
	}
	export, err := src.ExportBackup(pass, true, true)
	if err != nil || len(export.Warnings) != 0 {
		t.Fatalf("export: %v %v", export.Warnings, err)
	}
	for _, change := range []string{"profiles", "commands", "stage"} {
		t.Run(change, func(t *testing.T) {
			dst, _, _ := newTestServer(t)
			preview, err := dst.PreviewBackup([]byte(export.Data), pass, "keep")
			if err != nil {
				t.Fatal(err)
			}
			switch change {
			case "profiles":
				err = dst.store.SaveProfiles([]types.Profile{{ID: "recent"}})
			case "commands":
				err = dst.store.SaveCommands([]types.CommandTemplate{{ID: "recent"}})
			case "stage":
				err = os.WriteFile(managedKeysDir(dst.cfg.DataDir), []byte("not a directory"), 0600)
			}
			if err != nil {
				t.Fatal(err)
			}
			before, err := dst.store.SnapshotFiles("profiles.json", "commands.json", vaultFileName)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := dst.ApplyBackup(preview.Token); err == nil {
				t.Fatal("applied stale or incomplete plan")
			}
			after, err := dst.store.SnapshotFiles("profiles.json", "commands.json", vaultFileName)
			if err != nil {
				t.Fatal(err)
			}
			for name, original := range before {
				if !bytes.Equal(original, after[name]) {
					t.Errorf("changed %s after failure", name)
				}
			}
			if len(dst.vault.entries) != 0 {
				t.Fatal("staged vault entries leaked into memory")
			}
			keys, _ := filepath.Glob(filepath.Join(managedKeysDir(dst.cfg.DataDir), "*.key"))
			if len(keys) > 0 {
				t.Fatal("imported key survived failed commit")
			}
		})
	}
}

func TestBackupExportImportAndKnownHosts(t *testing.T) {
	srv, info, client := newTestServer(t)
	auth := "Bearer " + info.Token

	// Seed a profile with password + managed key + known host.
	pemText := testEd25519PEM(t)
	createBody, _ := json.Marshal(map[string]any{
		"name":              "ExportMe",
		"host":              "export.example.test",
		"port":              22,
		"username":          "ops",
		"authType":          "privateKey",
		"password":          "export-pw",
		"privateKeyContent": pemText,
	})
	req, _ := http.NewRequest("POST", info.BaseURL+"/api/profiles", bytes.NewReader(createBody))
	req.Header.Set("Authorization", auth)
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("seed profile failed: %d", resp.StatusCode)
	}

	khLine := "export.example.test ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl\n"
	if err := os.WriteFile(srv.knownHostsPath, []byte(khLine), 0600); err != nil {
		t.Fatal(err)
	}

	// List known hosts.
	req, _ = http.NewRequest("GET", info.BaseURL+"/api/known-hosts", nil)
	req.Header.Set("Authorization", auth)
	resp, err = client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	rawKH, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	var khEntries []sshmanagerKnownHostDTO
	if err := json.Unmarshal(rawKH, &khEntries); err != nil {
		t.Fatal(err)
	}
	if len(khEntries) != 1 || khEntries[0].Hosts != "export.example.test" {
		t.Fatalf("unexpected known_hosts: %+v", khEntries)
	}

	// Export encrypted .gxbak.
	exportBody, _ := json.Marshal(map[string]any{
		"passphrase":         "roundtrip export passphrase",
		"includeSecrets":     true,
		"includePrivateKeys": true,
	})
	req, _ = http.NewRequest("POST", info.BaseURL+"/api/backup/export", bytes.NewReader(exportBody))
	req.Header.Set("Authorization", auth)
	req.Header.Set("Content-Type", "application/json")
	resp, err = client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	rawExp, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("export failed: %d %s", resp.StatusCode, string(rawExp))
	}
	var exp BackupExportOutput
	if err := json.Unmarshal(rawExp, &exp); err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(exp.Filename, ".gxbak") || !strings.Contains(exp.Data, backup.Format) {
		t.Fatalf("unexpected export output: filename=%q", exp.Filename)
	}

	// Import into a brand new server.
	srv2, _, _ := newTestServer(t)
	prev, err := srv2.PreviewBackup([]byte(exp.Data), "roundtrip export passphrase", "keep")
	if err != nil {
		t.Fatalf("import preview failed: %v", err)
	}
	if prev.Profiles != 1 || prev.PrivateKeys != 1 || prev.KnownHosts != 1 {
		t.Fatalf("unexpected import preview: %+v", prev)
	}
	if _, err := srv2.ApplyBackup(prev.Token); err != nil {
		t.Fatalf("import apply failed: %v", err)
	}

	// Delete known host on source server.
	delKH, _ := json.Marshal(map[string]string{
		"hosts":       khEntries[0].Hosts,
		"fingerprint": khEntries[0].Fingerprint,
	})
	req, _ = http.NewRequest("DELETE", info.BaseURL+"/api/known-hosts", bytes.NewReader(delKH))
	req.Header.Set("Authorization", auth)
	req.Header.Set("Content-Type", "application/json")
	resp, err = client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("delete known host failed: %d", resp.StatusCode)
	}
	left, _ := srv.ssh.ListKnownHosts()
	if len(left) != 0 {
		t.Fatalf("expected 0 known hosts after delete, got %+v", left)
	}
}

type sshmanagerKnownHostDTO struct {
	Hosts       string `json:"hosts"`
	KeyType     string `json:"keyType"`
	Fingerprint string `json:"fingerprint"`
}
