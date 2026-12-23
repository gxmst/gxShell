package gxshellbridge

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"testing"
	"time"
)

func TestStartHealthStop(t *testing.T) {
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		t.Fatal(err)
	}
	keyHex := hex.EncodeToString(key)

	raw, err := Start(t.TempDir(), keyHex)
	if err != nil {
		t.Fatalf("Start failed: %v", err)
	}
	defer func() {
		if stopErr := Stop(); stopErr != nil {
			t.Fatalf("Stop failed: %v", stopErr)
		}
	}()

	var started struct {
		BaseURL string `json:"baseUrl"`
		Token   string `json:"token"`
	}
	if err := json.Unmarshal([]byte(raw), &started); err != nil {
		t.Fatal(err)
	}
	if started.BaseURL == "" || started.Token == "" {
		t.Fatalf("incomplete start info: %s", raw)
	}

	// Second call is idempotent and returns same running server.
	raw2, err := Start(t.TempDir(), keyHex)
	if err != nil {
		t.Fatalf("second Start failed: %v", err)
	}
	if raw2 != raw {
		t.Fatalf("expected idempotent Start result, got %s vs %s", raw2, raw)
	}

	client := &http.Client{Timeout: 5 * time.Second}
	req, _ := http.NewRequest("GET", started.BaseURL+"/api/health", nil)
	req.Header.Set("Authorization", "Bearer "+started.Token)
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 health, got %d", resp.StatusCode)
	}
	if n := ActiveSessionCount(); n != 0 {
		t.Fatalf("expected 0 sessions, got %d", n)
	}
}
