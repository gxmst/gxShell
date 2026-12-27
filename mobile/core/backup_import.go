package core

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"gxShell/backend/backup"
	"gxShell/backend/config"
	sshmanager "gxShell/backend/ssh"
	"gxShell/backend/types"
)

type BackupPreview struct {
	Token       string         `json:"token"`
	CreatedAt   time.Time      `json:"createdAt"`
	Profiles    int            `json:"profiles"`
	Commands    int            `json:"commands"`
	Skipped     int            `json:"skipped"`
	PrivateKeys int            `json:"privateKeys"`
	KnownHosts  int            `json:"knownHosts"`
	Warnings    []string       `json:"warnings"`
	Changes     []BackupChange `json:"changes"`
}

type BackupChange struct {
	Kind   string `json:"kind"`
	Name   string `json:"name"`
	Action string `json:"action"` // "add" | "keep"
}

type BackupApplyResult struct {
	ProfilesAdded int      `json:"profilesAdded"`
	CommandsAdded int      `json:"commandsAdded"`
	Skipped       int      `json:"skipped"`
	PrivateKeys   int      `json:"privateKeys"`
	KnownHosts    int      `json:"knownHosts"`
	Warnings      []string `json:"warnings"`
}

type pendingBackupPlan struct {
	preview       BackupPreview
	before, after map[string][]byte
	vaultUpdates  map[string]string
	expiresAt     time.Time
}

// PreviewBackup decrypts a .gxbak envelope strictly inside Go memory, stages
// the import plan for 15 minutes, and returns a secret-free summary.
func (s *Server) PreviewBackup(data []byte, passphrase, policy string) (BackupPreview, error) {
	if policy == "" {
		policy = "keep"
	}
	if policy != "keep" && policy != "copy" {
		return BackupPreview{}, errors.New("invalid backup conflict policy")
	}
	if err := backup.ValidatePassphrase(passphrase); err != nil {
		return BackupPreview{}, err
	}
	if len(data) > backup.MaxFileBytes {
		return BackupPreview{}, errors.New("backup exceeds 50 MiB")
	}
	var env backup.Envelope
	if err := json.Unmarshal(data, &env); err != nil {
		return BackupPreview{}, errors.New("invalid backup envelope")
	}
	plain, err := backup.Decrypt(env, passphrase)
	if err != nil {
		return BackupPreview{}, err
	}
	var payload backup.Payload
	if err := json.Unmarshal(plain, &payload); err != nil {
		return BackupPreview{}, errors.New("invalid backup payload")
	}
	if payload.Format != backup.Format {
		return BackupPreview{}, errors.New("unsupported backup format")
	}

	var before map[string][]byte
	s.dataMu.Lock()
	err = sshmanager.WithKnownHostsLock(func() error {
		var err error
		before, err = s.store.SnapshotFiles("profiles.json", "commands.json", "known_hosts", vaultFileName)
		return err
	})
	s.dataMu.Unlock()
	if err != nil {
		return BackupPreview{}, err
	}
	var profiles []types.Profile
	var commands []types.CommandTemplate
	if err := json.Unmarshal(before["profiles.json"], &profiles); err != nil {
		return BackupPreview{}, err
	}
	if err := json.Unmarshal(before["commands.json"], &commands); err != nil {
		return BackupPreview{}, err
	}
	plan := &pendingBackupPlan{
		preview: BackupPreview{
			Token: types.NewID("mbak"), CreatedAt: payload.CreatedAt,
			Warnings: append([]string{}, payload.ExportWarnings...),
		},
		before: before, after: make(map[string][]byte), vaultUpdates: make(map[string]string),
		expiresAt: time.Now().Add(15 * time.Minute),
	}

	// Resolve each snapshot before remapping IDs. A private address can be
	// reached through different gateways, and only pre-existing profiles
	// should count as conflicts when restoring a backup onto an empty phone.
	sshmanager.ResolveProfileEndpoints(profiles)
	sshmanager.ResolveProfileEndpoints(payload.Profiles)
	byID := make(map[string]int, len(profiles))
	byEndpoint := make(map[string]int, len(profiles))
	for i, p := range profiles {
		byID[p.ID] = i
		byEndpoint[p.EndpointID] = i
		profiles[i].EndpointID = ""
	}

	idMap := make(map[string]string, len(payload.Profiles))
	start := len(profiles)
	for _, p := range payload.Profiles {
		oldID := p.ID
		if oldID == "" || idMap[oldID] != "" {
			return BackupPreview{}, errors.New("missing or duplicate backup profile ID")
		}
		idx, conflict := byID[oldID]
		if !conflict {
			idx, conflict = byEndpoint[p.EndpointID]
		}
		if conflict && policy == "keep" {
			idMap[oldID] = profiles[idx].ID
			plan.preview.Skipped++
			plan.preview.Changes = append(plan.preview.Changes, BackupChange{Kind: "profile", Name: p.Name, Action: "keep"})
			continue
		}
		p.ID = types.NewID("profile")
		idMap[oldID] = p.ID
		if conflict {
			p.Name += " (imported)"
		}
		// Never carry desktop CLI trust flags onto mobile.
		p.CliEnabled = false
		p.LegacyAIEnabled = false
		p.CliTrustUntil = time.Time{}
		p.CliTrustMode = ""
		p.LegacyAIAlias = ""
		p.LastConnectedAt = time.Time{}

		hasSecret := false
		if payload.IncludesSecret {
			if p.Password != "" {
				plan.vaultUpdates["pw:"+p.ID] = p.Password
				hasSecret = true
			}
			if p.PrivateKeyPassphrase != "" {
				plan.vaultUpdates["pp:"+p.ID] = p.PrivateKeyPassphrase
				hasSecret = true
			}
		}
		p.Password = ""
		p.PrivateKeyPassphrase = ""
		p.RememberPassword = hasSecret

		p.PrivateKeyPath = ""
		if p.AuthType == types.AuthPrivateKey {
			if keyBytes := payload.PrivateKeys[oldID]; len(keyBytes) > 0 {
				if len(keyBytes) > maxPrivateKeyBytes {
					return BackupPreview{}, fmt.Errorf("private key exceeds 128 KiB for %s", p.Name)
				}
				rel := "imported-keys/" + p.ID + ".key"
				plan.before[rel] = nil
				plan.after[rel] = keyBytes
				p.PrivateKeyPath = filepath.Join(s.store.DataDir(), rel)
				plan.preview.PrivateKeys++
			} else {
				plan.preview.Warnings = append(plan.preview.Warnings, "缺少私钥文件，需手动补充: "+p.Name)
			}
		}

		profiles = append(profiles, p)
		plan.preview.Profiles++
		plan.preview.Changes = append(plan.preview.Changes, BackupChange{Kind: "profile", Name: p.Name, Action: "add"})
	}
	if err := backup.RemapJumpHosts(profiles, start, idMap); err != nil {
		return BackupPreview{}, err
	}

	type cmdKey struct{ name, category string }
	cmdIDs := make(map[string]bool, len(commands))
	cmdNames := make(map[cmdKey]bool, len(commands))
	for _, c := range commands {
		cmdIDs[c.ID] = true
		cmdNames[cmdKey{strings.ToLower(c.Name), strings.ToLower(c.Category)}] = true
	}
	for _, c := range payload.Commands {
		key := cmdKey{strings.ToLower(c.Name), strings.ToLower(c.Category)}
		conflict := cmdIDs[c.ID] || cmdNames[key]
		if conflict && policy == "keep" {
			plan.preview.Skipped++
			plan.preview.Changes = append(plan.preview.Changes, BackupChange{Kind: "command", Name: c.Name, Action: "keep"})
			continue
		}
		c.ID = types.NewID("cmd")
		if conflict {
			c.Name += " (imported)"
		}
		commands = append(commands, c)
		cmdIDs[c.ID] = true
		cmdNames[cmdKey{strings.ToLower(c.Name), strings.ToLower(c.Category)}] = true
		plan.preview.Commands++
		plan.preview.Changes = append(plan.preview.Changes, BackupChange{Kind: "command", Name: c.Name, Action: "add"})
	}

	if strings.TrimSpace(payload.KnownHosts) != "" {
		merged, count, warnings, err := backup.MergeKnownHosts(string(before["known_hosts"]), payload.KnownHosts)
		if err != nil {
			return BackupPreview{}, err
		}
		plan.preview.KnownHosts = count
		plan.preview.Warnings = append(plan.preview.Warnings, warnings...)
		if count > 0 {
			plan.after["known_hosts"] = []byte(merged)
		}
	}
	for name, value := range map[string]any{"profiles.json": profiles, "commands.json": commands} {
		data, err := json.MarshalIndent(value, "", "  ")
		if err != nil {
			return BackupPreview{}, err
		}
		plan.after[name] = data
	}
	if err := config.ValidateMigrationFiles(plan.after); err != nil {
		return BackupPreview{}, err
	}

	s.backupMu.Lock()
	s.pendingBackup = plan
	s.backupMu.Unlock()
	return plan.preview, nil
}

// ApplyBackup rejects stale previews and rolls back failed replacements.
func (s *Server) ApplyBackup(token string) (BackupApplyResult, error) {
	s.backupMu.Lock()
	plan := s.pendingBackup
	if plan == nil || plan.preview.Token != token || time.Now().After(plan.expiresAt) {
		if plan != nil && time.Now().After(plan.expiresAt) {
			s.pendingBackup = nil
		}
		s.backupMu.Unlock()
		return BackupApplyResult{}, errors.New("backup preview expired; please preview again")
	}
	s.pendingBackup = nil
	s.backupMu.Unlock()

	s.dataMu.Lock()
	defer s.dataMu.Unlock()

	err := sshmanager.WithKnownHostsLock(func() error {
		return s.commitFiles(plan.before, plan.after, plan.vaultUpdates)
	})
	if err != nil {
		return BackupApplyResult{}, err
	}

	return BackupApplyResult{
		ProfilesAdded: plan.preview.Profiles,
		CommandsAdded: plan.preview.Commands,
		Skipped:       plan.preview.Skipped,
		PrivateKeys:   plan.preview.PrivateKeys,
		KnownHosts:    plan.preview.KnownHosts,
		Warnings:      plan.preview.Warnings,
	}, nil
}

// Caller holds dataMu. Vault and profile files share the same snapshot,
// staging, rollback and cache publication as desktop backup migration.
func (s *Server) commitFiles(before, after map[string][]byte, updates map[string]string) error {
	return s.vault.commit(updates, func(sealed []byte) error {
		if sealed != nil {
			after[vaultFileName] = sealed
		}
		return s.store.ApplyMigration(before, after)
	})
}

type BackupExportOutput struct {
	Filename string   `json:"filename"`
	Data     string   `json:"data"`
	Warnings []string `json:"warnings,omitempty"`
}

// ExportBackup builds and encrypts a gxShell-backup-v1 .gxbak envelope from
// the mobile store, vault, managed keys, and known_hosts.
func (s *Server) ExportBackup(passphrase string, includeSecrets, includePrivateKeys bool) (BackupExportOutput, error) {
	if err := backup.ValidatePassphrase(passphrase); err != nil {
		return BackupExportOutput{}, err
	}

	payload, err := s.snapshotBackup(includeSecrets, includePrivateKeys)
	if err != nil {
		return BackupExportOutput{}, err
	}
	plain, err := json.Marshal(payload)
	if err != nil {
		return BackupExportOutput{}, err
	}
	env, err := backup.Encrypt(plain, passphrase)
	if err != nil {
		return BackupExportOutput{}, err
	}
	encoded, err := json.Marshal(env)
	if err != nil {
		return BackupExportOutput{}, err
	}
	if len(encoded) > backup.MaxFileBytes {
		return BackupExportOutput{}, errors.New("backup exceeds 50 MiB")
	}
	return BackupExportOutput{
		Filename: "gxShell-mobile-backup-" + time.Now().Format("20060102") + ".gxbak",
		Data:     string(encoded),
		Warnings: payload.ExportWarnings,
	}, nil
}

func (s *Server) snapshotBackup(includeSecrets, includePrivateKeys bool) (backup.Payload, error) {
	s.dataMu.Lock()
	defer s.dataMu.Unlock()
	profiles, err := s.store.ListProfiles()
	if err != nil {
		return backup.Payload{}, err
	}
	commands, err := s.store.ListCommands()
	if err != nil {
		return backup.Payload{}, err
	}
	settings, err := s.store.GetSettings()
	if err != nil {
		return backup.Payload{}, err
	}
	var knownHosts string
	if err := sshmanager.WithKnownHostsLock(func() error {
		raw, err := os.ReadFile(s.knownHostsPath)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		knownHosts = string(raw)
		return nil
	}); err != nil {
		return backup.Payload{}, err
	}

	payload := backup.Payload{
		Format:         backup.Format,
		CreatedAt:      time.Now().UTC(),
		IncludesSecret: includeSecrets,
		Profiles:       make([]types.Profile, len(profiles)),
		Settings:       settings,
		Commands:       commands,
		KnownHosts:     knownHosts,
		Workspaces:     "[]",
		PrivateKeys:    make(map[string][]byte),
	}
	payload.Settings.Ai.APIKey = ""

	for i, p := range profiles {
		p.EndpointID = ""
		p.CliTrustUntil = time.Time{}
		p.CliTrustMode = ""
		p.Password = ""
		p.PrivateKeyPassphrase = ""
		if includeSecrets {
			pw := s.vault.GetPassword(p.ID)
			pp := s.vault.GetPassphrase(p.ID)
			if pw != "" || pp != "" {
				p.Password = pw
				p.PrivateKeyPassphrase = pp
				p.RememberPassword = true
			} else {
				p.RememberPassword = false
			}
		} else {
			p.RememberPassword = false
		}
		if includePrivateKeys && p.AuthType == types.AuthPrivateKey {
			if isManagedKeyPath(s.cfg.DataDir, p.PrivateKeyPath) {
				keyBytes, err := os.ReadFile(p.PrivateKeyPath)
				if err == nil && len(keyBytes) > 0 && len(keyBytes) <= maxPrivateKeyBytes {
					payload.PrivateKeys[p.ID] = keyBytes
				}
			}
			if len(payload.PrivateKeys[p.ID]) == 0 {
				payload.ExportWarnings = append(payload.ExportWarnings, "Private key unavailable for "+p.Name)
			}
		}
		p.PrivateKeyPath = ""
		payload.Profiles[i] = p
	}
	return payload, nil
}
