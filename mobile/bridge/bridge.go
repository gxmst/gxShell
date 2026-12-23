// Package gxshellbridge exposes a minimal gomobile-compatible API for the
// Android foreground service to host the embedded gxShell Mobile core server.
package gxshellbridge

import (
	"encoding/json"
	"sync"

	"gxShell/mobile/core"
)

var (
	mu      sync.Mutex
	current *core.Server
	info    core.StartInfo
)

// Start launches the local gxShell Mobile core on 127.0.0.1:0 if not already
// running, and returns JSON {"url":"...","baseUrl":"...","addr":"...","port":...,"token":"..."}.
func Start(dataDir string, masterKeyHex string) (string, error) {
	mu.Lock()
	defer mu.Unlock()
	if current != nil {
		raw, err := json.Marshal(info)
		return string(raw), err
	}
	srv, err := core.NewServer(core.Config{
		DataDir:      dataDir,
		ListenAddr:   "127.0.0.1:0",
		MasterKeyHex: masterKeyHex,
	})
	if err != nil {
		return "", err
	}
	started, err := srv.Start()
	if err != nil {
		_ = srv.Close()
		return "", err
	}
	current = srv
	info = started
	raw, err := json.Marshal(started)
	if err != nil {
		_ = srv.Close()
		current = nil
		info = core.StartInfo{}
		return "", err
	}
	return string(raw), nil
}

// Stop shuts down the running local core server and closes all SSH sessions.
func Stop() error {
	mu.Lock()
	srv := current
	current = nil
	info = core.StartInfo{}
	mu.Unlock()
	if srv == nil {
		return nil
	}
	return srv.Close()
}

// ActiveSessionCount returns the number of currently open SSH sessions.
func ActiveSessionCount() int {
	mu.Lock()
	srv := current
	mu.Unlock()
	if srv == nil {
		return 0
	}
	return srv.ActiveSessionCount()
}
