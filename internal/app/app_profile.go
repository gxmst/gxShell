package app

import (
	"context"
	"errors"
	"time"

	"gxShell/backend/logger"
	sshmanager "gxShell/backend/ssh"
	"gxShell/backend/types"

	runtime "gxShell/internal/desktop"
)

// ListProfiles returns all server profiles with sanitized credentials.
func (a *App) ListProfiles() ([]types.Profile, error) {
	profiles, err := a.store.ListProfiles()
	if err != nil {
		return nil, err
	}
	return a.profilesForUI(profiles), nil
}

func (a *App) profilesForUI(profiles []types.Profile) []types.Profile {
	profiles = sanitizeProfiles(profiles)
	for i := range profiles {
		a.applySessionTrust(&profiles[i])
	}
	return profiles
}

// GetProfile returns a single profile by ID with sanitized credentials.
func (a *App) GetProfile(id string) (types.Profile, error) {
	profile, err := a.getProfileForConnect(id)
	a.applySessionTrust(&profile)
	return sanitizeProfile(profile), err
}

// CreateProfile creates a new server profile.
func (a *App) CreateProfile(profile types.Profile) (types.Profile, error) {
	return a.createProfile(a.ctx.Get(), profile)
}

func (a *App) createProfile(ctx context.Context, profile types.Profile) (types.Profile, error) {
	a.profilesMu.Lock()
	defer a.profilesMu.Unlock()
	profiles, err := a.store.ListProfiles()
	if err != nil {
		return types.Profile{}, err
	}
	now := time.Now()
	profile.ID = types.NewID("profile")
	profile.CreatedAt = now
	profile.UpdatedAt = now
	normalizeProfile(&profile)
	if err := validateProfileCliSettings(profile, profiles); err != nil {
		return types.Profile{}, err
	}
	if err := sshmanager.ValidateProfileProxyJump(profile, profiles); err != nil {
		return types.Profile{}, err
	}
	trustChanged := cliTrustNeedsConfirmation(types.Profile{}, profile, now)
	if trustChanged && !a.confirmCliProfileTrust(ctx, profile) {
		return types.Profile{}, errors.New("CLI full-trust activation was not confirmed")
	}
	if err := a.saveProfileSecrets(&profile); err != nil {
		return types.Profile{}, err
	}
	profiles = append(profiles, profile)
	if err := a.saveProfileWithTrust(profiles, len(profiles)-1); err != nil {
		return types.Profile{}, err
	}
	if trustChanged {
		a.logCliTrustEnabled(profile)
	}
	runtime.EventsEmit(ctx, "profiles:changed")
	a.refreshSystemTray()
	return sanitizeProfile(profiles[len(profiles)-1]), nil
}

// UpdateProfile updates an existing server profile.
func (a *App) UpdateProfile(profile types.Profile) (types.Profile, error) {
	a.profilesMu.Lock()
	defer a.profilesMu.Unlock()
	return a.updateProfileLocked(profile)
}

// updateProfileLocked is UpdateProfile's body for callers that already hold
// profilesMu around a larger read-modify-write cycle (tunnel rule persistence).
func (a *App) updateProfileLocked(profile types.Profile) (types.Profile, error) {
	return a.updateProfileFrom(a.ctx.Get(), profile, false)
}

// SaveConnectionProfile attaches consent to the originating editor and detects
// a stale draft before applying it over another window's changes.
func (a *App) SaveConnectionProfile(caller context.Context, profile types.Profile) (types.Profile, error) {
	ctx := runtime.CallerContext(caller, a.ctx.Get())
	if profile.ID == "" {
		return a.createProfile(ctx, profile)
	}
	a.profilesMu.Lock()
	defer a.profilesMu.Unlock()
	return a.updateProfileFrom(ctx, profile, true)
}

func (a *App) updateProfileFrom(ctx context.Context, profile types.Profile, checkVersion bool) (types.Profile, error) {
	profiles, err := a.store.ListProfiles()
	if err != nil {
		return types.Profile{}, err
	}
	for i := range profiles {
		if profiles[i].ID == profile.ID {
			previous := profiles[i]
			if checkVersion && !profile.UpdatedAt.Equal(previous.UpdatedAt) {
				return types.Profile{}, errors.New("profile_changed")
			}
			profile.LastConnectedAt = previous.LastConnectedAt
			if profile.RememberPassword && profile.Password == "" {
				profile.Password = profiles[i].Password
			}
			if profile.RememberPassword && profile.PrivateKeyPassphrase == "" {
				profile.PrivateKeyPassphrase = profiles[i].PrivateKeyPassphrase
			}
			profile.CreatedAt = profiles[i].CreatedAt
			profile.UpdatedAt = time.Now()
			normalizeProfile(&profile)
			if err := validateProfileCliSettings(profile, profiles); err != nil {
				return types.Profile{}, err
			}
			if err := sshmanager.ValidateProfileProxyJump(profile, profiles); err != nil {
				return types.Profile{}, err
			}
			if profile.CliTrustMode == cliTrustSession {
				previous = *sshmanager.ResolveProfileEndpoint(profiles, profile.ID)
				a.applySessionTrust(&previous)
				profiles[i] = profile
				profile.EndpointID = sshmanager.ResolveProfileEndpoint(profiles, profile.ID).EndpointID
			}
			trustChanged := cliTrustNeedsConfirmation(previous, profile, time.Now())
			if trustChanged && !a.confirmCliProfileTrust(ctx, profile) {
				return types.Profile{}, errors.New("CLI full-trust activation was not confirmed")
			}
			if err := a.saveProfileSecrets(&profile); err != nil {
				return types.Profile{}, err
			}
			profiles[i] = profile
			if err := a.saveProfileWithTrust(profiles, i); err != nil {
				return types.Profile{}, err
			}
			if trustChanged {
				a.logCliTrustEnabled(profile)
			}
			if a.ssh != nil {
				a.ssh.UpdateSessionColor(profiles[i])
			}
			runtime.EventsEmit(ctx, "profiles:changed")
			a.refreshSystemTray()
			return sanitizeProfile(profiles[i]), nil
		}
	}
	return types.Profile{}, errors.New("profile not found")
}

func (a *App) logCliTrustEnabled(profile types.Profile) {
	if a.log == nil {
		return
	}
	fields := logger.LogFields{
		"profileID": profile.ID,
		"alias":     profile.CliAlias,
		"trustMode": profile.CliTrustMode,
	}
	if !profile.CliTrustUntil.IsZero() {
		fields["trustUntil"] = profile.CliTrustUntil.UTC().Format(time.RFC3339Nano)
	}
	a.log.InfoFields("CLI automation trust enabled", fields)
}

// confirmCliProfileTrust is the backend consent boundary for enabling or
// extending prompt-free CLI access. Keeping it here means a compromised
// renderer cannot bypass the warning by calling UpdateProfile directly.
func (a *App) confirmCliProfileTrust(ctx context.Context, profile types.Profile) bool {
	if a.cliTrustConfirmFn != nil {
		return a.cliTrustConfirmFn(profile)
	}
	if ctx == nil {
		return false
	}
	zh := false
	if settings, err := a.store.GetSettings(); err == nil {
		zh = settings.Language == "zh-CN"
	}
	alias := profile.CliAlias
	until := profile.CliTrustUntil.Local().Format("2006-01-02 15:04:05")
	title := "Enable time-limited CLI automation trust?"
	message := "Until " + until + ", processes with the local gxShell CLI token may run scoped T1 changes and bounded local T2 operations on " + alias + " without another prompt. Undecidable, external, credential, self-locking, and critical commands still require native approval; every T3 command is confirmed separately. Trusted remote-to-remote copies may also skip their prompt.\n\n" +
		"Scripts, build tools, and interpreters can run arbitrary code, so this classifier is not a sandbox. Only enable automation trust for a controlled workflow whose code and dependencies you accept. Local file transfers, secret changes, and tunnels still require confirmation.\n\nEnable automation trust for this server?"
	if zh {
		title = "开启限时 CLI 自动化信任？"
		message = "在 " + until + " 前，持有本机 gxShell CLI token 的进程可以在 " + alias + " 上无提示执行范围明确的 T1 变更和服务器内影响局部的 T2 操作。无法判断、跨系统、凭据、可能断联及高危命令仍需原生框授权，每条 T3 命令都必须单独确认。受信任服务器之间的远程复制也可以跳过确认。\n\n" +
			"脚本、构建工具和解释器都能执行任意代码，风险分类器不是沙箱。只有在你认可工作流代码及依赖时才开启自动化信任。本地文件传输、secret 变更和隧道仍需确认。\n\n是否为这台服务器开启自动化信任？"
	}
	if profile.CliTrustMode == "full" || profile.CliTrustMode == cliTrustSession {
		title = "Enable full CLI trust for one hour?"
		if profile.CliTrustMode == cliTrustSession {
			title = "Enable full CLI trust until gxShell exits?"
			until = "gxShell exits"
		}
		message = "Until " + until + ", processes with the local gxShell CLI token may execute all T1, T2 and T3 commands on " + alias + " without approval prompts, including use of saved credentials and reads of sensitive files. Output/context protection remains enabled. A limited static guard blocks recognized critical-directory removal, disk destruction and fork bombs; arbitrary scripts are not sandboxed.\n\nEnable full trust for this server?"
		if zh {
			title = "开启一小时 CLI 完全信任？"
			if profile.CliTrustMode == cliTrustSession {
				title = "开启 CLI 完全信任直到 gxShell 退出？"
				until = "gxShell 退出"
			}
			message = "在 " + until + " 前，持有本机 gxShell CLI token 的进程可以在 " + alias + " 上执行所有 T1、T2、T3 命令，包括使用已保存的凭据和读取敏感文件，不再弹出执行审批。输出和 AI 上下文保护仍然开启。有限的静态规则会拦截已识别的关键目录删除、毁盘和 fork bomb；任意脚本不受沙箱约束。\n\n是否为这台服务器开启完全信任？"
		}
	}
	a.nativeDialogMu.Lock()
	defer a.nativeDialogMu.Unlock()
	res, err := runtime.MessageDialog(ctx, runtime.MessageDialogOptions{
		Type:          runtime.QuestionDialog,
		Title:         title,
		Message:       message,
		Buttons:       []string{"Yes", "No"},
		DefaultButton: "No",
		CancelButton:  "No",
	})
	if err != nil {
		if a.log != nil {
			a.log.ErrorFields("CLI full-trust warning dialog failed", logger.LogFields{"error": err.Error()})
		}
		return false
	}
	return res == "Yes"
}

// RevokeCliTrust immediately blocks new prompt-free requests for one profile.
// Commands and jobs that already passed authorization continue running.
func (a *App) RevokeCliTrust(profileID string) error {
	a.profilesMu.Lock()
	defer a.profilesMu.Unlock()
	// A session grant is entirely in memory. Revocation must take effect even
	// when the store is unavailable or cannot persist the updated revision.
	_, revoked := a.cliSessionTrust.LoadAndDelete(profileID)
	if revoked {
		defer runtime.EventsEmit(a.ctx.Get(), "profiles:changed")
	}
	profiles, err := a.store.ListProfiles()
	if err != nil {
		return err
	}
	for i := range profiles {
		if profiles[i].ID != profileID {
			continue
		}
		profiles[i].CliTrustUntil = time.Time{}
		profiles[i].CliTrustMode = ""
		profiles[i].UpdatedAt = time.Now()
		if err := a.saveProfileWithTrust(profiles, i); err != nil {
			return err
		}
		if a.log != nil {
			a.log.InfoFields("CLI automation trust revoked", logger.LogFields{"profileID": profileID, "alias": profiles[i].CliAlias})
		}
		if !revoked {
			runtime.EventsEmit(a.ctx.Get(), "profiles:changed")
		}
		return nil
	}
	return errors.New("profile not found")
}

// DeleteProfile deletes a server profile and clears references.
func (a *App) DeleteProfile(id string) error {
	a.profilesMu.Lock()
	defer a.profilesMu.Unlock()
	profiles, err := a.store.ListProfiles()
	if err != nil {
		return err
	}
	next := profiles[:0]
	found := false
	for _, profile := range profiles {
		if profile.ID != id {
			if profile.ProxyJumpID == id {
				profile.ProxyJumpID = ""
			}
			next = append(next, profile)
		} else {
			found = true
		}
	}
	if found {
		a.secrets.Delete(id)
	}
	if err := a.commitProfiles(next); err != nil {
		return err
	}
	runtime.EventsEmit(a.ctx.Get(), "profiles:changed")
	a.refreshSystemTray()
	return nil
}

// DuplicateProfile creates a copy of an existing profile.
func (a *App) DuplicateProfile(id string) (types.Profile, error) {
	profile, err := a.GetProfile(id)
	if err != nil {
		return types.Profile{}, err
	}
	profile.ID = ""
	profile.Name = profile.Name + " Copy"
	// Trust is an explicit local, time-bound consent and never follows a copy.
	profile.CliTrustUntil = time.Time{}
	profile.CliTrustMode = ""
	// Neither does the CLI identity. An alias is the name a CLI caller uses to
	// address a host, and validateProfileCliSettings rejects a second profile
	// claiming the same one — so duplicating a CLI-enabled profile used to fail
	// outright with "CLI alias is already used". Minting a fresh alias is not
	// the answer either: it would hand automation a host name the user never
	// chose. The copy starts without CLI access, the same way the import path
	// resolves an alias collision, and re-enabling it in the profile editor is
	// the explicit consent that granting CLI access is meant to be.
	profile.CliEnabled = false
	profile.CliAlias = ""
	// GetProfile never exposes credentials. Keeping RememberPassword=true on a
	// copy would therefore create a misleading profile that claims to have a
	// saved secret but cannot connect without prompting. Copies deliberately
	// start with credential saving disabled and can be opted in after re-entry.
	profile.RememberPassword = false
	return a.CreateProfile(profile)
}

// SelectPrivateKey opens a file dialog to select an SSH private key.
func (a *App) SelectPrivateKey(ctx context.Context) (string, error) {
	return runtime.OpenFileDialog(runtime.CallerContext(ctx, a.ctx.Get()), runtime.OpenDialogOptions{
		Title: "Select private key",
	})
}
