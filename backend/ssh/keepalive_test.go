package sshmanager

import "testing"

func TestManagerKeepAliveIntervalClamping(t *testing.T) {
	m := NewManager("", nil, nil)
	if got := m.KeepAliveInterval(); got != 30 {
		t.Fatalf("default KeepAliveInterval = %d, want 30", got)
	}
	cases := []struct {
		in   int
		want int
	}{
		{0, 0},
		{5, 10},
		{60, 60},
		{500, 300},
		{-10, 30},
	}
	for _, tc := range cases {
		m.SetKeepAliveInterval(tc.in)
		if got := m.KeepAliveInterval(); got != tc.want {
			t.Fatalf("SetKeepAliveInterval(%d) -> %d, want %d", tc.in, got, tc.want)
		}
	}
}
