package app

// Profile helpers shared by the connection, tunnel and CLI bindings: lookup,
// secret save/load, normalization, sanitization, and small string utilities.

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"gxShell/backend/config"
	sshmanager "gxShell/backend/ssh"
	"gxShell/backend/types"
)

// getProfileForConnect retrieves a profile for connection.
func (a *App) getProfileForConnect(id string) (types.Profile, error) {
	profiles, err := a.store.ListProfiles()
	if err != nil {
		return types.Profile{}, err
	}
	if profile := sshmanager.ResolveProfileEndpoint(profiles, id); profile != nil {
		return *profile, nil
	}
	return types.Profile{}, errors.New("profile not found")
}

// saveProfileSecrets stores profile credentials in secure storage.
func (a *App) saveProfileSecrets(profile *types.Profile) error {
	password := profile.Password
	passphrase := profile.PrivateKeyPassphrase
	profile.Password = ""
	profile.PrivateKeyPassphrase = ""
	if !profile.RememberPassword {
		a.secrets.Delete(profile.ID)
		return nil
	}
	// Sanitized profiles intentionally round-trip with empty credential fields.
	// Treat those empty values as "keep the stored value", not "replace it with
	// empty". Clearing both credentials remains an explicit operation: turn off
	// RememberPassword. Non-empty fields replace only the supplied secret kind.
	if password != "" {
		if err := a.secrets.SavePassword(profile.ID, password); err != nil {
			return err
		}
	}
	if passphrase != "" {
		return a.secrets.SavePassphrase(profile.ID, passphrase)
	}
	return nil
}

// loadProfileSecrets retrieves profile credentials from secure storage.
func (a *App) loadProfileSecrets(profile *types.Profile) error {
	password, err := a.secrets.GetPassword(profile.ID)
	if err != nil {
		return err
	}
	passphrase, err := a.secrets.GetPassphrase(profile.ID)
	if err != nil {
		return err
	}
	if password != "" {
		profile.Password = password
	}
	if passphrase != "" {
		profile.PrivateKeyPassphrase = passphrase
	}
	return nil
}

// Only attribute a completed handshake to the route that was dialed. An
// editor can repoint the profile while SSH is waiting for authentication.
func (a *App) touchProfile(id, endpointID string) bool {
	a.profilesMu.Lock()
	defer a.profilesMu.Unlock()
	profiles, err := a.store.ListProfiles()
	if err != nil {
		return false
	}
	profile := sshmanager.ResolveProfileEndpoint(profiles, id)
	if profile == nil || profile.EndpointID != endpointID {
		return false
	}
	// Coalesce activity writes without changing the settings revision.
	if time.Since(profile.LastConnectedAt) >= time.Minute {
		profile.LastConnectedAt = time.Now()
		_ = a.store.SaveProfiles(profiles)
		a.refreshSystemTray()
	}
	return true
}

// normalizeProfile sets default values for a profile.
func normalizeProfile(profile *types.Profile) {
	if profile.Terminal != nil {
		normalized := config.NormalizeTerminalSettings(*profile.Terminal)
		profile.Terminal = &normalized
	}
	if profile.SessionLog != nil {
		normalized := config.NormalizeSessionLog(*profile.SessionLog)
		profile.SessionLog = &normalized
	}
	if profile.Port <= 0 {
		profile.Port = 22
	}
	if profile.AuthType == "" {
		profile.AuthType = types.AuthPassword
	}
	if strings.TrimSpace(profile.Name) == "" {
		profile.Name = fmt.Sprintf("%s@%s", profile.Username, profile.Host)
	}
	if profile.Tags == nil {
		profile.Tags = []string{}
	}
	profile.ProxyJumpID = strings.TrimSpace(profile.ProxyJumpID)
	profile.CliAlias = strings.TrimSpace(profile.CliAlias)
	if strings.TrimSpace(profile.CliMode) == "raw-cli" {
		profile.CliMode = "raw-cli"
	} else {
		profile.CliMode = ""
	}
	switch strings.ToLower(strings.TrimSpace(profile.Color)) {
	case "red", "amber", "blue", "green", "purple":
		profile.Color = strings.ToLower(strings.TrimSpace(profile.Color))
	default:
		profile.Color = ""
	}
	if !profile.CliEnabled {
		profile.CliTrustUntil = time.Time{}
		profile.CliTrustMode = ""
	}
	if profile.CliTrustUntil.IsZero() && profile.CliTrustMode != cliTrustSession {
		profile.CliTrustMode = ""
	}
}

func validateProfileCliSettings(profile types.Profile, profiles []types.Profile) error {
	if !profile.CliEnabled {
		return nil
	}
	alias := strings.TrimSpace(profile.CliAlias)
	if alias == "" {
		return errors.New("CLI alias is required when access is enabled")
	}
	if profile.CliTrustMode == cliTrustSession && !profile.CliTrustUntil.IsZero() {
		return errors.New("session trust cannot have a deadline")
	}
	if profile.CliTrustMode != "" && profile.CliTrustMode != "full" && profile.CliTrustMode != cliTrustSession {
		return errors.New("invalid CLI trust mode")
	}
	if profile.CliTrustMode == "full" && profile.CliTrustUntil.After(time.Now().Add(time.Hour)) {
		return errors.New("CLI full trust cannot be granted for more than one hour")
	}
	if profile.CliTrustUntil.After(time.Now().Add(24*time.Hour + time.Minute)) {
		return errors.New("CLI automation trust cannot be granted for more than 24 hours")
	}
	for _, existing := range profiles {
		if existing.ID == profile.ID || !existing.CliEnabled {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(existing.CliAlias), alias) {
			return fmt.Errorf("CLI alias %q is already used", alias)
		}
	}
	return nil
}

// normalizeImportedProxyJumps repairs only profiles touched by the current
// import. Existing relationships win: importing B -> C must not silently erase
// an existing A -> B. Among imported edges, the inner usable hop is retained
// and any outer edge that would require nesting is cleared.
func normalizeImportedProxyJumps(profiles []types.Profile, imported map[int]bool) {
	ids := make(map[string]bool, len(profiles))
	for i := range profiles {
		ids[profiles[i].ID] = true
	}
	for i := range imported {
		jumpID := strings.TrimSpace(profiles[i].ProxyJumpID)
		if jumpID == profiles[i].ID || !ids[jumpID] {
			profiles[i].ProxyJumpID = ""
		}
	}
	referencedByExisting := make(map[string]bool, len(profiles))
	for i := range profiles {
		if !imported[i] && profiles[i].ProxyJumpID != "" {
			referencedByExisting[profiles[i].ProxyJumpID] = true
		}
	}
	for i := range imported {
		if referencedByExisting[profiles[i].ID] {
			profiles[i].ProxyJumpID = ""
		}
	}
	targetUsesJump := make(map[string]bool, len(profiles))
	for i := range profiles {
		targetUsesJump[profiles[i].ID] = profiles[i].ProxyJumpID != ""
	}
	for i := range imported {
		if targetUsesJump[profiles[i].ProxyJumpID] {
			profiles[i].ProxyJumpID = ""
		}
	}
}

const cliTrustSession = "full-session"

type cliSessionGrant struct {
	alias, endpoint string
}

// Only a live native grant can supply this mode. Never interpret a value in
// profiles.json, a backup or an old renderer draft as a session grant.
func (a *App) applySessionTrust(profile *types.Profile) {
	if profile.CliTrustMode == cliTrustSession {
		profile.CliTrustMode = ""
		profile.CliTrustUntil = time.Time{}
	}
	if grant, ok := a.cliSessionTrust.Load(profile.ID); ok && profile.CliEnabled &&
		grant == (cliSessionGrant{profile.CliAlias, profile.EndpointID}) {
		profile.CliTrustMode = cliTrustSession
		profile.CliTrustUntil = time.Time{}
	}
}

// Recompute all routes after a successful edit under profilesMu. A jump
// host edit can also invalidate grants on profiles outside the edit set.
func (a *App) commitProfiles(profiles []types.Profile) error {
	if err := a.store.SaveProfiles(profiles); err != nil {
		return err
	}
	sshmanager.ResolveProfileEndpoints(profiles)
	current := make(map[string]cliSessionGrant)
	for _, profile := range profiles {
		if profile.CliEnabled {
			current[profile.ID] = cliSessionGrant{profile.CliAlias, profile.EndpointID}
		}
	}
	a.cliSessionTrust.Range(func(key, grant any) bool {
		if target, exists := current[key.(string)]; !exists || target != grant {
			a.cliSessionTrust.Delete(key)
		}
		return true
	})
	return nil
}

// Commit the normal-approval fallback to disk before publishing a grant.
// Callers hold profilesMu from consent through the final in-memory update.
func (a *App) saveProfileWithTrust(profiles []types.Profile, index int) error {
	profile := &profiles[index]
	session := profile.CliTrustMode == cliTrustSession
	if session {
		profile.CliTrustMode = ""
	}
	if err := a.commitProfiles(profiles); err != nil {
		return err
	}
	if session {
		profile.CliTrustMode = cliTrustSession
		a.cliSessionTrust.Store(profile.ID, cliSessionGrant{profile.CliAlias, profile.EndpointID})
	} else {
		a.cliSessionTrust.Delete(profile.ID)
	}
	return nil
}

func cliProfileTrustActive(profile types.Profile, now time.Time) bool {
	if profile.CliTrustMode == cliTrustSession {
		return profile.CliEnabled && profile.CliTrustUntil.IsZero()
	}
	if !profile.CliEnabled || !profile.CliTrustUntil.After(now) {
		return false
	}
	return profile.CliTrustMode == "" || (profile.CliTrustMode == "full" && !profile.CliTrustUntil.After(now.Add(time.Hour)))
}

func cliProfileFullTrustActive(profile types.Profile, now time.Time) bool {
	return cliProfileTrustActive(profile, now) && (profile.CliTrustMode == "full" || profile.CliTrustMode == cliTrustSession)
}

func cliTrustNeedsConfirmation(previous, next types.Profile, now time.Time) bool {
	if !cliProfileTrustActive(next, now) {
		return false
	}
	if next.CliTrustMode == cliTrustSession {
		return previous.CliTrustMode != cliTrustSession || previous.CliAlias != next.CliAlias || previous.EndpointID != next.EndpointID
	}
	return !cliProfileTrustActive(previous, now) || next.CliTrustUntil.After(previous.CliTrustUntil) ||
		(next.CliTrustMode == "full" && previous.CliTrustMode != "full")
}

// sanitizeProfiles removes sensitive data from a list of profiles.
func sanitizeProfiles(profiles []types.Profile) []types.Profile {
	out := make([]types.Profile, len(profiles))
	for i, profile := range profiles {
		out[i] = sanitizeProfile(profile)
	}
	sshmanager.ResolveProfileEndpoints(out)
	return out
}

// sanitizeProfile removes sensitive data from a profile.
func sanitizeProfile(profile types.Profile) types.Profile {
	profile.Password = ""
	profile.PrivateKeyPassphrase = ""
	return profile
}

// truncate limits a string to maxLen characters. It counts runes, not bytes:
// the truncated text lands in native dialogs, and cutting a multibyte
// character in half would end a Chinese command preview with mojibake.
func truncate(s string, maxLen int) string {
	if len(s) <= maxLen {
		return s
	}
	runes := []rune(s)
	if len(runes) <= maxLen {
		return s
	}
	return string(runes[:maxLen]) + "..."
}

// shellescape escapes a string for safe shell usage.
func shellescape(s string) string {
	if s == "" {
		return "''"
	}
	safe := true
	for _, c := range s {
		if !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '/') {
			safe = false
			break
		}
	}
	if safe {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", "'\\''") + "'"
}
