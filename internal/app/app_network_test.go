package app

import (
	"errors"
	"testing"

	sshmanager "gxShell/backend/ssh"
	"gxShell/backend/types"
)

func TestTunnelRuleEditsCheckRouteBeforeStartAndBeforeSave(t *testing.T) {
	app := newProfileTestApp(t)
	profiles := []types.Profile{
		{ID: "db", Host: "db.test", ProxyJumpID: "jump", RememberPassword: true},
		{ID: "jump", Host: "jump.test"},
	}
	if err := app.store.SaveProfiles(profiles); err != nil {
		t.Fatal(err)
	}
	current, err := app.GetProfile("db")
	if err != nil {
		t.Fatal(err)
	}
	info := types.SessionInfo{ProfileID: current.ID, EndpointID: current.EndpointID}
	if profile, err := app.tunnelProfile(info); err != nil || profile == nil {
		t.Fatalf("matching profile rejected before starting a tunnel: %v", err)
	}
	// A concurrent profile edit may land while the listener is opening.
	profiles[0].Name = "renamed"
	if err := app.store.SaveProfiles(profiles); err != nil {
		t.Fatal(err)
	}
	if err := app.editTunnelRules(info, func(profile *types.Profile) bool {
		profile.Tunnels = append(profile.Tunnels, types.TunnelRule{ID: "one", Type: types.TunnelLocal})
		return true
	}); err != nil {
		t.Fatal(err)
	}
	profiles, err = app.store.ListProfiles()
	if err != nil || profiles[0].Name != "renamed" || len(profiles[0].Tunnels) != 1 {
		t.Fatalf("lost the edit or the tunnel: %v", err)
	}
	profiles[1].Host = "other-jump.test"
	if err := app.store.SaveProfiles(profiles); err != nil {
		t.Fatal(err)
	}
	if _, err := app.tunnelProfile(info); !errors.Is(err, sshmanager.ErrEndpointChanged) {
		t.Fatalf("changed target allowed before starting a tunnel: %v", err)
	}
	err = app.editTunnelRules(info, func(*types.Profile) bool {
		t.Fatal("changed route allowed a rule edit")
		return true
	})
	if !errors.Is(err, sshmanager.ErrEndpointChanged) {
		t.Fatalf("changed target allowed while saving: %v", err)
	}
}

func TestQuickTunnelRuleIsTemporary(t *testing.T) {
	app := newProfileTestApp(t)
	info := types.SessionInfo{ProfileID: "quick-session", EndpointID: "route"}
	if profile, err := app.tunnelProfile(info); err != nil || profile != nil {
		t.Fatalf("expected a temporary tunnel: %v", err)
	}
	if err := app.editTunnelRules(info, func(*types.Profile) bool {
		t.Fatal("tried to persist a temporary tunnel")
		return true
	}); err != nil {
		t.Fatal(err)
	}
	info.ProfileID = "deleted-profile"
	if _, err := app.tunnelProfile(info); !errors.Is(err, sshmanager.ErrEndpointChanged) {
		t.Fatalf("treated a deleted profile as a quick connection: %v", err)
	}
}
