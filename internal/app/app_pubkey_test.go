package app

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestExpandLocalUserPathAndAuthorization(t *testing.T) {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		t.Skip("no user home dir available")
	}
	expanded, err := expandLocalUserPath("~/.ssh/id_ed25519.pub")
	if err != nil {
		t.Fatalf("expand tilde path: %v", err)
	}
	want := filepath.Clean(filepath.Join(home, ".ssh", "id_ed25519.pub"))
	if expanded != want {
		t.Fatalf("got %q, want %q", expanded, want)
	}

	a := &App{}
	if !a.isAuthorizedPublicKeyPath(expanded) {
		t.Fatal("expected ~/.ssh/*.pub to be authorized")
	}
	other := filepath.Join(t.TempDir(), "custom.pub")
	if a.isAuthorizedPublicKeyPath(other) {
		t.Fatal("expected unselected path outside ~/.ssh to be rejected")
	}
	a.allowPublicKeyPath(other)
	if !a.isAuthorizedPublicKeyPath(other) {
		t.Fatal("expected picker-authorized path to be accepted")
	}
}

func TestSanitizeAuthorizedKeyComment(t *testing.T) {
	raw := "user@host\r\ncommand=\"evil\"\x00ok"
	got := sanitizeAuthorizedKeyComment(raw)
	if strings.ContainsAny(got, "\r\n\x00") {
		t.Fatalf("control chars remained in %q", got)
	}
	if len(sanitizeAuthorizedKeyComment(strings.Repeat("a", 200))) != 128 {
		t.Fatal("expected comment length cap at 128")
	}
}
