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
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"gxShell/backend/backup"
	"gxShell/backend/config"
	sshmanager "gxShell/backend/ssh"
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

	payload := `{"name":"Web01","host":"10.0.0.5","port":2222,"username":"root","authType":"password","password":"super-secret-value","color":"red","endpointId":"old"}`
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
	if !created.HasPassword || created.Color != "red" || created.EndpointID != sshmanager.EndpointID(created.Profile, types.Profile{}) {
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
	if bytes.Contains(onDisk, []byte("endpointId")) {
		t.Fatal("derived endpoint ID was persisted")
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
	var updated ProfileView
	if err := json.NewDecoder(resp.Body).Decode(&updated); err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || updated.EndpointID != created.EndpointID {
		t.Fatalf("rename and color update should preserve endpoint: %d %q", resp.StatusCode, updated.EndpointID)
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

func TestMobileProfileSavesEnforceSingleHop(t *testing.T) {
	srv, info, _ := newTestServer(t)
	routes := srv.routes()
	save := func(method, path string, profile types.Profile, want int) {
		t.Helper()
		body, err := json.Marshal(profile)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(method, path, bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+info.Token)
		response := httptest.NewRecorder()
		routes.ServeHTTP(response, req)
		if response.Code != want {
			t.Fatalf("%s %s returned %d: %s", method, path, response.Code, response.Body.String())
		}
	}
	edge := types.Profile{ID: "edge", Name: "Edge", Host: "edge.test", Username: "ops"}
	jump := types.Profile{ID: "jump", Name: "Jump", Host: "jump.test", Username: "ops"}
	app := types.Profile{ID: "app", Name: "App", Host: "app.test", Username: "ops", ProxyJumpID: jump.ID}
	if err := srv.store.SaveProfiles([]types.Profile{edge, jump, app}); err != nil {
		t.Fatal(err)
	}

	// Reject both adding another hop outside the existing route and editing its gateway.
	db := types.Profile{Name: "DB", Host: "db.test", Username: "ops", ProxyJumpID: app.ID}
	save(http.MethodPost, "/api/profiles", db, http.StatusBadRequest)
	jump.ProxyJumpID = edge.ID
	save(http.MethodPut, "/api/profiles/jump", jump, http.StatusBadRequest)
	stored, err := srv.store.ListProfiles()
	if err != nil || len(stored) != 3 || stored[1].ProxyJumpID != "" {
		t.Fatalf("rejected route changed stored profiles: %v, %v", stored, err)
	}

	// An older client could save this chain. Allow clearing the middle hop.
	if err := srv.store.SaveProfiles([]types.Profile{edge, jump, app}); err != nil {
		t.Fatal(err)
	}
	jump.ProxyJumpID = ""
	save(http.MethodPut, "/api/profiles/jump", jump, http.StatusOK)
	db.ProxyJumpID = jump.ID
	save(http.MethodPost, "/api/profiles", db, http.StatusCreated)
}

func TestMobileConnectRejectsChangedOrInvalidJumpBeforeDial(t *testing.T) {
	srv, _, _ := newTestServer(t)
	jump := types.Profile{ID: "gateway", Host: "127.0.0.1", Port: 2222, Username: "ops"}
	target := types.Profile{ID: "target", Host: "127.0.0.1", Port: 2223, Username: "ops", ProxyJumpID: jump.ID}
	if err := srv.store.SaveProfiles([]types.Profile{target, jump}); err != nil {
		t.Fatal(err)
	}
	list := httptest.NewRecorder()
	srv.handleListProfiles(list, nil)
	var views []ProfileView
	if err := json.Unmarshal(list.Body.Bytes(), &views); err != nil || len(views) != 2 || views[0].EndpointID != sshmanager.EndpointID(target, jump) {
		t.Fatalf("unexpected resolved targets: %v %v", views, err)
	}
	oldEndpoint := views[0].EndpointID
	for _, change := range []string{"host", "username", "port", "gateway", "missing", "nested"} {
		t.Run(change, func(t *testing.T) {
			p, j := target, jump
			expected := oldEndpoint
			switch change {
			case "host":
				p.Host = "localhost"
			case "username":
				p.Username = "other"
			case "port":
				p.Port++
			case "gateway":
				j.Port++
			case "missing":
				p.ProxyJumpID = "removed"
				expected = "" // legacy client
			case "nested":
				j.ProxyJumpID = "other-gateway"
				expected = ""
			}
			if err := srv.store.SaveProfiles([]types.Profile{p, j}); err != nil {
				t.Fatal(err)
			}
			payload, err := json.Marshal(map[string]string{"profileId": p.ID, "endpointId": expected})
			if err != nil {
				t.Fatal(err)
			}
			response := httptest.NewRecorder()
			srv.handleConnect(response, httptest.NewRequest(http.MethodPost, "/api/sessions/connect", bytes.NewReader(payload)))
			if response.Code != http.StatusConflict || srv.ActiveSessionCount() != 0 {
				t.Fatalf("got %d %s", response.Code, response.Body.String())
			}
		})
	}
}

func TestCommandProfileUsesLiveColorOnlyForConnectedRoute(t *testing.T) {
	p := types.Profile{ID: "one", Host: "one.invalid", Port: 22, Username: "ops", Color: "red"}
	connected := types.SessionInfo{ProfileID: p.ID, EndpointID: sshmanager.EndpointID(p, types.Profile{})}
	if target := sshmanager.CurrentCommandTarget(connected, []types.Profile{p}); target.ProfileEndpointID != connected.EndpointID || !target.Production {
		t.Fatal("changed production tag was ignored")
	}
	p.Host = "two.invalid"
	if target := sshmanager.CurrentCommandTarget(connected, []types.Profile{p}); target.ProfileEndpointID == connected.EndpointID || target.Production {
		t.Fatal("new target's tag applied to a different connection")
	}
	connected.Color = "red"
	if target := sshmanager.CurrentCommandTarget(connected, nil); target.ProfileEndpointID != "" || !target.Production {
		t.Fatal("lost original tag when a profile was removed")
	}
}

func TestLastConnectedIgnoresRenamedRoute(t *testing.T) {
	srv, _, _ := newTestServer(t)
	p := types.Profile{ID: "one", Host: "one.test", Username: "ops", ProxyJumpID: "jump"}
	jump := types.Profile{ID: "jump", Host: "first.test"}
	original := sshmanager.EndpointID(p, jump)
	jump.Host = "next.test"
	if err := srv.store.SaveProfiles([]types.Profile{p, jump}); err != nil {
		t.Fatal(err)
	}
	srv.touchLastConnected(p.ID, original)
	profiles, err := srv.store.ListProfiles()
	if err != nil || !profiles[0].LastConnectedAt.IsZero() {
		t.Fatal("old connection updated the new route", err)
	}
	srv.touchLastConnected(p.ID, sshmanager.EndpointID(p, jump))
	profiles, err = srv.store.ListProfiles()
	if err != nil || profiles[0].LastConnectedAt.IsZero() {
		t.Fatal("current connection activity missing", err)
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

func TestBackupPreservesSeparateJumpRoutes(t *testing.T) {
	src, _, _ := newTestServer(t)
	first := types.Profile{ID: "g1", Name: "West", Username: "ops", Host: "west.test", Port: 22}
	second := types.Profile{ID: "g2", Name: "East", Username: "ops", Host: "east.test", Port: 22}
	west := types.Profile{ID: "db1", Name: "West DB", Username: "ops", Host: "10.0.0.1", Port: 22, ProxyJumpID: first.ID}
	east := west
	east.ID, east.Name, east.ProxyJumpID = "db2", "East DB", second.ID
	alias := west
	alias.ID, alias.Name = "db3", "West DB alias"
	if err := src.store.SaveProfiles([]types.Profile{west, east, first, second, alias}); err != nil {
		t.Fatal(err)
	}
	if err := src.store.SaveCommands([]types.CommandTemplate{}); err != nil {
		t.Fatal(err)
	}
	const passphrase = "backup route test"
	export, err := src.ExportBackup(passphrase, false, false)
	if err != nil {
		t.Fatal(err)
	}
	data := []byte(export.Data)
	dst, _, _ := newTestServer(t)
	preview, err := dst.PreviewBackup(data, passphrase, "keep")
	if err != nil || preview.Profiles != 5 || preview.Skipped != 0 {
		t.Fatalf("initial restore: %d profiles, %d skipped, %v", preview.Profiles, preview.Skipped, err)
	}
	if _, err := dst.ApplyBackup(preview.Token); err != nil {
		t.Fatal(err)
	}
	stored, err := dst.store.ListProfiles()
	if err != nil || len(stored) != 5 {
		t.Fatalf("restored profiles: %d, %v", len(stored), err)
	}
	for _, p := range stored {
		if p.EndpointID != "" {
			t.Fatalf("derived endpoint persisted for %s", p.Name)
		}
	}
	if stored[0].ProxyJumpID != stored[2].ID || stored[1].ProxyJumpID != stored[3].ID || stored[4].ProxyJumpID != stored[2].ID {
		t.Fatal("jump references changed during restore")
	}
	// Leave only the west route and both gateways, with their new local IDs.
	if err := dst.store.SaveProfiles([]types.Profile{stored[0], stored[2], stored[3]}); err != nil {
		t.Fatal(err)
	}
	preview, err = dst.PreviewBackup(data, passphrase, "keep")
	if err != nil || preview.Profiles != 1 || preview.Skipped != 4 || len(preview.Changes) != 5 || preview.Changes[1].Action != "add" {
		t.Fatalf("expected only East DB to be added: %+v, %v", preview.Changes, err)
	}
	first.Host = "changed.test"
	if err := dst.store.SaveProfiles([]types.Profile{first}); err != nil {
		t.Fatal(err)
	}
	if _, err := dst.PreviewBackup(data, passphrase, "keep"); err == nil || !strings.Contains(err.Error(), "jump host changed") {
		t.Fatalf("redirected route allowed: %v", err)
	}
	preview, err = dst.PreviewBackup(data, passphrase, "copy")
	if err != nil || preview.Profiles != 5 || preview.Skipped != 0 {
		t.Fatalf("copy with conflicting gateway ID: %+v, %v", preview.Changes, err)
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
	for _, kind := range []string{"mobile:prompt", "mobile:prompt-closed"} {
		_, payload, err := conn.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var event struct {
			Type string
			Data PendingPrompt
		}
		if err := json.Unmarshal(payload, &event); err != nil || event.Type != kind || event.Data.ID != prompts[0].ID {
			t.Fatalf("expected %s for %s, got %s", kind, prompts[0].ID, payload)
		}
	}
}

func TestPromptExpirationClosesPendingDialog(t *testing.T) {
	var events []wsEnvelope
	broker := NewPromptBroker(func(event string, data any) {
		events = append(events, wsEnvelope{Type: event, Data: data})
	})
	broker.timeout = time.Millisecond
	if broker.ConfirmHostKey("host.test:22", "SHA256:abc") || len(broker.List()) != 0 {
		t.Fatal("expired prompt remained active")
	}
	if len(events) != 2 || events[0].Type != "mobile:prompt" || events[1].Type != "mobile:prompt-closed" {
		t.Fatalf("expected prompt lifecycle events, got %+v", events)
	}
	id := events[0].Data.(PendingPrompt).ID
	if id == "" || events[1].Data.(map[string]string)["id"] != id || broker.Resolve(id, true, nil) == nil {
		t.Fatal("closed prompt ID did not match or was accepted again")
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
