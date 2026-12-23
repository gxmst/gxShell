package app

import "testing"

func TestClassifyCommandForRawCLIMode(t *testing.T) {
	readOnly := []string{
		"display ip interface brief",
		"show version",
		"ping 10.0.0.1",
		"tracert 10.0.0.1",
	}
	for _, cmd := range readOnly {
		got := classifyCommandForMode(cmd, "raw-cli")
		if got.Tier != tierObserve {
			t.Fatalf("raw-cli %q tier = %v, want T0", cmd, got.Tier)
		}
	}

	mutating := []string{
		"system-view",
		"configure terminal",
		"undo interface GigabitEthernet0/0/1",
		"display version; system-view",
		"show version | redirect flash:/out.txt",
	}
	for _, cmd := range mutating {
		got := classifyCommandForMode(cmd, "raw-cli")
		if got.Tier < tierBounded {
			t.Fatalf("raw-cli %q tier = %v, want >= T2", cmd, got.Tier)
		}
	}

	critical := []string{
		"reboot",
		"reload",
		"reset",
		"reset saved-configuration",
		"erase startup-config",
		"show running-config",
		"display current-configuration",
		"show startup-config",
		"show run",
		"show start | include password",
		"display current",
		"display saved",
	}
	for _, cmd := range critical {
		got := classifyCommandForMode(cmd, "raw-cli")
		if got.Tier != tierCritical {
			t.Fatalf("raw-cli %q tier = %v, want T3", cmd, got.Tier)
		}
	}
}
