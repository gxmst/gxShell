package core

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestOutputRingWrappedUTF8Tails(t *testing.T) {
	for capacity := 1; capacity < 48; capacity++ {
		b := NewOutputBuffer(capacity)
		var all string
		for _, chunk := range []string{"你", "好", "abc", "🌍", strings.Repeat("中😺", 20), "\r\n", "终"} {
			b.appendChunk("a", chunk, 2)
			all += chunk
			for cursor := 0; cursor <= len(all); cursor++ {
				start := max(cursor, len(all)-capacity)
				for start < len(all) && !utf8.RuneStart(all[start]) {
					start++
				}
				got := b.from("a", uint64(cursor))
				if got.Data != all[start:] || got.StartOffset != uint64(start) || got.OutputOffset != uint64(len(all)) || got.Generation != 2 {
					t.Fatalf("size %d cursor %d got %#v, want %q starting at %d", capacity, cursor, got, all[start:], start)
				}
			}
		}
		b.appendChunk("a", "Z", 3)
		if got := b.Snapshot("a"); got != "Z" {
			t.Fatalf("old generation survived: %q", got)
		}
		b.Clear("a")
		if b.Snapshot("a") != "" {
			t.Fatal("clear retained output")
		}
	}
}

func TestOutputRingSmallAppendsDoNotAllocate(t *testing.T) {
	b := NewOutputBuffer(maxOutputBufferBytes)
	b.Append("full", strings.Repeat("x", maxOutputBufferBytes))
	allocations := testing.AllocsPerRun(10, func() {
		for i := 0; i < 1000; i++ {
			b.Append("full", "AB")
		}
	})
	if allocations != 0 {
		t.Fatalf("1000 appends allocated %.1f times", allocations)
	}
	if got := b.Snapshot("full"); len(got) != maxOutputBufferBytes || !strings.HasSuffix(got, strings.Repeat("AB", 1000)) {
		t.Fatal("ring dropped recent output")
	}
}

func BenchmarkOutputRingSmallAppends(b *testing.B) {
	buf := NewOutputBuffer(maxOutputBufferBytes)
	buf.Append("full", strings.Repeat("x", maxOutputBufferBytes))
	b.ReportAllocs()
	for b.Loop() {
		for i := 0; i < 1000; i++ {
			buf.Append("full", "AB")
		}
	}
}
