package backup

import (
	"fmt"

	sshmanager "gxShell/backend/ssh"
	"gxShell/backend/types"
)

// RemapJumpHosts resolves references after all imported profiles have local IDs.
// Each new profile carries its route derived from the original backup snapshot.
// A local gateway kept by ID may have been edited since that backup was made.
func RemapJumpHosts(profiles []types.Profile, firstImported int, idMap map[string]string) error {
	byID := make(map[string]*types.Profile, len(profiles))
	for i := range profiles {
		byID[profiles[i].ID] = &profiles[i]
	}
	for i := firstImported; i < len(profiles); i++ {
		p := &profiles[i]
		if p.ProxyJumpID != "" {
			jumpID := idMap[p.ProxyJumpID]
			jump := byID[jumpID]
			if jumpID == "" || jump == nil {
				return fmt.Errorf("missing backup jump host for %s", p.Name)
			}
			if jump.ID == p.ID || jump.ProxyJumpID != "" {
				return fmt.Errorf("invalid backup jump host for %s", p.Name)
			}
			if sshmanager.EndpointID(*p, *jump) != p.EndpointID {
				return fmt.Errorf("jump host changed for %s, import a copy to retain its original route", p.Name)
			}
			p.ProxyJumpID = jumpID
		}
		p.EndpointID = ""
	}
	return nil
}
