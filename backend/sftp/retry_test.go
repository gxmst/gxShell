package sftpmanager

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"gxShell/backend/document"
	"gxShell/backend/types"

	"github.com/pkg/sftp"
)

type retryTestSessions struct {
	SSHClientProvider
	current types.SessionInfo
}

func (s *retryTestSessions) Get(id string) (types.SessionInfo, error) {
	if id != s.current.ID {
		return types.SessionInfo{}, errors.New("session not found")
	}
	return s.current, nil
}

func TestRetryUploadRequiresTargetAndFreshOverwrite(t *testing.T) {
	handlers := sftp.InMemHandler()
	var denyRead atomic.Bool
	handlers.FileGet = folderDownloadReadHook{base: handlers.FileGet, before: func() error {
		if denyRead.Load() {
			return sftp.ErrSSHFxPermissionDenied
		}
		return nil
	}}
	m, client := newTransferTestManager(t, handlers)
	sessions := &retryTestSessions{current: types.SessionInfo{
		ID: "old", RuntimeID: "profile:one", ProfileID: "one", EndpointID: "endpoint-a", Generation: 1,
		State: types.SessionConnected, Host: "a.example", Port: 2222, Username: "ops",
	}}
	m.sessions = sessions
	source := filepath.Join(t.TempDir(), "file.txt")
	if err := os.WriteFile(source, []byte("new upload"), 0600); err != nil {
		t.Fatal(err)
	}
	const target = "/file.txt"
	job := m.beginTransfer("old", target, "upload")
	m.setTransferPaths(job, source, target, true)
	m.setTransferRetryable(job, true)
	m.finishTransfer(job, errors.New("disconnected"), 0, 0)
	event := m.TransferSnapshot().Events[0]
	if event["endpointId"] != "endpoint-a" || event["host"] != "a.example" || event["username"] != "ops" || event["port"] != 2222 {
		t.Fatalf("missing original connection details: %v", event)
	}
	sessions.current.ID = "test"
	sessions.current.Host = "b.example"
	sessions.current.EndpointID = "endpoint-b"
	sessions.current.Generation++
	putTransferTestFile(t, client, target, []byte("file A"))
	if _, err := m.RetryTransfer(job.id, "test", false, ""); err == nil {
		t.Fatal("retried on a changed endpoint without explicit selection")
	}
	if m.TransferSnapshot().Revision != event["revision"] {
		t.Fatal("started a transfer to a changed endpoint")
	}
	denyRead.Store(true)
	if _, err := m.RetryTransfer(job.id, "test", true, ""); !os.IsPermission(err) {
		t.Fatalf("unreadable destination should block overwrite before staging: %v", err)
	}
	if m.TransferSnapshot().Revision != event["revision"] {
		t.Fatal("started an upload despite the destination read failure")
	}
	denyRead.Store(false)
	first, err := m.RetryTransfer(job.id, "test", true, "")
	if err != nil || first.OverwriteVersion == "" || first.Size != 6 || first.ModTime == "" {
		t.Fatalf("expected a fresh confirmation, got %+v, %v", first, err)
	}
	if string(readTransferTestFile(t, client, target)) != "file A" {
		t.Fatal("reused the historical overwrite decision")
	}
	// A same-size edit on the server between preview and commit must also
	// invalidate the decision, even at SFTP's one-second timestamp precision.
	putTransferTestFile(t, client, target, []byte("file B"))
	second, err := m.RetryTransfer(job.id, "test", true, first.OverwriteVersion)
	if err != nil || second.OverwriteVersion == "" || second.OverwriteVersion == first.OverwriteVersion {
		t.Fatalf("expected refreshed confirmation, got %+v, %v", second, err)
	}
	if string(readTransferTestFile(t, client, target)) != "file B" {
		t.Fatal("overwrote an edit made after confirmation")
	}
	result, err := m.RetryTransfer(job.id, "test", true, second.OverwriteVersion)
	if err != nil || result.OverwriteVersion != "" || string(readTransferTestFile(t, client, target)) != "new upload" {
		t.Fatalf("confirmed upload failed: %+v, %v", result, err)
	}
	if err := client.Remove(target); err != nil {
		t.Fatal(err)
	}
	m.emit = func(_ string, value any) {
		if value.(map[string]any)["status"] == "started" {
			putTransferTestFile(t, client, target, []byte("concurrent upload"))
		}
	}
	raced, err := m.RetryTransfer(job.id, "test", true, "")
	if err != nil || raced.OverwriteVersion == "" || string(readTransferTestFile(t, client, target)) != "concurrent upload" {
		t.Fatalf("missed new destination during staging: %+v, %v", raced, err)
	}
	m.emit = nil
	m.ClearTransferHistory("")
	if _, err := m.RetryTransfer(job.id, "test", true, second.OverwriteVersion); err == nil {
		t.Fatal("retried a cleared history record")
	}
}

func TestRetryUploadDiscardsClientLostDuringPreflight(t *testing.T) {
	handlers := sftp.InMemHandler()
	handlers.FileGet = folderDownloadReadHook{base: handlers.FileGet, before: func() error {
		return sftp.ErrSSHFxConnectionLost
	}}
	m, client := newTransferTestManager(t, handlers)
	m.sessions = &retryTestSessions{current: types.SessionInfo{ID: "test", EndpointID: "server", State: types.SessionConnected}}
	putTransferTestFile(t, client, "/target", []byte("old"))
	job := m.beginTransfer("test", "/target", "upload")
	m.setTransferPaths(job, "local", "/target", false)
	m.setTransferRetryable(job, true)
	m.finishTransfer(job, errors.New("interrupted"), 0, 0)
	if _, err := m.RetryTransfer(job.id, "test", false, ""); err == nil || m.cache["test"] != nil {
		t.Fatalf("retry did not discard disconnected client: %v", err)
	}
}

func TestRetryDownloadAfterReconnectPreservesLocalEdits(t *testing.T) {
	m, client := newTransferTestManager(t, sftp.InMemHandler())
	sessions := &retryTestSessions{current: types.SessionInfo{
		ID: "old", RuntimeID: "profile:one", ProfileID: "one", EndpointID: "same", Generation: 1, State: types.SessionConnected,
	}}
	m.sessions = sessions
	const source = "/file.txt"
	target := filepath.Join(t.TempDir(), "file.txt")
	putTransferTestFile(t, client, source, []byte("download"))
	job := m.beginTransfer("old", source, "download")
	m.setTransferPaths(job, source, target, true)
	m.setTransferRetryable(job, true)
	m.finishTransfer(job, errors.New("disconnected"), 0, 0)
	sessions.current.ID = "test"
	sessions.current.Generation++
	if err := os.WriteFile(target, []byte("new local edit"), 0600); err != nil {
		t.Fatal(err)
	}
	conflict, err := m.RetryTransfer(job.id, "test", false, "")
	if err != nil || conflict.OverwriteVersion == "" {
		t.Fatalf("missing local conflict: %+v, %v", conflict, err)
	}
	if got, err := os.ReadFile(target); err != nil || string(got) != "new local edit" {
		t.Fatalf("changed original file: %q, %v", got, err)
	}
	m.emit = func(_ string, value any) {
		if value.(map[string]any)["status"] == "started" {
			if err := os.WriteFile(target, []byte("a second edit"), 0600); err != nil {
				t.Fatal(err)
			}
		}
	}
	updated, err := m.RetryTransfer(job.id, "test", false, conflict.OverwriteVersion)
	if err != nil || updated.OverwriteVersion == "" || updated.OverwriteVersion == conflict.OverwriteVersion {
		t.Fatalf("missed local change during staging: %+v, %v", updated, err)
	}
	if got, err := os.ReadFile(target); err != nil || string(got) != "a second edit" {
		t.Fatalf("replaced a newer file: %q, %v", got, err)
	}
	// A concurrent local type change is a conflict, even if the remote
	// download already finished. Keep the healthy connection for the retry.
	m.emit = func(_ string, value any) {
		if value.(map[string]any)["status"] == "started" {
			if err := os.Rename(target, target+".saved"); err != nil {
				t.Fatal(err)
			}
			if err := os.Mkdir(target, 0700); err != nil {
				t.Fatal(err)
			}
		}
	}
	if _, err := m.RetryTransfer(job.id, "test", false, updated.OverwriteVersion); !errors.Is(err, errRetryDestinationChanged) {
		t.Fatalf("expected a conflict after the approved file became a directory: %v", err)
	}
	if _, err := client.Stat(source); err != nil {
		t.Fatalf("local conflict invalidated the SFTP connection: %v", err)
	}
	if err := os.Remove(target); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(target+".saved", target); err != nil {
		t.Fatal(err)
	}
	m.emit = nil
	result, err := m.RetryTransfer(job.id, "test", false, updated.OverwriteVersion)
	if err != nil || result.OverwriteVersion != "" {
		t.Fatalf("retrying on the same endpoint: %+v, %v", result, err)
	}
	if got, err := os.ReadFile(target); err != nil || string(got) != "download" {
		t.Fatalf("did not download the file: %q, %v", got, err)
	}
}

type changedDestination struct {
	*strings.Reader
	info os.FileInfo
}

func (f changedDestination) Stat() (os.FileInfo, error) { return f.info, nil }
func (f changedDestination) Close() error               { return nil }

func TestDestinationVerificationChecksHandleAndBoundsReads(t *testing.T) {
	before := fakeFileInfo{mode: 0600} // Empty when listed.
	file := changedDestination{Reader: strings.NewReader("more"), info: fakeFileInfo{mode: os.ModeDir}}
	if err := writeDestinationDigest(nil, file, before, io.Discard); !errors.Is(err, errRetryDestinationChanged) || file.Len() != 4 {
		t.Fatalf("expected to reject a replaced handle before reading, err=%v remaining=%d", err, file.Len())
	}
	file.info = before
	if err := writeDestinationDigest(nil, file, before, io.Discard); !errors.Is(err, errRetryDestinationChanged) || file.Len() != 3 {
		t.Fatalf("expected to stop at the first extra byte, err=%v remaining=%d", err, file.Len())
	}
}

func TestRetryVerificationStopsOnPauseAndCancel(t *testing.T) {
	m := &Manager{}
	job := m.beginTransfer("test", "/file", "upload")
	defer m.finishTransfer(job, nil, 0, 0)
	writer := retryDigestWriter{Writer: io.Discard, job: job}
	if !m.PauseTransfer(job.id) {
		t.Fatal("pause failed")
	}
	if _, err := writer.Write([]byte("part")); !errors.Is(err, errRetryPaused) {
		t.Fatalf("expected to restart verification after pause, got %v", err)
	}
	if !m.ResumeTransfer(job.id) {
		t.Fatal("resume failed")
	}
	if _, err := writer.Write([]byte("part")); err != nil {
		t.Fatal(err)
	}
	m.CancelTransfer(job.id)
	if _, err := writer.Write([]byte("part")); !errors.Is(err, context.Canceled) {
		t.Fatalf("verification continued after cancel: %v", err)
	}
}

func TestRetryLegacyHistoryRequiresExplicitChoice(t *testing.T) {
	target := types.SessionInfo{ID: "new", ProfileID: "one", RuntimeID: "runtime", EndpointID: "current", State: types.SessionConnected}
	for _, runtime := range []string{"", "runtime"} {
		event := map[string]any{"sessionId": "old", "profileId": "one", "runtimeId": runtime}
		if retryTargetAllowed(event, target, false) || !retryTargetAllowed(event, target, true) {
			t.Fatalf("legacy event should require explicit selection: %v", event)
		}
	}
	sibling := map[string]any{"sessionId": "old", "profileId": "one", "runtimeId": "other"}
	if retryTargetAllowed(sibling, target, true) {
		t.Fatal("substituted another terminal when the original was unavailable")
	}
}

func TestRetryUploadRejectsChangedSourceEvenAfterRetargeting(t *testing.T) {
	m, client := newTransferTestManager(t, sftp.InMemHandler())
	sessions := &retryTestSessions{current: types.SessionInfo{
		ID: "test", RuntimeID: "one", EndpointID: "a", State: types.SessionConnected,
	}}
	m.sessions = sessions
	source := filepath.Join(t.TempDir(), "source.txt")
	if err := os.WriteFile(source, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	const destination = "/missing/out.txt"
	if err := m.UploadFileWithPolicy("test", source, destination, true); err == nil {
		t.Fatal("expected the initial upload to fail because the parent directory is missing")
	}
	event := m.TransferSnapshot().Events[0]
	if event["sourceVersion"] == "" || event["retryable"] != true {
		t.Fatalf("missing source identity: %+v", event)
	}
	if err := client.Mkdir("/missing"); err != nil {
		t.Fatal(err)
	}
	sessions.current.ID = "reconnected"
	sessions.current.EndpointID = "b"
	m.cache["reconnected"] = m.cache["test"]
	putTransferTestFile(t, client, destination, []byte("newer"))
	jobID := event["jobId"].(string)
	prompt, err := m.RetryTransfer(jobID, "reconnected", true, "")
	if err != nil || prompt.OverwriteVersion == "" {
		t.Fatalf("expected conflict: %+v, %v", prompt, err)
	}
	// Same size, different time while the dialog is open.
	if err := os.WriteFile(source, []byte("modified"), 0600); err != nil {
		t.Fatal(err)
	}
	changed := time.Now().Add(time.Minute)
	if err := os.Chtimes(source, changed, changed); err != nil {
		t.Fatal(err)
	}
	if _, err := m.RetryTransfer(jobID, "reconnected", true, prompt.OverwriteVersion); !errors.Is(err, errRetrySourceChanged) {
		t.Fatalf("unexpected source check: %v", err)
	}
	if got := string(readTransferTestFile(t, client, destination)); got != "newer" {
		t.Fatalf("overwrote the destination with a changed source: %q", got)
	}
	if m.TransferSnapshot().Events[1]["retryable"] != false {
		t.Fatal("the changed source was offered as an unguarded retry")
	}
}

func TestRetryUploadRetainsVerifiedSourceRequirement(t *testing.T) {
	m, client := newTransferTestManager(t, sftp.InMemHandler())
	m.sessions = &retryTestSessions{current: types.SessionInfo{ID: "test", EndpointID: "server", State: types.SessionConnected}}
	source := filepath.Join(t.TempDir(), "source.txt")
	if err := os.WriteFile(source, []byte("unapproved"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := m.UploadFileWithPolicyVerified("test", source, "/missing/out", false, strings.Repeat("0", 64)); err == nil {
		t.Fatal("expected the initial upload to fail before verification")
	}
	if err := client.Mkdir("/missing"); err != nil {
		t.Fatal(err)
	}
	jobID := m.TransferSnapshot().Events[0]["jobId"].(string)
	if _, err := m.RetryTransfer(jobID, "test", false, ""); err == nil || !strings.Contains(err.Error(), "source changed after approval") {
		t.Fatalf("lost the original version requirement: %v", err)
	}
	if _, err := client.Stat("/missing/out"); !os.IsNotExist(err) {
		t.Fatalf("unexpected upload: %v", err)
	}
}

func TestRetryDownloadChecksRemoteSourceOnTheOriginalHost(t *testing.T) {
	m, client := newTransferTestManager(t, sftp.InMemHandler())
	sessions := &retryTestSessions{current: types.SessionInfo{
		ID: "test", RuntimeID: "one", EndpointID: "a", State: types.SessionConnected,
	}}
	m.sessions = sessions
	destination := filepath.Join(t.TempDir(), "missing", "out.txt")
	putTransferTestFile(t, client, "/file", []byte("original"))
	if err := m.DownloadFileWithPolicy("test", "/file", destination, true); err == nil {
		t.Fatal("expected the initial download to fail because the parent directory is missing")
	}
	jobID := m.TransferSnapshot().Events[0]["jobId"].(string)
	if err := os.Mkdir(filepath.Dir(destination), 0700); err != nil {
		t.Fatal(err)
	}
	putTransferTestFile(t, client, "/file", []byte("different source"))
	if _, err := m.RetryTransfer(jobID, "test", false, ""); !errors.Is(err, errRetrySourceChanged) {
		t.Fatalf("unexpected remote source check: %v", err)
	}
	sessions.current.ID = "other"
	sessions.current.EndpointID = "b"
	m.cache["other"] = m.cache["test"]
	if _, err := m.RetryTransfer(jobID, "other", false, ""); err == nil {
		t.Fatal("automatically downloaded a file from another host")
	}
	if _, err := os.Stat(destination); !os.IsNotExist(err) {
		t.Fatalf("unexpected local file: %v", err)
	}
	if _, err := m.RetryTransfer(jobID, "other", true, ""); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(destination); err != nil || string(got) != "different source" {
		t.Fatalf("explicit target change failed: %q, %v", got, err)
	}
}

func TestRetryPlannedDownloadRetainsReviewedDigest(t *testing.T) {
	m, client := newTransferTestManager(t, sftp.InMemHandler())
	m.sessions = &retryTestSessions{current: types.SessionInfo{ID: "test", EndpointID: "host", State: types.SessionConnected}}
	putTransferTestFile(t, client, "/app.txt", []byte("modified"))
	info, err := client.Stat("/app.txt")
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(t.TempDir(), "missing")
	plan := PlannedFileTransfer{
		Direction: "download", LocalDir: dir, RemoteDir: "/", Name: "app.txt",
		Source: PlannedFileVersion{Size: info.Size(), ModTime: info.ModTime(), SHA256: document.Version([]byte("original"))},
	}
	if err := m.TransferPlannedFile("test", plan); !os.IsNotExist(err) {
		t.Fatalf("expected a failed download before verification, got %v", err)
	}
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	jobID := m.TransferSnapshot().Events[0]["jobId"].(string)
	if _, err := m.RetryTransfer(jobID, "test", false, ""); !errors.Is(err, errRetrySourceChanged) {
		t.Fatalf("retry lost the reviewed content digest: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "app.txt")); !os.IsNotExist(err) {
		t.Fatalf("unexpected local file: %v", err)
	}
}

func TestRetryPromotionExcludesConcurrentTransfersFromOtherSources(t *testing.T) {
	m, client := newTransferTestManager(t, sftp.InMemHandler())
	m.sessions = &retryTestSessions{current: types.SessionInfo{ID: "test", EndpointID: "host", State: types.SessionConnected}}
	local := t.TempDir()
	first := filepath.Join(local, "first.txt")
	second := filepath.Join(local, "second.txt")
	if err := os.WriteFile(first, []byte("first"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(second, []byte("second"), 0600); err != nil {
		t.Fatal(err)
	}
	putTransferTestFile(t, client, "/out", []byte("original"))
	putTransferTestFile(t, client, "/staged", []byte("archive"))
	putTransferTestFile(t, client, "/other", []byte("other"))
	err := m.uploadFileWithPolicy("test", first, "/out", true, transferChecks{
		beforeReplace: func(*transferJob) error {
			if err := m.UploadFileWithPolicy("test", second, "/out", true); !errors.Is(err, errDestinationBusy) {
				t.Fatalf("overlapping upload: %v", err)
			}
			if err := m.WriteRemoteFile("test", "/out", []byte("edit")); !errors.Is(err, errDestinationBusy) {
				t.Fatalf("overlapping editor save: %v", err)
			}
			if err := m.CommitRemoteArchive("test", "/staged", "/out", true); !errors.Is(err, errDestinationBusy) {
				t.Errorf("overlapping archive: %v", err)
			}
			if _, err := m.CopyRemoteFile(context.Background(), "test", "/other", "test", "/out", nil); !errors.Is(err, errDestinationBusy) {
				t.Errorf("overlapping remote copy: %v", err)
			}
			if got := string(readTransferTestFile(t, client, "/out")); got != "original" {
				t.Fatalf("concurrent operation published %q", got)
			}
			entries, err := client.ReadDir("/")
			if err != nil {
				return err
			}
			for _, entry := range entries {
				if strings.Contains(entry.Name(), ".gxshell-copy-") {
					t.Fatalf("busy copy left %s", entry.Name())
				}
			}
			return nil
		},
	})
	if err != nil || string(readTransferTestFile(t, client, "/out")) != "first" {
		t.Fatalf("original upload lost: %v", err)
	}
	if err := m.CommitRemoteArchive("test", "/staged", "/out", true); err != nil {
		t.Fatalf("retrying archive: %v", err)
	}
	if _, err := m.CopyRemoteFile(context.Background(), "test", "/other", "test", "/out", nil); err != nil {
		t.Fatalf("retrying remote copy: %v", err)
	}
	if err := m.UploadFileWithPolicy("test", second, "/out", true); err != nil {
		t.Fatalf("destination still busy after upload: %v", err)
	}
	err = m.downloadFileWithPolicy("test", "/out", first, true, transferChecks{
		beforeReplace: func(*transferJob) error {
			if err := m.DownloadFileWithPolicy("test", "/other", first, true); !errors.Is(err, errDestinationBusy) {
				t.Fatalf("overlapping download: %v", err)
			}
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(first); err != nil || string(got) != "second" {
		t.Fatalf("original download lost: %q, %v", got, err)
	}
}
