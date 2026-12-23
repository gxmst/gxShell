package app

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"gxShell/backend/ai"
	"gxShell/backend/backup"
	"gxShell/backend/config"
	"gxShell/backend/secrets"
	sshmanager "gxShell/backend/ssh"
	"gxShell/backend/types"

	runtime "gxShell/internal/desktop"
)

const (
	backupFormat        = backup.Format
	backupKDFRounds     = backup.KDFRounds
	backupLegacyRounds  = backup.LegacyRounds
	backupSaltBytes     = backup.SaltBytes
	backupMaxFileBytes  = backup.MaxFileBytes
	backupMaxPlainBytes = backup.MaxPlainBytes
)

type backupPayload = backup.Payload

type backupEnvelope = backup.Envelope

type backupPreview struct {
	Token           string                `json:"token"`
	CreatedAt       time.Time             `json:"createdAt"`
	Profiles        int                   `json:"profiles"`
	Commands        int                   `json:"commands"`
	WorkspacesAdded int                   `json:"workspacesAdded"`
	Skipped         int                   `json:"skipped"`
	PrivateKeys     int                   `json:"privateKeys"`
	NamedSecrets    int                   `json:"namedSecrets"`
	KnownHosts      int                   `json:"knownHosts"`
	Settings        bool                  `json:"settings"`
	AIChanges       []backupSettingChange `json:"aiChanges,omitempty"`
	Workspaces      string                `json:"workspaces"`
	Warnings        []string              `json:"warnings"`
	Changes         []backupChange        `json:"changes"`
}

type backupChange struct {
	Kind   string `json:"kind"`
	Name   string `json:"name"`
	Action string `json:"action"`
}

// Only these non-secret settings enter the preview. Never serialize AiConfig,
// which may still contain an API key awaiting migration to secure storage.
type backupSettingChange struct {
	Field  string `json:"field"`
	Before string `json:"before"`
	After  string `json:"after"`
}

type backupPlan struct {
	preview            backupPreview
	before, after      map[string][]byte
	secrets            []secrets.Value
	settings           types.AppSettings
	aiKey              string
	previousWorkspaces string
	expires            time.Time
}

func readBackupFile(path string, limit int64) ([]byte, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > limit {
		return nil, errors.New("file is not regular or exceeds the size limit")
	}
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if len(data) > int(limit) {
		return nil, errors.New("file exceeds the size limit")
	}
	return data, err
}

func (a *App) buildEncryptedBackup(passphrase, workspaces string, includeSecrets, includePrivateKeys bool) ([]byte, []string, error) {
	payload, err := a.collectBackup(workspaces, includeSecrets, includePrivateKeys)
	if err != nil {
		return nil, nil, err
	}
	plain, err := json.Marshal(payload)
	if err != nil {
		return nil, nil, err
	}
	envelope, err := encryptBackup(plain, passphrase)
	if err != nil {
		return nil, nil, err
	}
	data, err := json.Marshal(envelope)
	if err != nil {
		return nil, nil, err
	}
	if len(data) > backupMaxFileBytes {
		return nil, nil, errors.New("backup exceeds 50 MiB")
	}
	return data, payload.ExportWarnings, nil
}

func (a *App) ExportBackup(passphrase, workspaces string, includeSecrets, includePrivateKeys bool) (types.BackupExportResult, error) {
	result := types.BackupExportResult{Warnings: []string{}}
	if err := validateBackupPassphrase(passphrase); err != nil {
		return result, err
	}
	if (includeSecrets || includePrivateKeys) && !a.confirmEncryptedSecretExport() {
		return result, nil
	}
	data, warnings, err := a.buildEncryptedBackup(passphrase, workspaces, includeSecrets, includePrivateKeys)
	if err != nil {
		return result, err
	}
	filePath, err := runtime.SaveFileDialog(a.ctx.Get(), runtime.SaveDialogOptions{Title: "Export gxShell backup", DefaultFilename: "gxShell-backup-" + time.Now().Format("20060102") + ".gxbak", Filters: backupFileFilters()})
	if err != nil || filePath == "" {
		return result, err
	}
	if filepath.Ext(filePath) == "" {
		filePath += ".gxbak"
	}
	file, err := os.CreateTemp(filepath.Dir(filePath), ".gxshell-backup-*")
	if err != nil {
		return result, err
	}
	tmp := file.Name()
	defer os.Remove(tmp)
	modeErr := file.Chmod(0600)
	_, writeErr := file.Write(data)
	syncErr := file.Sync()
	closeErr := file.Close()
	if err := errors.Join(modeErr, writeErr, syncErr, closeErr); err != nil {
		return result, err
	}
	if err := os.Rename(tmp, filePath); err != nil {
		return result, err
	}
	result.Path = filePath
	result.Warnings = append(result.Warnings, warnings...)
	return result, nil
}

func (a *App) collectBackup(workspaces string, includeSecrets, includePrivateKeys bool) (backupPayload, error) {
	if includeSecrets && a.secrets == nil {
		return backupPayload{}, errors.New("credential storage unavailable")
	}
	a.profilesMu.Lock()
	defer a.profilesMu.Unlock()
	var files map[string][]byte
	err := sshmanager.WithKnownHostsLock(func() error {
		var err error
		files, err = a.store.SnapshotFiles("profiles.json", "commands.json", "settings.json", "known_hosts")
		return err
	})
	if err != nil {
		return backupPayload{}, err
	}
	var profiles []types.Profile
	var commands []types.CommandTemplate
	settings := config.DefaultSettings()
	if err := json.Unmarshal(files["profiles.json"], &profiles); err != nil {
		return backupPayload{}, err
	}
	if err := json.Unmarshal(files["commands.json"], &commands); err != nil {
		return backupPayload{}, err
	}
	if err := json.Unmarshal(files["settings.json"], &settings); err != nil {
		return backupPayload{}, err
	}
	settings = config.NormalizeSettings(settings)
	known := files["known_hosts"]
	exportedWorkspaces, warnings, err := prepareBackupWorkspaces(workspaces, profiles)
	if err != nil {
		return backupPayload{}, err
	}
	payload := backupPayload{Format: backupFormat, CreatedAt: time.Now().UTC(), IncludesSecret: includeSecrets, Profiles: profiles, Settings: settings, Commands: commands, KnownHosts: string(known), Workspaces: exportedWorkspaces, PrivateKeys: map[string][]byte{}, ExportWarnings: warnings}
	payload.Settings.Ai.APIKey = ""
	for i := range payload.Profiles {
		profile := &payload.Profiles[i]
		profile.CliTrustUntil = time.Time{}
		profile.CliTrustMode = ""
		if includeSecrets && profile.RememberPassword {
			// Failed startup migrations retain legacy credentials in the config.
			// loadProfileSecrets replaces them only when secure storage has a value.
			if err := a.loadProfileSecrets(profile); err != nil {
				return backupPayload{}, fmt.Errorf("read credentials for %s: %w", profile.Name, err)
			}
		} else {
			profile.Password, profile.PrivateKeyPassphrase = "", ""
			profile.RememberPassword = false
		}
		if includePrivateKeys && profile.AuthType == types.AuthPrivateKey {
			key, err := readBackupFile(profile.PrivateKeyPath, 1024*1024)
			if err != nil {
				return backupPayload{}, fmt.Errorf("read private key for %s: %w", profile.Name, err)
			}
			payload.PrivateKeys[profile.ID] = key
		}
	}
	if includeSecrets {
		if a.secrets == nil {
			return backupPayload{}, errors.New("credential storage unavailable")
		}
		payload.AiAPIKey, err = a.secrets.GetPassword(aiConfigSecretID)
		if err != nil {
			return backupPayload{}, err
		}
		if payload.AiAPIKey == "" {
			payload.AiAPIKey = settings.Ai.APIKey
		}
		payload.NamedSecrets, err = a.secrets.NamedValues(cliSecretNamespace)
		if err != nil {
			return backupPayload{}, err
		}
	}
	if err := validateBackup(&payload); err != nil {
		return backupPayload{}, err
	}
	return payload, nil
}

func backupFileFilters() []runtime.FileFilter {
	return []runtime.FileFilter{{DisplayName: "gxShell backup (*.gxbak)", Pattern: "*.gxbak"}}
}

func (a *App) confirmEncryptedSecretExport() bool {
	ctx := a.ctx.Get()
	if ctx == nil {
		return false
	}
	a.nativeDialogMu.Lock()
	defer a.nativeDialogMu.Unlock()
	res, err := runtime.MessageDialog(ctx, runtime.MessageDialogOptions{Type: runtime.QuestionDialog, Title: "Encrypted credential export", Message: "Include saved credentials or private key files in this encrypted backup? Anyone with the backup and its passphrase can use them.", Buttons: []string{"Yes", "No"}, DefaultButton: "No", CancelButton: "No"})
	return err == nil && res == "Yes"
}

func (a *App) previewBackupBytesLocked(data []byte, passphrase, workspaces, policy string, restoreSettings bool) (string, error) {
	var envelope backupEnvelope
	if err := json.Unmarshal(data, &envelope); err != nil {
		return "", errors.New("invalid backup envelope")
	}
	plain, err := decryptBackup(envelope, passphrase)
	if err != nil {
		return "", err
	}
	// Missing settings in an older backup inherit their defaults. A stored
	// zero (e.g. explicitly disabled keep-alive) must still take effect.
	payload := backupPayload{Settings: config.DefaultSettings()}
	if err := json.Unmarshal(plain, &payload); err != nil {
		return "", errors.New("invalid backup content")
	}
	if err := validateBackup(&payload); err != nil {
		return "", err
	}
	plan, err := a.planBackup(payload, workspaces, policy, restoreSettings)
	if err != nil {
		return "", err
	}
	encoded, err := json.Marshal(plan.preview)
	if err != nil {
		return "", err
	}
	a.backupPending = plan
	return string(encoded), nil
}

// PreviewBackup keeps decrypted credentials inside the native process.
func (a *App) PreviewBackup(passphrase, workspaces, policy string, restoreSettings bool) (string, error) {
	a.backupMu.Lock()
	defer a.backupMu.Unlock()
	a.backupPending = nil
	if err := validateBackupPassphrase(passphrase); err != nil {
		return "", err
	}
	filePath, err := runtime.OpenFileDialog(a.ctx.Get(), runtime.OpenDialogOptions{Title: "Import gxShell backup", Filters: backupFileFilters()})
	if err != nil || filePath == "" {
		return "", err
	}
	data, err := readBackupFile(filePath, backupMaxFileBytes)
	if err != nil {
		return "", err
	}
	return a.previewBackupBytesLocked(data, passphrase, workspaces, policy, restoreSettings)
}

func (a *App) DiscardBackupPreview(token string) {
	a.backupMu.Lock()
	defer a.backupMu.Unlock()
	if a.backupPending != nil && a.backupPending.preview.Token == token {
		a.backupPending = nil
	}
}

func (a *App) ApplyBackup(token, previousWorkspaces string) error {
	a.backupMu.Lock()
	defer a.backupMu.Unlock()
	plan := a.backupPending
	if plan == nil || plan.preview.Token != token || time.Now().After(plan.expires) {
		a.backupPending = nil
		return errors.New("backup preview expired; preview again")
	}
	if previousWorkspaces != plan.previousWorkspaces {
		a.backupPending = nil
		return errors.New("workspaces changed since preview; preview again")
	}
	a.backupPending = nil
	a.profilesMu.Lock()
	defer a.profilesMu.Unlock()
	a.commandsMu.Lock()
	defer a.commandsMu.Unlock()
	a.settingsMu.Lock()
	defer a.settingsMu.Unlock()
	err := sshmanager.WithKnownHostsLock(func() error {
		commit := func() error { return a.store.ApplyMigration(plan.before, plan.after) }
		if len(plan.secrets) == 0 {
			return commit()
		}
		if a.secrets == nil {
			return errors.New("credential storage unavailable")
		}
		return a.secrets.ApplyMigration(plan.secrets, commit)
	})
	if err != nil {
		return err
	}
	if ctx := a.ctx.Get(); ctx != nil {
		runtime.EventsEmit(ctx, "profiles:changed")
		runtime.EventsEmit(ctx, "backup:applied")
	}
	if plan.preview.Settings {
		if a.networkProxy != nil {
			if err := a.networkProxy.Apply(plan.settings.Proxy); err != nil {
				return err
			}
		}
		a.updateWindowRuntimePrefs(plan.settings.ThemeName, plan.settings.Language, plan.settings.UIScale)
		a.applyWindowZoom(plan.settings.UIScale)
		a.syncOpenWindowThemes(plan.settings.ThemeName)
		a.refreshSystemTray()
		if ctx := a.ctx.Get(); ctx != nil {
			runtime.EventsEmit(ctx, "settings:changed", plan.settings)
		}
		if a.ssh != nil {
			a.ssh.SetKeepAliveInterval(plan.settings.KeepAliveIntervalSec)
		}
		if a.ai != nil {
			cfg := plan.settings.Ai
			a.ai.UpdateConfig(ai.Config{Provider: ai.Provider(cfg.Provider), Endpoint: cfg.Endpoint, Model: cfg.Model, APIKey: plan.aiKey})
		}
		if a.sessionLogs != nil {
			if err := a.sessionLogs.UpdateRetention(plan.settings.SessionLogRetention); err != nil {
				if ctx := a.ctx.Get(); ctx != nil {
					runtime.EventsEmit(ctx, "session-log:error", map[string]any{"error": fmt.Sprintf("session log cleanup failed: %v", err)})
				}
			}
		}
		if a.monitor != nil {
			if !plan.settings.MonitorEnabled {
				a.monitor.StopAll()
			} else {
				a.monitor.RestartAll(plan.settings.MonitorIntervalSec)
				if a.ssh != nil {
					for _, session := range a.ssh.List() {
						if session.State == types.SessionConnected {
							a.monitor.Start(session.ID, plan.settings.MonitorIntervalSec)
						}
					}
				}
			}
		}
	}
	a.refreshSystemTray()
	return nil
}

func validateBackupPassphrase(passphrase string) error {
	return backup.ValidatePassphrase(passphrase)
}

func encryptBackup(plain []byte, passphrase string) (backupEnvelope, error) {
	return backup.Encrypt(plain, passphrase)
}

func decryptBackup(envelope backupEnvelope, passphrase string) ([]byte, error) {
	return backup.Decrypt(envelope, passphrase)
}
