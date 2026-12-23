package core

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"gxShell/backend/backup"
	"gxShell/backend/config"
	"gxShell/backend/docker"
	"gxShell/backend/document"
	"gxShell/backend/monitor"
	"gxShell/backend/services"
	sftpmanager "gxShell/backend/sftp"
	sshmanager "gxShell/backend/ssh"
	"gxShell/backend/types"
	"gxShell/mobile/core/webui"

	"github.com/coder/websocket"
	"golang.org/x/crypto/ssh"
)

const (
	authCookieName     = "gxshell_mobile_token"
	defaultListenAddr  = "127.0.0.1:0"
	defaultSSHTimeout  = 15
	defaultMonitorSec  = 5
	maxJSONBodyBytes   = 2 * 1024 * 1024
	maxPrivateKeyBytes = 128 * 1024
	maxSFTPReadBytes   = 512 * 1024
	wsPingInterval     = 25 * time.Second
)

type Config struct {
	DataDir      string
	ListenAddr   string
	MasterKeyHex string
}

type StartInfo struct {
	URL     string `json:"url"`
	BaseURL string `json:"baseUrl"`
	Addr    string `json:"addr"`
	Port    int    `json:"port"`
	Token   string `json:"token"`
}

type ProfileView struct {
	types.Profile
	HasPassword   bool `json:"hasPassword"`
	HasPassphrase bool `json:"hasPassphrase"`
	HasPrivateKey bool `json:"hasPrivateKey"`
}

type ProfileInput struct {
	types.Profile
	PrivateKeyContent string `json:"privateKeyContent,omitempty"`
	ClearPassword     bool   `json:"clearPassword,omitempty"`
	ClearPassphrase   bool   `json:"clearPassphrase,omitempty"`
	ClearPrivateKey   bool   `json:"clearPrivateKey,omitempty"`
}

type wsEnvelope struct {
	Type string `json:"type"`
	Data any    `json:"data,omitempty"`
}

type wsClientMsg struct {
	Type      string `json:"type"`
	SessionID string `json:"sessionId,omitempty"`
	Data      string `json:"data,omitempty"`
	Cols      int    `json:"cols,omitempty"`
	Rows      int    `json:"rows,omitempty"`
}

type wsClient struct {
	conn   *websocket.Conn
	send   chan []byte
	ctx    context.Context
	cancel context.CancelFunc
}

type Server struct {
	cfg            Config
	token          string
	knownHostsPath string

	store   *config.Store
	vault   *SecretVault
	ssh     *sshmanager.Manager
	sftp    *sftpmanager.Manager
	monitor *monitor.Manager
	docker  *docker.Manager
	svcs    *services.Manager
	buf     *OutputBuffer
	prompts *PromptBroker

	documentSaveMu sync.Mutex
	dataMu         sync.Mutex
	backupMu       sync.Mutex
	pendingBackup  *pendingBackupPlan

	ctx    context.Context
	cancel context.CancelFunc

	wsMu    sync.Mutex
	clients map[*wsClient]struct{}

	httpMu     sync.Mutex
	httpServer *http.Server
	listener   net.Listener
	info       StartInfo
	closed     bool
}

func generateToken() (string, error) {
	b := make([]byte, 32)
	if _, err := io.ReadFull(rand.Reader, b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func NewServer(cfg Config) (*Server, error) {
	if strings.TrimSpace(cfg.DataDir) == "" {
		return nil, errors.New("dataDir is required")
	}
	if strings.TrimSpace(cfg.ListenAddr) == "" {
		cfg.ListenAddr = defaultListenAddr
	}
	if err := os.MkdirAll(cfg.DataDir, 0700); err != nil {
		return nil, err
	}
	store, err := config.NewStoreAt(cfg.DataDir)
	if err != nil {
		return nil, err
	}
	vault, err := NewSecretVault(cfg.DataDir, cfg.MasterKeyHex)
	if err != nil {
		return nil, err
	}
	token, err := generateToken()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	s := &Server{
		cfg:            cfg,
		token:          token,
		knownHostsPath: filepath.Join(cfg.DataDir, "known_hosts"),
		store:          store,
		vault:          vault,
		buf:            NewOutputBuffer(maxOutputBufferBytes),
		ctx:            ctx,
		cancel:         cancel,
		clients:        make(map[*wsClient]struct{}),
	}
	s.prompts = NewPromptBroker(s.broadcast)
	s.ssh = sshmanager.NewManager(s.knownHostsPath, s.handleSSHEvent, s.prompts.ConfirmHostKey)
	s.ssh.SetHostKeyChangeConfirm(s.prompts.ConfirmHostKeyChange)
	s.ssh.SetKeyboardInteractivePrompt(s.prompts.KeyboardInteractive)
	s.sftp = sftpmanager.NewManager(s.ssh, s.broadcast)
	s.monitor = monitor.NewManager(s.ssh, s.broadcast)
	s.docker = docker.NewManager(s.ssh)
	s.svcs = services.NewManager(s.ssh)
	s.ssh.SetOnClosed(func(sessionID string) {
		s.monitor.Stop(sessionID)
		s.sftp.InvalidateClient(sessionID)
		s.buf.Clear(sessionID)
	})
	return s, nil
}

func (s *Server) Start() (StartInfo, error) {
	s.httpMu.Lock()
	defer s.httpMu.Unlock()
	if s.listener != nil {
		return s.info, nil
	}
	ln, err := net.Listen("tcp", s.cfg.ListenAddr)
	if err != nil {
		return StartInfo{}, err
	}
	tcpAddr := ln.Addr().(*net.TCPAddr)
	host := tcpAddr.IP.String()
	if host == "0.0.0.0" || host == "::" || host == "" {
		host = "127.0.0.1"
	}
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	baseURL := fmt.Sprintf("http://%s:%d", host, tcpAddr.Port)
	info := StartInfo{
		URL:     baseURL + "/?token=" + s.token,
		BaseURL: baseURL,
		Addr:    ln.Addr().String(),
		Port:    tcpAddr.Port,
		Token:   s.token,
	}
	srv := &http.Server{
		Handler:           s.routes(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	s.listener = ln
	s.httpServer = srv
	s.info = info

	go func() {
		_ = srv.Serve(ln)
	}()
	return info, nil
}

func (s *Server) ActiveSessionCount() int {
	return len(s.ssh.List())
}

func (s *Server) Close() error {
	s.httpMu.Lock()
	if s.closed {
		s.httpMu.Unlock()
		return nil
	}
	s.closed = true
	srv := s.httpServer
	s.httpMu.Unlock()

	s.prompts.CancelAll()
	s.monitor.StopAll()
	s.sftp.Shutdown()
	s.ssh.Shutdown()
	s.cancel()

	s.wsMu.Lock()
	for c := range s.clients {
		c.cancel()
		_ = c.conn.Close(websocket.StatusGoingAway, "server shutting down")
		delete(s.clients, c)
	}
	s.wsMu.Unlock()

	if srv != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		return srv.Shutdown(ctx)
	}
	return nil
}

func (s *Server) handleSSHEvent(event string, data any) {
	if event == "terminal:data" {
		if m, ok := data.(map[string]any); ok {
			sid, _ := m["sessionId"].(string)
			chunk, _ := m["data"].(string)
			if sid != "" && chunk != "" {
				s.buf.Append(sid, chunk)
			}
		}
	}
	s.broadcast(event, data)
}

func (s *Server) broadcast(event string, data any) {
	payload, err := json.Marshal(wsEnvelope{Type: event, Data: data})
	if err != nil {
		return
	}
	s.wsMu.Lock()
	defer s.wsMu.Unlock()
	for c := range s.clients {
		select {
		case c.send <- payload:
		default:
			// Slow client; drop non-critical broadcast frame instead of blocking SSH IO.
		}
	}
}

func (s *Server) tokenMatch(candidate string) bool {
	if candidate == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(candidate), []byte(s.token)) == 1
}

func (s *Server) isAuthorized(r *http.Request) bool {
	if c, err := r.Cookie(authCookieName); err == nil && s.tokenMatch(c.Value) {
		return true
	}
	authz := r.Header.Get("Authorization")
	if strings.HasPrefix(authz, "Bearer ") {
		if s.tokenMatch(strings.TrimSpace(strings.TrimPrefix(authz, "Bearer "))) {
			return true
		}
	}
	return false
}

func (s *Server) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !s.isAuthorized(r) {
			writeJSONError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		next(w, r)
	}
}

func (s *Server) routes() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/health", s.requireAuth(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":       true,
			"sessions": s.ActiveSessionCount(),
		})
	}))

	mux.HandleFunc("GET /api/profiles", s.requireAuth(s.handleListProfiles))
	mux.HandleFunc("POST /api/profiles", s.requireAuth(s.handleCreateProfile))
	mux.HandleFunc("PUT /api/profiles/{id}", s.requireAuth(s.handleUpdateProfile))
	mux.HandleFunc("DELETE /api/profiles/{id}", s.requireAuth(s.handleDeleteProfile))

	mux.HandleFunc("GET /api/commands", s.requireAuth(s.handleListCommands))
	mux.HandleFunc("POST /api/commands", s.requireAuth(s.handleSaveCommand))
	mux.HandleFunc("DELETE /api/commands/{id}", s.requireAuth(s.handleDeleteCommand))

	mux.HandleFunc("POST /api/backup/preview", s.requireAuth(s.handleBackupPreview))
	mux.HandleFunc("POST /api/backup/apply", s.requireAuth(s.handleBackupApply))
	mux.HandleFunc("POST /api/backup/export", s.requireAuth(s.handleBackupExport))

	mux.HandleFunc("GET /api/known-hosts", s.requireAuth(s.handleListKnownHosts))
	mux.HandleFunc("DELETE /api/known-hosts", s.requireAuth(s.handleRemoveKnownHost))

	mux.HandleFunc("GET /api/sessions", s.requireAuth(s.handleListSessions))
	mux.HandleFunc("POST /api/sessions/connect", s.requireAuth(s.handleConnect))
	mux.HandleFunc("POST /api/sessions/quick-connect", s.requireAuth(s.handleQuickConnect))
	mux.HandleFunc("POST /api/sessions/{id}/disconnect", s.requireAuth(s.handleDisconnect))
	mux.HandleFunc("POST /api/sessions/{id}/resize", s.requireAuth(s.handleResize))
	mux.HandleFunc("POST /api/sessions/{id}/write", s.requireAuth(s.handleWrite))
	mux.HandleFunc("GET /api/sessions/{id}/metrics", s.requireAuth(s.handleMetrics))

	mux.HandleFunc("GET /api/sessions/{id}/sftp/list", s.requireAuth(s.handleSFTPList))
	mux.HandleFunc("GET /api/sessions/{id}/sftp/read", s.requireAuth(s.handleSFTPRead))
	mux.HandleFunc("POST /api/sessions/{id}/sftp/write", s.requireAuth(s.handleSFTPWrite))
	mux.HandleFunc("POST /api/sessions/{id}/sftp/mkdir", s.requireAuth(s.handleSFTPMkdir))
	mux.HandleFunc("DELETE /api/sessions/{id}/sftp", s.requireAuth(s.handleSFTPDelete))

	mux.HandleFunc("GET /api/sessions/{id}/docker", s.requireAuth(s.handleDockerList))
	mux.HandleFunc("POST /api/sessions/{id}/docker/{cid}/{action}", s.requireAuth(s.handleDockerAction))
	mux.HandleFunc("GET /api/sessions/{id}/docker/{cid}/logs", s.requireAuth(s.handleDockerLogs))

	mux.HandleFunc("GET /api/sessions/{id}/services", s.requireAuth(s.handleServicesList))
	mux.HandleFunc("POST /api/sessions/{id}/services/{unit}/{action}", s.requireAuth(s.handleServiceAction))
	mux.HandleFunc("GET /api/sessions/{id}/services/{unit}/logs", s.requireAuth(s.handleServiceLogs))

	mux.HandleFunc("GET /api/prompts", s.requireAuth(s.handleListPrompts))
	mux.HandleFunc("POST /api/prompts/{id}", s.requireAuth(s.handleResolvePrompt))

	mux.HandleFunc("GET /ws", s.requireAuth(s.handleWS))

	distFS, hasIndex := webui.FS()
	var fileServer http.Handler
	if hasIndex {
		fileServer = http.FileServer(http.FS(distFS))
	}

	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if tok := r.URL.Query().Get("token"); tok != "" {
			if s.tokenMatch(tok) {
				http.SetCookie(w, &http.Cookie{
					Name:     authCookieName,
					Value:    s.token,
					Path:     "/",
					HttpOnly: true,
					SameSite: http.SameSiteStrictMode,
				})
				cleanPath := r.URL.Path
				if cleanPath == "" {
					cleanPath = "/"
				}
				http.Redirect(w, r, cleanPath, http.StatusFound)
				return
			}
			writeJSONError(w, http.StatusUnauthorized, "invalid token")
			return
		}
		if !hasIndex {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = io.WriteString(w, webui.FallbackHTML)
			return
		}
		reqPath := strings.TrimPrefix(r.URL.Path, "/")
		if reqPath != "" {
			if _, err := fs.Stat(distFS, reqPath); err == nil {
				fileServer.ServeHTTP(w, r)
				return
			}
		}
		// SPA fallback to index.html
		r2 := r.Clone(r.Context())
		r2.URL.Path = "/"
		fileServer.ServeHTTP(w, r2)
	})

	return securityHeaders(mux)
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "no-referrer")
		next.ServeHTTP(w, r)
	})
}

func managedKeysDir(dataDir string) string {
	return filepath.Clean(filepath.Join(dataDir, "imported-keys"))
}

func isManagedKeyPath(dataDir, rawPath string) bool {
	if strings.TrimSpace(rawPath) == "" {
		return false
	}
	absDir, err1 := filepath.Abs(managedKeysDir(dataDir))
	absPath, err2 := filepath.Abs(filepath.Clean(rawPath))
	if err1 != nil || err2 != nil {
		return false
	}
	if !strings.HasPrefix(strings.ToLower(absPath), strings.ToLower(absDir+string(filepath.Separator))) {
		return false
	}
	rel, err := filepath.Rel(absDir, absPath)
	if err != nil || strings.Contains(rel, string(filepath.Separator)) || rel == ".." || strings.HasPrefix(rel, "..") {
		return false
	}
	return strings.HasSuffix(strings.ToLower(rel), ".key")
}

func validatePrivateKeyPEM(raw, passphrase string) ([]byte, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, errors.New("private key content is empty")
	}
	data := []byte(trimmed + "\n")
	if len(data) > maxPrivateKeyBytes {
		return nil, errors.New("private key exceeds 128 KiB")
	}
	block, _ := pem.Decode(data)
	if block == nil || !strings.Contains(block.Type, "PRIVATE KEY") {
		return nil, errors.New("invalid PEM private key")
	}
	if passphrase != "" {
		if _, err := ssh.ParseRawPrivateKeyWithPassphrase(data, []byte(passphrase)); err != nil {
			return nil, fmt.Errorf("failed to parse encrypted private key: %w", err)
		}
	} else {
		if _, err := ssh.ParseRawPrivateKey(data); err != nil {
			var missing *ssh.PassphraseMissingError
			if !errors.As(err, &missing) {
				return nil, fmt.Errorf("invalid private key: %w", err)
			}
		}
	}
	return data, nil
}

func (s *Server) toProfileView(p types.Profile) ProfileView {
	hasKey := false
	if isManagedKeyPath(s.cfg.DataDir, p.PrivateKeyPath) {
		if info, err := os.Stat(p.PrivateKeyPath); err == nil && info.Mode().IsRegular() && info.Size() > 0 {
			hasKey = true
		}
	}
	p.Password = ""
	p.PrivateKeyPassphrase = ""
	p.PrivateKeyPath = ""
	return ProfileView{
		Profile:       p,
		HasPassword:   s.vault.HasPassword(p.ID),
		HasPassphrase: s.vault.HasPassphrase(p.ID),
		HasPrivateKey: hasKey,
	}
}

func (s *Server) handleListProfiles(w http.ResponseWriter, _ *http.Request) {
	profiles, err := s.store.ListProfiles()
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, err.Error())
		return
	}
	views := make([]ProfileView, 0, len(profiles))
	for _, p := range profiles {
		views = append(views, s.toProfileView(p))
	}
	writeJSON(w, http.StatusOK, views)
}

func normalizeProfile(p *types.Profile) error {
	p.Name = strings.TrimSpace(p.Name)
	p.Host = strings.TrimSpace(p.Host)
	p.Username = strings.TrimSpace(p.Username)
	p.Group = strings.TrimSpace(p.Group)
	if p.Name == "" || p.Host == "" || p.Username == "" {
		return errors.New("name, host and username are required")
	}
	if p.Port <= 0 || p.Port > 65535 {
		p.Port = 22
	}
	if p.AuthType == "" {
		p.AuthType = types.AuthPassword
	}
	p.CliEnabled = false
	p.LegacyAIEnabled = false
	p.CliTrustUntil = time.Time{}
	p.CliTrustMode = ""
	p.LegacyAIAlias = ""
	return nil
}

// Called with dataMu held. Publish keys, credentials and profile metadata
// together so a failed profile save cannot replace an existing key.
func (s *Server) saveProfiles(profiles []types.Profile, updates map[string]string, keyID string, keyBytes []byte) error {
	names := []string{"profiles.json", vaultFileName}
	after := make(map[string][]byte)
	if len(keyBytes) > 0 {
		name := "imported-keys/" + keyID + ".key"
		names = append(names, name)
		after[name] = keyBytes
	}
	before, err := s.store.SnapshotFiles(names...)
	if err != nil {
		return err
	}
	for i := range profiles {
		profiles[i].Password = ""
		profiles[i].PrivateKeyPassphrase = ""
	}
	after["profiles.json"], err = json.MarshalIndent(profiles, "", "  ")
	if err != nil {
		return err
	}
	return s.commitFiles(before, after, updates)
}

func (s *Server) removeUnusedKey(path string, profiles []types.Profile) {
	if !isManagedKeyPath(s.cfg.DataDir, path) {
		return
	}
	for _, profile := range profiles {
		if filepath.Clean(profile.PrivateKeyPath) == filepath.Clean(path) {
			return
		}
	}
	_ = os.Remove(path)
}

func (s *Server) handleCreateProfile(w http.ResponseWriter, r *http.Request) {
	var in ProfileInput
	if err := decodeJSON(r, &in); err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	p := in.Profile
	if err := normalizeProfile(&p); err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	p.ID = types.NewID("profile")
	now := time.Now().UTC()
	p.CreatedAt = now
	p.UpdatedAt = now
	pw, pp := p.Password, p.PrivateKeyPassphrase
	p.Password = ""
	p.PrivateKeyPassphrase = ""

	if p.PrivateKeyPath != "" && !isManagedKeyPath(s.cfg.DataDir, p.PrivateKeyPath) {
		writeJSONError(w, http.StatusBadRequest, "privateKeyPath must be managed via PEM upload or backup import")
		return
	}
	var keyBytes []byte
	if strings.TrimSpace(in.PrivateKeyContent) != "" {
		var kErr error
		keyBytes, kErr = validatePrivateKeyPEM(in.PrivateKeyContent, pp)
		if kErr != nil {
			writeJSONError(w, http.StatusBadRequest, kErr.Error())
			return
		}
	}

	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	if len(keyBytes) > 0 {
		p.PrivateKeyPath = filepath.Join(managedKeysDir(s.cfg.DataDir), p.ID+".key")
		p.AuthType = types.AuthPrivateKey
	}
	p.RememberPassword = pw != "" || pp != ""
	updates := map[string]string{"pw:" + p.ID: pw, "pp:" + p.ID: pp}
	profiles, err := s.store.ListProfiles()
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, err.Error())
		return
	}
	profiles = append(profiles, p)
	if err := s.saveProfiles(profiles, updates, p.ID, keyBytes); err != nil {
		writeJSONError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, s.toProfileView(p))
}

func (s *Server) handleUpdateProfile(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var in ProfileInput
	if err := decodeJSON(r, &in); err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	profiles, err := s.store.ListProfiles()
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, err.Error())
		return
	}
	idx := -1
	for i := range profiles {
		if profiles[i].ID == id {
			idx = i
			break
		}
	}
	if idx < 0 {
		writeJSONError(w, http.StatusNotFound, "profile not found")
		return
	}
	next := in.Profile
	if err := normalizeProfile(&next); err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	next.ID = id
	next.CreatedAt = profiles[idx].CreatedAt
	next.UpdatedAt = time.Now().UTC()
	next.LastConnectedAt = profiles[idx].LastConnectedAt
	pw, pp := next.Password, next.PrivateKeyPassphrase
	next.Password = ""
	next.PrivateKeyPassphrase = ""

	prevKeyPath := profiles[idx].PrivateKeyPath
	if next.PrivateKeyPath != "" && next.PrivateKeyPath != prevKeyPath && !isManagedKeyPath(s.cfg.DataDir, next.PrivateKeyPath) {
		writeJSONError(w, http.StatusBadRequest, "privateKeyPath must be managed via PEM upload or backup import")
		return
	}
	if next.PrivateKeyPath == "" && !in.ClearPrivateKey {
		next.PrivateKeyPath = prevKeyPath
	}
	var keyBytes []byte
	if strings.TrimSpace(in.PrivateKeyContent) != "" {
		ppCheck := pp
		if ppCheck == "" && !in.ClearPassphrase {
			ppCheck = s.vault.GetPassphrase(id)
		}
		var kErr error
		keyBytes, kErr = validatePrivateKeyPEM(in.PrivateKeyContent, ppCheck)
		if kErr != nil {
			writeJSONError(w, http.StatusBadRequest, kErr.Error())
			return
		}
		next.PrivateKeyPath = filepath.Join(managedKeysDir(s.cfg.DataDir), id+".key")
		next.AuthType = types.AuthPrivateKey
	} else if in.ClearPrivateKey {
		next.PrivateKeyPath = ""
	}

	updates := map[string]string{}
	if in.ClearPassword {
		updates["pw:"+id] = ""
	} else if pw != "" {
		updates["pw:"+id] = pw
	}
	if in.ClearPassphrase {
		updates["pp:"+id] = ""
	} else if pp != "" {
		updates["pp:"+id] = pp
	}
	hasPassword := !in.ClearPassword && (pw != "" || s.vault.HasPassword(id))
	hasPassphrase := !in.ClearPassphrase && (pp != "" || s.vault.HasPassphrase(id))
	next.RememberPassword = hasPassword || hasPassphrase
	profiles[idx] = next
	if err := s.saveProfiles(profiles, updates, id, keyBytes); err != nil {
		writeJSONError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if prevKeyPath != next.PrivateKeyPath {
		s.removeUnusedKey(prevKeyPath, profiles)
	}
	writeJSON(w, http.StatusOK, s.toProfileView(next))
}

func (s *Server) handleDeleteProfile(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	profiles, err := s.store.ListProfiles()
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, err.Error())
		return
	}
	next := make([]types.Profile, 0, len(profiles))
	var removedKeyPath string
	found := false
	for _, p := range profiles {
		if p.ID == id {
			found = true
			removedKeyPath = p.PrivateKeyPath
			continue
		}
		if p.ProxyJumpID == id {
			p.ProxyJumpID = ""
		}
		next = append(next, p)
	}
	if !found {
		writeJSONError(w, http.StatusNotFound, "profile not found")
		return
	}
	updates := map[string]string{"pw:" + id: "", "pp:" + id: ""}
	if err := s.saveProfiles(next, updates, "", nil); err != nil {
		writeJSONError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.removeUnusedKey(removedKeyPath, next)
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}

func (s *Server) handleListCommands(w http.ResponseWriter, _ *http.Request) {
	cmds, err := s.store.ListCommands()
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, cmds)
}

func (s *Server) handleSaveCommand(w http.ResponseWriter, r *http.Request) {
	var cmd types.CommandTemplate
	if err := decodeJSON(r, &cmd); err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	cmd.Name = strings.TrimSpace(cmd.Name)
	cmd.Command = strings.TrimSpace(cmd.Command)
	if cmd.Name == "" || cmd.Command == "" {
		writeJSONError(w, http.StatusBadRequest, "name and command are required")
		return
	}
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	cmds, err := s.store.ListCommands()
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, err.Error())
		return
	}
	now := time.Now().UTC()
	if cmd.ID == "" {
		cmd.ID = types.NewID("cmd")
		cmd.CreatedAt = now
		cmd.UpdatedAt = now
		cmds = append(cmds, cmd)
	} else {
		updated := false
		for i := range cmds {
			if cmds[i].ID == cmd.ID {
				cmd.CreatedAt = cmds[i].CreatedAt
				cmd.UpdatedAt = now
				cmds[i] = cmd
				updated = true
				break
			}
		}
		if !updated {
			cmd.CreatedAt = now
			cmd.UpdatedAt = now
			cmds = append(cmds, cmd)
		}
	}
	if err := s.store.SaveCommands(cmds); err != nil {
		writeJSONError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, cmd)
}

func (s *Server) handleDeleteCommand(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	cmds, err := s.store.ListCommands()
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, err.Error())
		return
	}
	next := make([]types.CommandTemplate, 0, len(cmds))
	for _, c := range cmds {
		if c.ID != id {
			next = append(next, c)
		}
	}
	if err := s.store.SaveCommands(next); err != nil {
		writeJSONError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}

func (s *Server) handleBackupPreview(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, backup.MaxFileBytes+1024*1024)
	if err := r.ParseMultipartForm(4 * 1024 * 1024); err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid multipart upload: "+err.Error())
		return
	}
	passphrase := r.FormValue("passphrase")
	policy := r.FormValue("policy")
	file, _, err := r.FormFile("file")
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "missing backup file")
		return
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, backup.MaxFileBytes+1))
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	if len(data) > backup.MaxFileBytes {
		writeJSONError(w, http.StatusRequestEntityTooLarge, "backup exceeds 50 MiB")
		return
	}
	preview, err := s.PreviewBackup(data, passphrase, policy)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, preview)
}

func (s *Server) handleBackupApply(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Token string `json:"token"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	res, err := s.ApplyBackup(body.Token)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleBackupExport(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Passphrase         string `json:"passphrase"`
		IncludeSecrets     bool   `json:"includeSecrets"`
		IncludePrivateKeys bool   `json:"includePrivateKeys"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	out, err := s.ExportBackup(body.Passphrase, body.IncludeSecrets, body.IncludePrivateKeys)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleListKnownHosts(w http.ResponseWriter, _ *http.Request) {
	entries, err := s.ssh.ListKnownHosts()
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, entries)
}

func (s *Server) handleRemoveKnownHost(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Hosts       string `json:"hosts"`
		Fingerprint string `json:"fingerprint"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.ssh.RemoveKnownHost(body.Hosts, body.Fingerprint); err != nil {
		writeJSONError(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}

func (s *Server) handleQuickConnect(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name              string `json:"name"`
		Host              string `json:"host"`
		Port              int    `json:"port"`
		Username          string `json:"username"`
		AuthType          string `json:"authType"`
		Password          string `json:"password,omitempty"`
		Passphrase        string `json:"passphrase,omitempty"`
		PrivateKeyContent string `json:"privateKeyContent,omitempty"`
		Cols              int    `json:"cols,omitempty"`
		Rows              int    `json:"rows,omitempty"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	if strings.TrimSpace(body.Name) == "" {
		body.Name = strings.TrimSpace(body.Host)
	}
	p := types.Profile{
		ID:                   types.NewID("quick"),
		Name:                 body.Name,
		Host:                 body.Host,
		Port:                 body.Port,
		Username:             body.Username,
		AuthType:             types.AuthType(body.AuthType),
		Password:             body.Password,
		PrivateKeyPassphrase: body.Passphrase,
	}
	if err := normalizeProfile(&p); err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	if strings.TrimSpace(body.PrivateKeyContent) != "" {
		keyBytes, kErr := validatePrivateKeyPEM(body.PrivateKeyContent, body.Passphrase)
		if kErr != nil {
			writeJSONError(w, http.StatusBadRequest, kErr.Error())
			return
		}
		tmpFile, tErr := os.CreateTemp(s.cfg.DataDir, ".gxshell-qk-*.key")
		if tErr != nil {
			writeJSONError(w, http.StatusInternalServerError, tErr.Error())
			return
		}
		tmpPath := tmpFile.Name()
		defer os.Remove(tmpPath)
		modeErr := tmpFile.Chmod(0600)
		_, wErr := tmpFile.Write(keyBytes)
		cErr := tmpFile.Close()
		if err := errors.Join(modeErr, wErr, cErr); err != nil {
			writeJSONError(w, http.StatusInternalServerError, err.Error())
			return
		}
		p.PrivateKeyPath = tmpPath
		p.AuthType = types.AuthPrivateKey
	}
	cols, rows := body.Cols, body.Rows
	if cols <= 0 {
		cols = 80
	}
	if rows <= 0 {
		rows = 24
	}
	info, err := s.ssh.ConnectViaJump(p, types.Profile{}, defaultSSHTimeout, cols, rows)
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.monitor.Start(info.ID, defaultMonitorSec)
	writeJSON(w, http.StatusOK, info)
}

func (s *Server) handleSFTPList(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	remotePath := r.URL.Query().Get("path")
	if remotePath == "" {
		remotePath = "."
	}
	list, err := s.sftp.ListRemoteDir(id, remotePath)
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, err.Error())
		return
	}
	sort.Slice(list, func(i, j int) bool {
		if list[i].IsDir != list[j].IsDir {
			return list[i].IsDir
		}
		return strings.ToLower(list[i].Name) < strings.ToLower(list[j].Name)
	})
	if list == nil {
		list = []types.RemoteFile{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"path":  remotePath,
		"files": list,
	})
}

func (s *Server) handleSFTPRead(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	remotePath := r.URL.Query().Get("path")
	if remotePath == "" {
		writeJSONError(w, http.StatusBadRequest, "path is required")
		return
	}
	data, err := s.sftp.ReadRemoteFile(id, remotePath, maxSFTPReadBytes)
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, err.Error())
		return
	}
	isBinary := document.Validate(data) != nil
	content := ""
	if !isBinary {
		content = string(data)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"path":    remotePath,
		"content": content,
		"size":    len(data),
		"binary":  isBinary,
		"version": document.Version(data),
	})
}

func (s *Server) handleSFTPWrite(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Path            string `json:"path"`
		Content         string `json:"content"`
		CreateBackup    bool   `json:"createBackup"`
		ExpectedVersion string `json:"expectedVersion"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	remotePath := body.Path
	if remotePath == "" {
		writeJSONError(w, http.StatusBadRequest, "path is required")
		return
	}
	if body.ExpectedVersion == "" {
		writeJSONError(w, http.StatusPreconditionRequired, "reopen the remote file to verify its version")
		return
	}
	if len(body.Content) > maxSFTPReadBytes {
		writeJSONError(w, http.StatusRequestEntityTooLarge, "text exceeds the 512 KiB editor limit")
		return
	}
	s.documentSaveMu.Lock()
	result, err := s.sftp.SaveText(id, remotePath, body.Content, body.ExpectedVersion, body.CreateBackup, maxSFTPReadBytes)
	s.documentSaveMu.Unlock()
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, err.Error())
		return
	}
	if result.Conflict {
		writeJSONError(w, http.StatusConflict, "remote document changed since opening")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": result.Saved, "backupPath": result.BackupPath, "version": result.Version})
}

func (s *Server) handleSFTPMkdir(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Path string `json:"path"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	if strings.TrimSpace(body.Path) == "" {
		writeJSONError(w, http.StatusBadRequest, "path is required")
		return
	}
	if err := s.sftp.CreateRemoteDir(id, body.Path); err != nil {
		writeJSONError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleSFTPDelete(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	remotePath := r.URL.Query().Get("path")
	if remotePath == "" || remotePath == "/" || remotePath == "." {
		writeJSONError(w, http.StatusBadRequest, "refusing to delete empty or root path")
		return
	}
	if err := s.sftp.DeleteRemoteFile(id, remotePath); err != nil {
		writeJSONError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}

func (s *Server) handleListSessions(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.ssh.List())
}

func (s *Server) fillSecrets(p *types.Profile) {
	if p.Password == "" {
		p.Password = s.vault.GetPassword(p.ID)
	}
	if p.PrivateKeyPassphrase == "" {
		p.PrivateKeyPassphrase = s.vault.GetPassphrase(p.ID)
	}
}

func (s *Server) handleConnect(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ProfileID  string `json:"profileId"`
		Password   string `json:"password,omitempty"`
		Passphrase string `json:"passphrase,omitempty"`
		Cols       int    `json:"cols,omitempty"`
		Rows       int    `json:"rows,omitempty"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	profiles, err := s.store.ListProfiles()
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, err.Error())
		return
	}
	var target *types.Profile
	byID := make(map[string]types.Profile, len(profiles))
	for i := range profiles {
		byID[profiles[i].ID] = profiles[i]
		if profiles[i].ID == body.ProfileID {
			cp := profiles[i]
			target = &cp
		}
	}
	if target == nil {
		writeJSONError(w, http.StatusNotFound, "profile not found")
		return
	}
	if body.Password != "" {
		target.Password = body.Password
	}
	if body.Passphrase != "" {
		target.PrivateKeyPassphrase = body.Passphrase
	}
	s.fillSecrets(target)

	var jump types.Profile
	if target.ProxyJumpID != "" {
		if j, ok := byID[target.ProxyJumpID]; ok {
			jump = j
			s.fillSecrets(&jump)
		}
	}
	cols, rows := body.Cols, body.Rows
	if cols <= 0 {
		cols = 80
	}
	if rows <= 0 {
		rows = 24
	}
	info, err := s.ssh.ConnectViaJump(*target, jump, defaultSSHTimeout, cols, rows)
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.monitor.Start(info.ID, defaultMonitorSec)
	go s.touchLastConnected(target.ID)
	writeJSON(w, http.StatusOK, info)
}

func (s *Server) touchLastConnected(profileID string) {
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	profiles, err := s.store.ListProfiles()
	if err != nil {
		return
	}
	for i := range profiles {
		if profiles[i].ID == profileID {
			profiles[i].LastConnectedAt = time.Now().UTC()
			_ = s.store.SaveProfiles(profiles)
			return
		}
	}
}

func (s *Server) handleDisconnect(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.ssh.Disconnect(id); err != nil {
		writeJSONError(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"disconnected": true})
}

func (s *Server) handleResize(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Cols int `json:"cols"`
		Rows int `json:"rows"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.ssh.Resize(id, body.Cols, body.Rows); err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleWrite(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Data string `json:"data"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.ssh.Write(id, body.Data); err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleMetrics(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	writeJSON(w, http.StatusOK, s.monitor.Latest(id))
}

func (s *Server) handleDockerList(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	all := r.URL.Query().Get("all") == "1" || r.URL.Query().Get("all") == "true"
	list, err := s.docker.ListContainers(id, all)
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, err.Error())
		return
	}
	if list == nil {
		list = []types.ContainerInfo{}
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleDockerAction(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	cid := r.PathValue("cid")
	action := r.PathValue("action")
	var err error
	switch action {
	case "exec":
		label, cmd, err := docker.ExecTerminalCommand(cid, r.URL.Query().Get("name"))
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, err.Error())
			return
		}
		info, err := s.ssh.OpenAttachedCommandSession(id, label, cmd, 80, 24)
		if err != nil {
			writeJSONError(w, http.StatusBadGateway, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, info)
		return
	case "start":
		err = s.docker.StartContainer(id, cid)
	case "stop":
		err = s.docker.StopContainer(id, cid)
	case "restart":
		err = s.docker.RestartContainer(id, cid)
	default:
		writeJSONError(w, http.StatusBadRequest, "unsupported docker action")
		return
	}
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleDockerLogs(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	cid := r.PathValue("cid")
	tail := 150
	if raw := r.URL.Query().Get("tail"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 && n <= 2000 {
			tail = n
		}
	}
	logs, err := s.docker.ContainerLogs(id, cid, tail)
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"logs": logs})
}

func (s *Server) handleServicesList(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	list, err := s.svcs.ListServices(id)
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, err.Error())
		return
	}
	if list == nil {
		list = []types.ServiceInfo{}
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleServiceAction(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	unit := r.PathValue("unit")
	action := r.PathValue("action")
	switch action {
	case "start", "stop", "restart", "reload":
	default:
		writeJSONError(w, http.StatusBadRequest, "unsupported service action")
		return
	}
	force := r.URL.Query().Get("force") == "1" || r.URL.Query().Get("force") == "true"
	res, err := s.svcs.ServiceActionVerified(id, unit, action, force)
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleServiceLogs(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	unit := r.PathValue("unit")
	lines := 150
	if raw := r.URL.Query().Get("lines"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 && n <= 2000 {
			lines = n
		}
	}
	logs, err := s.svcs.ServiceLogs(id, unit, lines)
	if err != nil {
		writeJSONError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"logs": logs})
}

func (s *Server) handleListPrompts(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.prompts.List())
}

func (s *Server) handleResolvePrompt(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Approved bool     `json:"approved"`
		Answers  []string `json:"answers,omitempty"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.prompts.Resolve(id, body.Approved, body.Answers); err != nil {
		writeJSONError(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	conn.SetReadLimit(512 * 1024)
	wsCtx, wsCancel := context.WithCancel(s.ctx)
	client := &wsClient{
		conn:   conn,
		send:   make(chan []byte, 256),
		ctx:    wsCtx,
		cancel: wsCancel,
	}
	s.wsMu.Lock()
	s.clients[client] = struct{}{}
	s.wsMu.Unlock()

	defer func() {
		wsCancel()
		s.wsMu.Lock()
		delete(s.clients, client)
		s.wsMu.Unlock()
		_ = conn.Close(websocket.StatusNormalClosure, "")
	}()

	// Writer + keepalive ping goroutine
	go func() {
		pingTicker := time.NewTicker(wsPingInterval)
		defer pingTicker.Stop()
		for {
			select {
			case <-wsCtx.Done():
				return
			case <-pingTicker.C:
				pingCtx, cancel := context.WithTimeout(wsCtx, 5*time.Second)
				err := conn.Ping(pingCtx)
				cancel()
				if err != nil {
					wsCancel()
					return
				}
			case msg := <-client.send:
				writeCtx, cancel := context.WithTimeout(wsCtx, 10*time.Second)
				err := conn.Write(writeCtx, websocket.MessageText, msg)
				cancel()
				if err != nil {
					wsCancel()
					return
				}
			}
		}
	}()

	// Push any currently pending prompts right on connect.
	for _, p := range s.prompts.List() {
		if raw, mErr := json.Marshal(wsEnvelope{Type: "mobile:prompt", Data: p}); mErr == nil {
			select {
			case client.send <- raw:
			default:
			}
		}
	}

	for {
		_, payload, err := conn.Read(wsCtx)
		if err != nil {
			return
		}
		var msg wsClientMsg
		if err := json.Unmarshal(payload, &msg); err != nil {
			continue
		}
		switch msg.Type {
		case "terminal:input":
			if msg.SessionID != "" && msg.Data != "" {
				if err := s.ssh.Write(msg.SessionID, msg.Data); err != nil {
					raw, _ := json.Marshal(wsEnvelope{Type: "terminal:error", Data: map[string]string{
						"sessionId": msg.SessionID, "error": err.Error(),
					}})
					select {
					case client.send <- raw:
					case <-wsCtx.Done():
						return
					}
				}
			}
		case "terminal:resize":
			if msg.SessionID != "" && msg.Cols > 0 && msg.Rows > 0 {
				_ = s.ssh.Resize(msg.SessionID, msg.Cols, msg.Rows)
			}
		case "terminal:subscribe":
			if msg.SessionID != "" {
				if snap := s.buf.Snapshot(msg.SessionID); snap != "" {
					if raw, mErr := json.Marshal(wsEnvelope{
						Type: "terminal:data",
						Data: map[string]any{"sessionId": msg.SessionID, "data": snap, "replay": true},
					}); mErr == nil {
						select {
						case client.send <- raw:
						default:
						}
					}
				}
			}
		}
	}
}

func decodeJSON(r *http.Request, out any) error {
	dec := json.NewDecoder(io.LimitReader(r.Body, maxJSONBodyBytes))
	return dec.Decode(out)
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeJSONError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
