package app

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"gxShell/backend/types"
	runtime "gxShell/internal/desktop"

	"golang.org/x/crypto/ssh"
)

const maxPublicKeyFileSize = 16 * 1024

func expandLocalUserPath(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", errors.New("public key path is empty")
	}
	if trimmed == "~" || strings.HasPrefix(trimmed, "~/") || strings.HasPrefix(trimmed, `~\`) {
		home, err := os.UserHomeDir()
		if err != nil || home == "" {
			return "", fmt.Errorf("resolve home directory: %w", err)
		}
		if trimmed == "~" {
			trimmed = home
		} else {
			trimmed = filepath.Join(home, trimmed[2:])
		}
	}
	return filepath.Abs(filepath.Clean(trimmed))
}

func (a *App) allowPublicKeyPath(absPath string) {
	a.allowedPubKeyMu.Lock()
	if a.allowedPubKeys == nil {
		a.allowedPubKeys = make(map[string]bool)
	}
	a.allowedPubKeys[absPath] = true
	a.allowedPubKeyMu.Unlock()
}

func (a *App) isAuthorizedPublicKeyPath(absPath string) bool {
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		sshDir := filepath.Clean(filepath.Join(home, ".ssh"))
		if strings.EqualFold(filepath.Dir(absPath), sshDir) {
			return true
		}
	}
	a.allowedPubKeyMu.Lock()
	allowed := a.allowedPubKeys[absPath]
	a.allowedPubKeyMu.Unlock()
	return allowed
}

// SelectPublicKey opens a native file dialog for picking a .pub key outside ~/.ssh
// and authorizes that exact path for DeployPublicKey.
func (a *App) SelectPublicKey(ctx context.Context) (string, error) {
	chosen, err := runtime.OpenFileDialog(runtime.CallerContext(ctx, a.ctx.Get()), runtime.OpenDialogOptions{
		Title: "Select SSH public key",
	})
	if err != nil || strings.TrimSpace(chosen) == "" {
		return "", err
	}
	absPath, err := expandLocalUserPath(chosen)
	if err != nil {
		return "", err
	}
	if !strings.HasSuffix(strings.ToLower(absPath), ".pub") {
		return "", errors.New("public key file must end with .pub")
	}
	a.allowPublicKeyPath(absPath)
	return absPath, nil
}

// ListLocalPublicKeys returns valid SSH public keys discovered in ~/.ssh/*.pub.
func (a *App) ListLocalPublicKeys() ([]types.LocalPublicKey, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, fmt.Errorf("resolve home directory: %w", err)
	}
	sshDir := filepath.Join(home, ".ssh")
	entries, err := os.ReadDir(sshDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return []types.LocalPublicKey{}, nil
		}
		return nil, err
	}
	keys := make([]types.LocalPublicKey, 0)
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(strings.ToLower(entry.Name()), ".pub") {
			continue
		}
		fullPath := filepath.Join(sshDir, entry.Name())
		info, err := entry.Info()
		if err != nil || info.Size() <= 0 || info.Size() > maxPublicKeyFileSize {
			continue
		}
		raw, err := os.ReadFile(fullPath)
		if err != nil {
			continue
		}
		pub, comment, _, _, err := ssh.ParseAuthorizedKey(raw)
		if err != nil {
			continue
		}
		keys = append(keys, types.LocalPublicKey{
			Name:        entry.Name(),
			Path:        fullPath,
			KeyType:     pub.Type(),
			Fingerprint: ssh.FingerprintSHA256(pub),
			Comment:     strings.TrimSpace(comment),
		})
	}
	sort.Slice(keys, func(i, j int) bool {
		return strings.ToLower(keys[i].Name) < strings.ToLower(keys[j].Name)
	})
	return keys, nil
}

// DeployPublicKey appends a validated local .pub key to the remote user's
// ~/.ssh/authorized_keys idempotently. The key material is passed strictly over
// stdin, never on the remote command line, and a missing trailing newline in
// the remote file is repaired before appending.
func (a *App) DeployPublicKey(sessionID, pubKeyPath string) (string, error) {
	absPath, err := expandLocalUserPath(pubKeyPath)
	if err != nil {
		return "", err
	}
	if !strings.HasSuffix(strings.ToLower(absPath), ".pub") {
		return "", errors.New("public key file must end with .pub")
	}
	if !a.isAuthorizedPublicKeyPath(absPath) {
		return "", errors.New("public key must be inside ~/.ssh or selected through the file picker")
	}
	info, err := os.Stat(absPath)
	if err != nil {
		return "", fmt.Errorf("read public key: %w", err)
	}
	if info.IsDir() || info.Size() <= 0 || info.Size() > maxPublicKeyFileSize {
		return "", errors.New("invalid public key file size")
	}
	raw, err := os.ReadFile(absPath)
	if err != nil {
		return "", err
	}
	pub, comment, _, _, err := ssh.ParseAuthorizedKey(raw)
	if err != nil {
		return "", fmt.Errorf("invalid OpenSSH public key: %w", err)
	}
	canonical := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(pub)))
	cleanComment := sanitizeAuthorizedKeyComment(comment)
	if cleanComment != "" {
		canonical = canonical + " " + cleanComment
	}

	const deployScript = `umask 077 && mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && key=$(cat) && if grep -qxF "$key" ~/.ssh/authorized_keys; then printf 'ALREADY_PRESENT\n'; else if [ -s ~/.ssh/authorized_keys ] && [ "$(tail -c 1 ~/.ssh/authorized_keys | wc -l)" -eq 0 ]; then printf '\n' >> ~/.ssh/authorized_keys; fi; printf '%s\n' "$key" >> ~/.ssh/authorized_keys && printf 'ADDED\n'; fi`
	audit := a.beginChangeAudit("ssh.deploy_public_key", filepath.Base(absPath), sessionID, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	stdin := canonical + "\n"
	res, err := a.ssh.ExecuteCommandResultStream(ctx, sessionID, deployScript, &stdin, 20*time.Second, 32*1024, nil)
	if err != nil {
		audit.finish(err, false, "")
		return "", err
	}
	if res.ExitCode != 0 {
		execErr := fmt.Errorf("deploy public key failed (exit %d): %s", res.ExitCode, strings.TrimSpace(res.Stderr+res.Output))
		audit.finish(execErr, false, "")
		return "", execErr
	}
	out := strings.TrimSpace(res.Stdout)
	if strings.Contains(out, "ALREADY_PRESENT") {
		audit.finish(nil, true, "already_present")
		return "already_present", nil
	}
	audit.finish(nil, true, "added")
	return "added", nil
}

func sanitizeAuthorizedKeyComment(comment string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(comment) {
		if r >= 0x20 && r <= 0x7E {
			b.WriteRune(r)
		}
	}
	if b.Len() > 128 {
		return b.String()[:128]
	}
	return b.String()
}
