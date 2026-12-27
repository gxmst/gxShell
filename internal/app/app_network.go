package app

// Network diagnostics (traceroute/ping) and SSH tunnel bindings.

import (
	"strings"

	sshmanager "gxShell/backend/ssh"
	"gxShell/backend/types"
)

// TraceRoute performs a traceroute to the target server.
func (a *App) TraceRoute(sessionID string) (*types.NetworkPath, error) {
	info, err := a.ssh.Get(sessionID)
	if err != nil {
		return nil, err
	}
	return a.net.TraceRoute(info.Host)
}

// PingHost pings the target server. count is clamped to at most 20 probes so a
// renderer request cannot pin the session in a long measurement loop; a
// non-positive count falls back to the backend default.
func (a *App) PingHost(sessionID string, count int) (*types.NetworkPath, error) {
	if count > 20 {
		count = 20
	}
	client, err := a.ssh.Client(sessionID)
	if err != nil {
		return nil, err
	}
	info, err := a.ssh.Get(sessionID)
	if err != nil {
		return nil, err
	}
	return a.net.Ping(client, info.Host, count)
}

// StartNetworkPing starts continuous ping monitoring.
func (a *App) StartNetworkPing(sessionID string, intervalSec int) error {
	client, err := a.ssh.Client(sessionID)
	if err != nil {
		return err
	}
	info, err := a.ssh.Get(sessionID)
	if err != nil {
		return err
	}
	a.net.StartPing(sessionID, client, info.Host, intervalSec)
	return nil
}

// StopNetworkPing stops continuous ping monitoring.
func (a *App) StopNetworkPing(sessionID string) {
	a.net.StopPing(sessionID)
}

// GetNetworkPath returns cached network path information.
func (a *App) GetNetworkPath(sessionID string) (*types.NetworkPath, error) {
	client, err := a.ssh.Client(sessionID)
	if err != nil {
		return nil, err
	}
	info, err := a.ssh.Get(sessionID)
	if err != nil {
		return nil, err
	}
	path := a.net.GetPath(info.Host)
	if path == nil {
		return a.net.Ping(client, info.Host, 4)
	}
	return path, nil
}

// ListTunnelStatus returns SSH tunnel status for a session.
func (a *App) ListTunnelStatus(sessionID string) []types.TunnelStatus {
	return a.tunnels.ListStatus(sessionID)
}

// RestartTunnels restarts all SSH tunnels for a session.
func (a *App) RestartTunnels(sessionID string) ([]types.TunnelStatus, error) {
	info, err := a.ssh.Get(sessionID)
	if err != nil {
		return nil, err
	}
	profile, err := a.getProfileForConnect(info.ProfileID)
	if err != nil {
		return nil, err
	}
	if profile.EndpointID != info.EndpointID {
		return nil, sshmanager.ErrEndpointChanged
	}
	client, err := a.ssh.Client(sessionID)
	if err != nil {
		return nil, err
	}
	a.tunnels.StopTunnels(sessionID)
	return a.tunnels.StartTunnels(sessionID, client, profile.Tunnels), nil
}

// A quick connection has no saved rules. A saved profile, including its jump
// route, must still point to this session before a rule can be edited.
func (a *App) tunnelProfile(info types.SessionInfo) (*types.Profile, error) {
	profiles, err := a.ListProfiles()
	if err != nil {
		return nil, err
	}
	for i := range profiles {
		profile := &profiles[i]
		if profile.ID != info.ProfileID {
			continue
		}
		if profile.EndpointID != info.EndpointID {
			return nil, sshmanager.ErrEndpointChanged
		}
		return profile, nil
	}
	if strings.HasPrefix(info.ProfileID, "quick-") {
		return nil, nil
	}
	return nil, sshmanager.ErrEndpointChanged
}

// Read the current profile again under the write lock so an edit concurrent
// with opening a listener cannot persist the rule on another destination.
func (a *App) editTunnelRules(info types.SessionInfo, edit func(*types.Profile) bool) error {
	a.profilesMu.Lock()
	defer a.profilesMu.Unlock()
	profile, err := a.tunnelProfile(info)
	if err != nil || profile == nil {
		return err
	}
	if !edit(profile) {
		return nil
	}
	_, err = a.updateProfileLocked(*profile)
	return err
}

// AddTunnelRule adds a new SSH tunnel rule and starts it.
func (a *App) AddTunnelRule(sessionID string, rule types.TunnelRule) (types.TunnelStatus, error) {
	info, err := a.ssh.Get(sessionID)
	if err != nil {
		return types.TunnelStatus{}, err
	}
	profile, err := a.tunnelProfile(info)
	if err != nil {
		return types.TunnelStatus{}, err
	}
	client, err := a.ssh.Client(sessionID)
	if err != nil {
		return types.TunnelStatus{}, err
	}
	if rule.ID == "" {
		rule.ID = types.NewID("tunnel")
	}
	status := a.tunnels.AddTunnel(sessionID, client, rule)
	if status.Active && profile != nil {
		err = a.editTunnelRules(info, func(profile *types.Profile) bool {
			profile.Tunnels = append(profile.Tunnels, rule)
			return true
		})
		if err != nil {
			a.tunnels.RemoveTunnel(sessionID, rule.ID)
			return types.TunnelStatus{}, err
		}
	}
	return status, nil
}

// RemoveTunnelRule removes an SSH tunnel rule.
func (a *App) RemoveTunnelRule(sessionID string, ruleID string) error {
	info, err := a.ssh.Get(sessionID)
	if err != nil {
		return err
	}
	err = a.editTunnelRules(info, func(profile *types.Profile) bool {
		for i, r := range profile.Tunnels {
			if r.ID == ruleID {
				profile.Tunnels = append(profile.Tunnels[:i], profile.Tunnels[i+1:]...)
				return true
			}
		}
		return false
	})
	if err != nil {
		return err
	}
	a.tunnels.RemoveTunnel(sessionID, ruleID)
	return nil
}
