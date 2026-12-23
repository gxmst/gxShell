package sftpmanager

import (
	"bytes"
	"errors"
	"strings"
	"testing"

	"github.com/pkg/sftp"

	"gxShell/backend/document"
)

func TestNewRemoteBackupPathIsUnique(t *testing.T) {
	first := newRemoteBackupPath("/etc/nginx/nginx.conf")
	second := newRemoteBackupPath("/etc/nginx/nginx.conf")
	if first == second || !strings.HasPrefix(first, "/etc/nginx/nginx.conf.bak.") || !strings.HasPrefix(second, "/etc/nginx/nginx.conf.bak.") {
		t.Fatal("backup path collision or lost sibling prefix")
	}
}

func TestSaveTextRequiresReadableCurrentFile(t *testing.T) {
	const limit = 512 * 1024
	for name, content := range map[string][]byte{
		"oversize": bytes.Repeat([]byte("a"), limit+1),
		"legacy":   {0xd6, 0xd0, 0xce, 0xc4},
		"binary":   {1, 0, 3},
		"changed":  []byte("third party edit"),
	} {
		t.Run(name, func(t *testing.T) {
			m, c := newTransferTestManager(t, sftp.InMemHandler())
			putTransferTestFile(t, c, "/notes", content)
			result, err := m.SaveText("test", "/notes", "edited", document.Version([]byte("original")), true, limit)
			if name == "changed" {
				if err != nil || !result.Conflict {
					t.Fatalf("expected conflict, got %+v %v", result, err)
				}
			} else if err == nil {
				t.Fatal("saved invalid text or oversized file")
			}
			if result.Saved || !bytes.Equal(readTransferTestFile(t, c, "/notes"), content) {
				t.Fatal("original lost")
			}
		})
	}
}

func TestSaveTextBackupAndRetry(t *testing.T) {
	handlers := sftp.InMemHandler()
	writer := &saveFailureWriter{base: handlers.FilePut}
	handlers.FilePut = writer
	m, c := newTransferTestManager(t, handlers)
	original := []byte("initial")
	putTransferTestFile(t, c, "/notes", original)
	writer.denyTemp.Store(true)
	if _, err := m.SaveText("test", "/notes", "edited", document.Version(original), true, 1024); err == nil {
		t.Fatal("missing backup failure")
	}
	if !bytes.Equal(readTransferTestFile(t, c, "/notes"), original) {
		t.Fatal("replaced despite failed backup")
	}
	writer.denyTemp.Store(false)
	result, err := m.SaveText("test", "/notes", "edited", document.Version(original), true, 1024)
	if err != nil || !result.Saved || result.Version != document.Version([]byte("edited")) {
		t.Fatalf("retry: %+v %v", result, err)
	}
	if !bytes.Equal(readTransferTestFile(t, c, result.BackupPath), original) || string(readTransferTestFile(t, c, "/notes")) != "edited" {
		t.Fatal("backup or replacement bytes differ")
	}
}

func TestSaveTextBacksUpEachEditThroughSymlink(t *testing.T) {
	m, client := newTransferTestManager(t, sftp.InMemHandler())
	putTransferTestFile(t, client, "/target.conf", []byte("original"))
	if err := client.Symlink("/target.conf", "/enabled.conf"); err != nil {
		t.Fatal(err)
	}
	previous := "original"
	for _, text := range []string{"first", "second"} {
		result, err := m.SaveText("test", "/enabled.conf", text, document.Version([]byte(previous)), true, 1024)
		if err != nil || !result.Saved {
			t.Fatalf("save through symlink: %+v, %v", result, err)
		}
		if !strings.HasPrefix(result.BackupPath, "/enabled.conf.bak.") || string(readTransferTestFile(t, client, result.BackupPath)) != previous {
			t.Fatalf("missing previous revision: %q", result.BackupPath)
		}
		if link, err := client.ReadLink("/enabled.conf"); err != nil || link != "/target.conf" {
			t.Fatalf("symlink changed: %q, %v", link, err)
		}
		previous = text
	}
}

func TestCheckedWritePreservesTargetChangedDuringUpload(t *testing.T) {
	m, client := newTransferTestManager(t, sftp.InMemHandler())
	putTransferTestFile(t, client, "/notes", []byte("original"))
	conflict := errors.New("concurrent edit")
	err := m.WriteRemoteFileChecked("test", "/notes", []byte("snapshot"), func() error {
		entries, err := client.ReadDir("/")
		if err != nil || len(entries) != 2 {
			t.Fatalf("expected original and staged file before check: %v, %v", entries, err)
		}
		putTransferTestFile(t, client, "/notes", []byte("changed"))
		return conflict
	})
	if !errors.Is(err, conflict) || string(readTransferTestFile(t, client, "/notes")) != "changed" {
		t.Fatalf("target was overwritten: %v", err)
	}
	if entries, err := client.ReadDir("/"); err != nil || len(entries) != 1 {
		t.Fatalf("temporary file leaked: %v, %v", entries, err)
	}
}

func TestCheckedWriteRejectsRetargetedLink(t *testing.T) {
	m, client := newTransferTestManager(t, sftp.InMemHandler())
	putTransferTestFile(t, client, "/first", []byte("same content"))
	putTransferTestFile(t, client, "/second", []byte("same content"))
	if err := client.Symlink("/first", "/link"); err != nil {
		t.Fatal(err)
	}
	err := m.WriteRemoteFileChecked("test", "/link", []byte("snapshot"), func() error {
		if err := client.Remove("/link"); err != nil {
			t.Fatal(err)
		}
		if err := client.Symlink("/second", "/link"); err != nil {
			t.Fatal(err)
		}
		return nil
	})
	if err == nil {
		t.Fatal("accepted a changed symlink destination")
	}
	for _, name := range []string{"/first", "/second"} {
		if string(readTransferTestFile(t, client, name)) != "same content" {
			t.Fatalf("changed %s after the link was retargeted", name)
		}
	}
}
