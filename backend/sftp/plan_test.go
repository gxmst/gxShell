package sftpmanager

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/pkg/sftp"
	"gxShell/backend/document"
	"gxShell/backend/types"
)

func TestPlannedTransferRejectsChangesAndPreservesOriginal(t *testing.T) {
	trace := &privateWriteTrace{active: true, chmods: map[string]int{}}
	handlers := sftp.InMemHandler()
	handlers.FileCmd = privateFileCommands{handlers.FileCmd, trace}
	m, client := newTransferTestManager(t, handlers)
	dir := t.TempDir()
	local := filepath.Join(dir, "app.txt")
	write := func(content string) {
		t.Helper()
		if err := os.WriteFile(local, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("new")
	info, err := os.Stat(local)
	if err != nil {
		t.Fatal(err)
	}
	plan := PlannedFileTransfer{Direction: "upload", LocalDir: dir, RemoteDir: "/", Name: "app.txt",
		Source: PlannedFileVersion{Size: info.Size(), ModTime: info.ModTime()}}
	for _, name := range []string{"", ".", "..", "../app.txt", "a/b", "a\\b"} {
		bad := plan
		bad.Name = name
		if err := m.TransferPlannedFile("test", bad); err == nil {
			t.Fatalf("accepted a non-leaf name %q", name)
		}
	}
	const remote = "/app.txt"
	putTransferTestFile(t, client, remote, []byte("old"))
	if err := m.TransferPlannedFile("test", plan); !errors.Is(err, errRetryDestinationChanged) {
		t.Fatalf("file appeared after preview: %v", err)
	}
	previous, err := client.Stat(remote)
	if err != nil {
		t.Fatal(err)
	}
	plan.Destination = &PlannedFileVersion{Size: previous.Size(), ModTime: previous.ModTime(), SHA256: document.Version([]byte("old"))}
	write("changed source")
	if err := m.TransferPlannedFile("test", plan); !errors.Is(err, errRetrySourceChanged) {
		t.Fatalf("expected a changed source: %v", err)
	}
	write("new")
	info, err = os.Stat(local)
	if err != nil {
		t.Fatal(err)
	}
	plan.Source.ModTime = info.ModTime()
	plan.Source.SHA256 = document.Version([]byte("new"))
	m.emit = func(_ string, value any) {
		if value.(map[string]any)["status"] == "started" {
			putTransferTestFile(t, client, remote, []byte("alt"))
		}
	}
	if err := m.TransferPlannedFile("test", plan); !errors.Is(err, errRetryDestinationChanged) || !strings.Contains(err.Error(), "GX_PLAN_CHANGED") {
		t.Fatalf("missed an edit while staging: %v", err)
	}
	if got := string(readTransferTestFile(t, client, remote)); got != "alt" {
		t.Fatalf("replaced an edit with %q", got)
	}
	trace.mu.Lock()
	for name, count := range trace.chmods {
		if isPartPath(name) && count > 1 {
			t.Errorf("restored destination permissions before approval: %s", name)
		}
	}
	trace.mu.Unlock()
	m.emit = nil
	previous, err = client.Stat(remote)
	if err != nil {
		t.Fatal(err)
	}
	plan.Destination.ModTime = previous.ModTime()
	plan.Source.SHA256 = strings.ToUpper(plan.Source.SHA256)
	plan.Destination.SHA256 = strings.ToUpper(document.Version([]byte("alt")))
	if err := m.TransferPlannedFile("test", plan); err != nil {
		t.Fatal(err)
	}
	if got := string(readTransferTestFile(t, client, remote)); got != "new" {
		t.Fatalf("approved upload produced %q", got)
	}
}

func TestPlannedTransferRejectsWindowsAliases(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows filename aliases")
	}
	for _, name := range []string{"file.txt.", "file.txt "} {
		t.Run(name, func(t *testing.T) {
			m, client := newTransferTestManager(t, sftp.InMemHandler())
			dir := t.TempDir()
			local := filepath.Join(dir, "file.txt")
			if err := os.WriteFile(local, []byte("original"), 0600); err != nil {
				t.Fatal(err)
			}
			dest, err := os.Stat(local)
			if err != nil {
				t.Fatal(err)
			}
			putTransferTestFile(t, client, "/"+name, []byte("incoming"))
			src, err := client.Stat("/" + name)
			if err != nil {
				t.Fatal(err)
			}
			plan := PlannedFileTransfer{
				Direction: "download", LocalDir: dir, RemoteDir: "/", Name: name,
				Source:      PlannedFileVersion{Size: src.Size(), ModTime: src.ModTime()},
				Destination: &PlannedFileVersion{Size: dest.Size(), ModTime: dest.ModTime()},
			}
			if err := m.TransferPlannedFile("test", plan); err == nil {
				t.Errorf("accepted Windows name alias %q", name)
			}
			if data, err := os.ReadFile(local); err != nil || string(data) != "original" {
				t.Fatalf("changed a different local name: %q, %v", data, err)
			}
		})
	}
}

// Model another editor publishing its own file while the server is still
// processing the upload's final metadata request.
type editDuringUploadMetadata struct{ sftp.PosixRenameFileCmder }

func (c editDuringUploadMetadata) Filecmd(r *sftp.Request) error {
	if err := c.PosixRenameFileCmder.Filecmd(r); err != nil {
		return err
	}
	if r.Method == "Setstat" && r.AttrFlags().Acmodtime && isPartPath(r.Filepath) {
		save := sftp.NewRequest("PosixRename", "/edit.tmp")
		save.Target = "/app.txt"
		return c.PosixRename(save)
	}
	return nil
}

func TestUploadRechecksDestinationAfterMetadata(t *testing.T) {
	handlers := sftp.InMemHandler()
	handlers.FileCmd = editDuringUploadMetadata{handlers.FileCmd.(sftp.PosixRenameFileCmder)}
	m, client := newTransferTestManager(t, handlers)
	m.sessions = &retryTestSessions{current: types.SessionInfo{ID: "test", EndpointID: "host", State: types.SessionConnected}}
	dir := t.TempDir()
	local := filepath.Join(dir, "app.txt")
	if err := os.WriteFile(local, []byte("upload"), 0600); err != nil {
		t.Fatal(err)
	}
	source, err := os.Stat(local)
	if err != nil {
		t.Fatal(err)
	}
	putTransferTestFile(t, client, "/app.txt", []byte("one"))
	putTransferTestFile(t, client, "/edit.tmp", []byte("two"))
	target, err := client.Stat("/app.txt")
	if err != nil {
		t.Fatal(err)
	}
	plan := PlannedFileTransfer{
		Direction: "upload", LocalDir: dir, RemoteDir: "/", Name: "app.txt",
		Source:      PlannedFileVersion{Size: source.Size(), ModTime: source.ModTime()},
		Destination: &PlannedFileVersion{Size: target.Size(), ModTime: target.ModTime(), SHA256: document.Version([]byte("one"))},
	}
	if err := m.TransferPlannedFile("test", plan); !errors.Is(err, errRetryDestinationChanged) || !strings.Contains(err.Error(), "GX_PLAN_CHANGED") {
		t.Fatalf("expected the updated destination to require review, got %v", err)
	}
	assertPreserved := func(want string) {
		t.Helper()
		if got := string(readTransferTestFile(t, client, "/app.txt")); got != want {
			t.Fatalf("concurrent save lost: got %q, want %q", got, want)
		}
		if entries, err := client.ReadDir("/"); err != nil || len(entries) != 1 {
			t.Fatalf("temporary upload retained with destination permissions: %v, %v", entries, err)
		}
	}
	assertPreserved("two")
	jobID := m.TransferSnapshot().Events[0]["jobId"].(string)
	prompt, err := m.RetryTransfer(jobID, "test", false, "")
	if err != nil || prompt.OverwriteVersion == "" {
		t.Fatalf("missing retry approval: %+v, %v", prompt, err)
	}
	putTransferTestFile(t, client, "/edit.tmp", []byte("new"))
	latest, err := m.RetryTransfer(jobID, "test", false, prompt.OverwriteVersion)
	if err != nil || latest.OverwriteVersion == "" || latest.OverwriteVersion == prompt.OverwriteVersion {
		t.Fatalf("expected fresh approval after concurrent save: %+v, %v", latest, err)
	}
	assertPreserved("new")
}

func TestPlannedDownloadChecksSourceAndLocalVersion(t *testing.T) {
	m, client := newTransferTestManager(t, sftp.InMemHandler())
	dir := t.TempDir()
	putTransferTestFile(t, client, "/file", []byte("copy"))
	src, err := client.Stat("/file")
	if err != nil {
		t.Fatal(err)
	}
	plan := PlannedFileTransfer{Direction: "download", LocalDir: dir, RemoteDir: "/", Name: "file",
		Source: PlannedFileVersion{Size: src.Size(), ModTime: src.ModTime(), SHA256: document.Version([]byte("edit"))}}
	if err := m.TransferPlannedFile("test", plan); !errors.Is(err, errRetrySourceChanged) {
		t.Fatalf("accepted the wrong source digest: %v", err)
	}
	plan.Source.SHA256 = document.Version([]byte("copy"))
	if err := m.TransferPlannedFile("test", plan); err != nil {
		t.Fatal(err)
	}
	local := filepath.Join(dir, "file")
	if data, err := os.ReadFile(local); err != nil || string(data) != "copy" {
		t.Fatalf("expected a download, got %q, %v", data, err)
	}
	dest, err := os.Stat(local)
	if err != nil {
		t.Fatal(err)
	}
	plan.Destination = &PlannedFileVersion{Size: dest.Size(), ModTime: dest.ModTime()}
	m.emit = func(_ string, value any) {
		if value.(map[string]any)["status"] == "started" {
			if err := os.WriteFile(local, []byte("local edit"), 0600); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := m.TransferPlannedFile("test", plan); !errors.Is(err, errRetryDestinationChanged) {
		t.Fatalf("missed local edit: %v", err)
	}
	if data, err := os.ReadFile(local); err != nil || string(data) != "local edit" {
		t.Fatalf("lost a local edit: %q, %v", data, err)
	}
}
