package localterm

import (
	"reflect"
	"testing"
)

func encodeUTF16LE(s string, withBOM bool) []byte {
	var out []byte
	if withBOM {
		out = append(out, 0xFF, 0xFE)
	}
	for _, r := range s {
		out = append(out, byte(r), byte(r>>8))
	}
	return out
}

func TestParseWSLDistroListUTF16LEWithBOM(t *testing.T) {
	raw := encodeUTF16LE("Ubuntu-24.04\r\ndocker-desktop\r\ndocker-desktop-data\r\nDebian\r\n", true)
	got := parseWSLDistroList(raw)
	want := []string{"Ubuntu-24.04", "Debian"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func TestParseWSLDistroListUTF16LENoBOM(t *testing.T) {
	raw := encodeUTF16LE("Ubuntu\r\nAlpine\r\n", false)
	got := parseWSLDistroList(raw)
	want := []string{"Ubuntu", "Alpine"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func TestParseWSLDistroListUTF8AndDedupe(t *testing.T) {
	raw := []byte("Ubuntu\nubuntu\nArch\n\n")
	got := parseWSLDistroList(raw)
	want := []string{"Ubuntu", "Arch"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}
