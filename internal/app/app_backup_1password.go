package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"sort"
	"strings"
	"time"

	"gxShell/backend/types"
)

const (
	onePasswordBackupTag      = "gxshell-backup"
	onePasswordBackupFileName = "gxShell-backup.gxbak"
	onePasswordDefaultTitle   = "gxShell Backup"
	onePasswordVersionTimeout = 5 * time.Second
	onePasswordWhoamiTimeout  = 10 * time.Second
	onePasswordCommandTimeout = 60 * time.Second
	onePasswordMaxArgRunes    = 128
	onePasswordMaxStderrBytes = 4096
)

func validateOnePasswordArg(raw, label string, required bool) (string, error) {
	clean := strings.TrimSpace(raw)
	if clean == "" {
		if required {
			return "", fmt.Errorf("1Password %s is required", label)
		}
		return "", nil
	}
	if len([]rune(clean)) > onePasswordMaxArgRunes {
		return "", fmt.Errorf("1Password %s is too long", label)
	}
	if strings.HasPrefix(clean, "-") {
		return "", fmt.Errorf("1Password %s cannot start with '-'", label)
	}
	for _, r := range clean {
		if r < 0x20 || r == 0x7f {
			return "", fmt.Errorf("1Password %s contains invalid control characters", label)
		}
	}
	return clean, nil
}

type limitedBuffer struct {
	buf   bytes.Buffer
	limit int
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	n := len(p)
	if remaining := b.limit - b.buf.Len(); remaining > 0 {
		if len(p) > remaining {
			p = p[:remaining]
		}
		_, _ = b.buf.Write(p)
	}
	return n, nil
}

func (a *App) runOnePassword(ctx context.Context, stdin []byte, args ...string) ([]byte, error) {
	if a.onePasswordRunFn != nil {
		return a.onePasswordRunFn(ctx, stdin, args...)
	}
	opPath, err := exec.LookPath("op")
	if err != nil {
		return nil, fmt.Errorf("1Password CLI (op) not found: %w", exec.ErrNotFound)
	}
	cmd := exec.CommandContext(ctx, opPath, args...)
	configureHiddenSubprocess(cmd)
	if len(stdin) > 0 {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	stderrBuf := &limitedBuffer{limit: onePasswordMaxStderrBytes}
	cmd.Stderr = stderrBuf
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	out, readErr := io.ReadAll(io.LimitReader(stdoutPipe, backupMaxFileBytes+1))
	if len(out) > backupMaxFileBytes {
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		_ = cmd.Wait()
		return nil, errors.New("1Password output exceeds 50 MiB")
	}
	waitErr := cmd.Wait()
	if readErr != nil {
		return nil, readErr
	}
	if waitErr != nil {
		msg := strings.TrimSpace(stderrBuf.buf.String())
		if msg == "" {
			msg = waitErr.Error()
		}
		return nil, errors.New(msg)
	}
	return out, nil
}

// GetOnePasswordStatus checks whether the local 1Password CLI (op) is installed
// and accessible to the signed-in 1Password account without storing credentials.
func (a *App) GetOnePasswordStatus() types.OnePasswordStatus {
	var status types.OnePasswordStatus

	verCtx, verCancel := context.WithTimeout(context.Background(), onePasswordVersionTimeout)
	defer verCancel()
	verOut, err := a.runOnePassword(verCtx, nil, "--version")
	if err != nil {
		status.Error = err.Error()
		return status
	}
	status.Available = true
	status.Version = strings.TrimSpace(string(verOut))

	vaultCtx, vaultCancel := context.WithTimeout(context.Background(), onePasswordCommandTimeout)
	defer vaultCancel()
	vaultOut, err := a.runOnePassword(vaultCtx, nil, "vault", "list", "--format", "json")
	if err != nil {
		status.Error = err.Error()
		return status
	}

	var rawVaults []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	if trimmed := bytes.TrimSpace(vaultOut); len(trimmed) > 0 {
		if err := json.Unmarshal(trimmed, &rawVaults); err != nil {
			status.Error = fmt.Sprintf("parse 1Password vaults: %v", err)
			return status
		}
	}
	vaults := make([]types.OnePasswordVault, 0, len(rawVaults))
	for _, v := range rawVaults {
		if v.ID == "" && v.Name == "" {
			continue
		}
		vaults = append(vaults, types.OnePasswordVault{ID: v.ID, Name: v.Name})
	}
	sort.Slice(vaults, func(i, j int) bool {
		li := strings.ToLower(vaults[i].Name)
		lj := strings.ToLower(vaults[j].Name)
		if li != lj {
			return li < lj
		}
		return vaults[i].ID < vaults[j].ID
	})
	status.SignedIn = true
	status.Vaults = vaults

	whoCtx, whoCancel := context.WithTimeout(context.Background(), onePasswordWhoamiTimeout)
	defer whoCancel()
	if whoOut, whoErr := a.runOnePassword(whoCtx, nil, "whoami", "--format", "json"); whoErr == nil {
		var who struct {
			Email string `json:"email"`
			URL   string `json:"url"`
		}
		if json.Unmarshal(bytes.TrimSpace(whoOut), &who) == nil {
			if strings.TrimSpace(who.Email) != "" {
				status.Account = strings.TrimSpace(who.Email)
			} else if strings.TrimSpace(who.URL) != "" {
				status.Account = strings.TrimSpace(who.URL)
			}
		}
	}
	return status
}

func (a *App) listOnePasswordBackups(ctx context.Context, cleanVault string) ([]types.OnePasswordBackupItem, error) {
	args := []string{"item", "list", "--categories", "Document", "--tags", onePasswordBackupTag, "--format", "json"}
	if cleanVault != "" {
		args = append(args, "--vault", cleanVault)
	}
	out, err := a.runOnePassword(ctx, nil, args...)
	if err != nil {
		return nil, err
	}
	trimmed := bytes.TrimSpace(out)
	if len(trimmed) == 0 {
		return []types.OnePasswordBackupItem{}, nil
	}
	var rawItems []struct {
		ID    string `json:"id"`
		Title string `json:"title"`
		Vault struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"vault"`
		UpdatedAt string `json:"updated_at"`
	}
	if err := json.Unmarshal(trimmed, &rawItems); err != nil {
		return nil, fmt.Errorf("parse 1Password backup list: %w", err)
	}
	items := make([]types.OnePasswordBackupItem, 0, len(rawItems))
	for _, it := range rawItems {
		if it.ID == "" {
			continue
		}
		items = append(items, types.OnePasswordBackupItem{
			ID:        it.ID,
			Title:     it.Title,
			VaultID:   it.Vault.ID,
			VaultName: it.Vault.Name,
			UpdatedAt: it.UpdatedAt,
		})
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].UpdatedAt != items[j].UpdatedAt {
			return items[i].UpdatedAt > items[j].UpdatedAt
		}
		return strings.ToLower(items[i].Title) < strings.ToLower(items[j].Title)
	})
	return items, nil
}

// ListOnePasswordBackups lists encrypted gxShell backup documents tagged with
// gxshell-backup in the optional vault.
func (a *App) ListOnePasswordBackups(vault string) ([]types.OnePasswordBackupItem, error) {
	cleanVault, err := validateOnePasswordArg(vault, "vault", false)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), onePasswordCommandTimeout)
	defer cancel()
	return a.listOnePasswordBackups(ctx, cleanVault)
}

// ExportBackupTo1Password encrypts the gxShell backup locally with passphrase
// and uploads only the ciphertext .gxbak envelope to 1Password via `op`.
func (a *App) ExportBackupTo1Password(passphrase, workspaces string, includeSecrets, includePrivateKeys bool, vault, title string) (types.BackupExportResult, error) {
	result := types.BackupExportResult{Warnings: []string{}}
	if err := validateBackupPassphrase(passphrase); err != nil {
		return result, err
	}
	cleanVault, err := validateOnePasswordArg(vault, "vault", false)
	if err != nil {
		return result, err
	}
	if strings.TrimSpace(title) == "" {
		title = onePasswordDefaultTitle
	}
	cleanTitle, err := validateOnePasswordArg(title, "title", true)
	if err != nil {
		return result, err
	}
	if (includeSecrets || includePrivateKeys) && !a.confirmEncryptedSecretExport() {
		return result, nil
	}
	data, warnings, err := a.buildEncryptedBackup(passphrase, workspaces, includeSecrets, includePrivateKeys)
	if err != nil {
		return result, err
	}

	ctx, cancel := context.WithTimeout(context.Background(), onePasswordCommandTimeout)
	defer cancel()
	existing, err := a.listOnePasswordBackups(ctx, cleanVault)
	if err != nil {
		return result, err
	}
	var matches []types.OnePasswordBackupItem
	for _, item := range existing {
		if strings.EqualFold(item.Title, cleanTitle) {
			matches = append(matches, item)
		}
	}
	if cleanVault == "" && len(matches) > 1 {
		vaultSet := make(map[string]struct{}, len(matches))
		for _, m := range matches {
			key := m.VaultID
			if key == "" {
				key = m.VaultName
			}
			vaultSet[key] = struct{}{}
		}
		if len(vaultSet) > 1 {
			return result, errors.New("multiple 1Password backups share this title across different vaults; please select a vault")
		}
	}

	vaultDisplay := cleanVault
	if len(matches) > 0 {
		target := matches[0]
		targetVault := target.VaultID
		if targetVault == "" {
			targetVault = cleanVault
		}
		args := []string{"document", "edit", target.ID, "-"}
		if targetVault != "" {
			args = append(args, "--vault", targetVault)
		}
		args = append(args, "--title", cleanTitle, "--file-name", onePasswordBackupFileName, "--tags", onePasswordBackupTag)
		if _, err := a.runOnePassword(ctx, data, args...); err != nil {
			return result, err
		}
		if target.VaultName != "" {
			vaultDisplay = target.VaultName
		}
	} else {
		args := []string{"document", "create", "-", "--title", cleanTitle, "--file-name", onePasswordBackupFileName, "--tags", onePasswordBackupTag}
		if cleanVault != "" {
			args = append(args, "--vault", cleanVault)
		}
		if _, err := a.runOnePassword(ctx, data, args...); err != nil {
			return result, err
		}
	}
	if vaultDisplay == "" {
		vaultDisplay = "Default"
	}
	result.Path = fmt.Sprintf("1Password · %s / %s", vaultDisplay, cleanTitle)
	result.Warnings = append(result.Warnings, warnings...)
	return result, nil
}

// PreviewBackupFrom1Password downloads an encrypted .gxbak document from
// 1Password and stages its decrypted preview strictly inside the Go process.
func (a *App) PreviewBackupFrom1Password(passphrase, workspaces, policy string, restoreSettings bool, vault, itemID string) (string, error) {
	if err := validateBackupPassphrase(passphrase); err != nil {
		return "", err
	}
	cleanVault, err := validateOnePasswordArg(vault, "vault", false)
	if err != nil {
		return "", err
	}
	cleanItemID, err := validateOnePasswordArg(itemID, "item ID", true)
	if err != nil {
		return "", err
	}
	a.backupMu.Lock()
	a.backupPending = nil
	a.backupMu.Unlock()

	args := []string{"document", "get", cleanItemID}
	if cleanVault != "" {
		args = append(args, "--vault", cleanVault)
	}
	ctx, cancel := context.WithTimeout(context.Background(), onePasswordCommandTimeout)
	defer cancel()
	data, err := a.runOnePassword(ctx, nil, args...)
	if err != nil {
		return "", err
	}
	if len(data) > backupMaxFileBytes {
		return "", errors.New("backup exceeds 50 MiB")
	}

	a.backupMu.Lock()
	defer a.backupMu.Unlock()
	return a.previewBackupBytesLocked(data, passphrase, workspaces, policy, restoreSettings)
}
