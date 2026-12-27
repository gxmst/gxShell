package sftpmanager

import (
	"os"
	"path"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/pkg/sftp"
)

const (
	mergeTestArchive = "/srv/release.tar"
	mergeTestStage   = "/srv/.gxshell-extract-preview.tmp/files"
)

func putMergeFiles(t *testing.T, client *sftp.Client, root string, files map[string]string) {
	t.Helper()
	for name, content := range files {
		file := path.Join(root, name)
		if err := client.MkdirAll(path.Dir(file)); err != nil {
			t.Fatal(err)
		}
		putTransferTestFile(t, client, file, []byte(content))
	}
}

func checkMergeFiles(t *testing.T, client *sftp.Client, expected map[string]string) {
	t.Helper()
	for name, want := range expected {
		if got := string(readTransferTestFile(t, client, "/srv/"+name)); got != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
}

func TestArchiveMergeAppliesOnlyChosenReplacements(t *testing.T) {
	m, c := newTransferTestManager(t, sftp.InMemHandler())
	current := map[string]string{
		"release.tar": "archive", "config/keep": "old", "config/edit": "old",
		"config/copy": "old", "edit": "untouched", "config/other": "unrelated",
	}
	staged := map[string]string{
		"config/keep": "new", "config/edit": "updated", "config/copy": "copy",
		"edit": "unselected", "config/new": "new", "docs/readme": "readme",
	}
	putMergeFiles(t, c, "/srv", current)
	putMergeFiles(t, c, mergeTestStage, staged)
	preview, err := m.PreviewArchiveMerge("test", mergeTestArchive, mergeTestStage, "digest")
	if err != nil || preview.Version == "" || preview.Total != len(staged) || len(preview.Conflicts) != 4 {
		t.Fatalf("unexpected preview: %+v, %v", preview, err)
	}
	for _, conflict := range preview.Conflicts {
		if !conflict.CanReplace || current[conflict.Path] == "" || staged[conflict.Path] == "" {
			t.Fatalf("unexpected conflict: %+v", conflict)
		}
	}
	// The app extracts afresh after confirmation, into a different temporary directory.
	const stage = "/srv/.gxshell-extract-apply.tmp/files"
	putMergeFiles(t, c, stage, staged)
	result, err := m.ApplyArchiveMerge("test", mergeTestArchive, stage, "digest", preview.Version, []ArchiveMergeChoice{
		{Path: "config/keep", Action: "skip"},
		{Path: "config/edit", Action: "replace"},
		{Path: "config/copy", Action: "rename", Name: "copy.new"},
	})
	if err != nil || result.Written != 4 || result.Skipped != 2 || result.Failed != 0 || len(result.Errors) != 0 {
		t.Fatalf("unexpected merge result: %+v, %v", result, err)
	}
	current["config/edit"] = "updated"
	current["config/copy.new"] = "copy"
	current["config/new"] = "new"
	current["docs/readme"] = "readme"
	checkMergeFiles(t, c, current)
}

func TestArchiveMergeRechecksPreviewBeforeAnyWrites(t *testing.T) {
	for _, change := range []string{"same-size edit", "new conflict", "changed archive"} {
		t.Run(change, func(t *testing.T) {
			m, c := newTransferTestManager(t, sftp.InMemHandler())
			putMergeFiles(t, c, "/srv", map[string]string{"release.tar": "archive", "z": "old"})
			putMergeFiles(t, c, mergeTestStage, map[string]string{"a": "first", "b": "second", "z": "new"})
			preview, err := m.PreviewArchiveMerge("test", mergeTestArchive, mergeTestStage, "digest")
			if err != nil {
				t.Fatal(err)
			}
			digest, want := "digest", "old"
			switch change {
			case "same-size edit":
				want = "xyz"
				putTransferTestFile(t, c, "/srv/z", []byte(want))
			case "new conflict":
				putTransferTestFile(t, c, "/srv/b", []byte("concurrent"))
			case "changed archive":
				digest = "other"
			}
			result, err := m.ApplyArchiveMerge("test", mergeTestArchive, mergeTestStage, digest, preview.Version, []ArchiveMergeChoice{{Path: "z", Action: "replace"}})
			if err == nil || !strings.Contains(err.Error(), "GX_EXTRACT_CHANGED") || result.Written != 0 {
				t.Fatalf("expected a stale preview: %+v, %v", result, err)
			}
			if m.cache["test"] == nil {
				t.Fatal("a changed preview disconnected the SFTP client")
			}
			if _, err := c.Lstat("/srv/a"); !os.IsNotExist(err) {
				t.Fatalf("first file published before checking the entire preview: %v", err)
			}
			if got := string(readTransferTestFile(t, c, "/srv/z")); got != want {
				t.Fatalf("changed existing file to %q", got)
			}
			if change == "new conflict" && string(readTransferTestFile(t, c, "/srv/b")) != "concurrent" {
				t.Fatal("overwrote a file created after preview")
			}
		})
	}
}

func TestArchiveMergePreviewDropsLostClient(t *testing.T) {
	handlers := sftp.InMemHandler()
	handlers.FileList = folderDownloadListHook{base: handlers.FileList, failOn: mergeTestStage, listErr: sftp.ErrSSHFxNoConnection}
	m, _ := newTransferTestManager(t, handlers)
	if _, err := m.PreviewArchiveMerge("test", mergeTestArchive, mergeTestStage, "digest"); err == nil || m.cache["test"] != nil {
		t.Fatalf("preview did not discard disconnected client: %v", err)
	}
}

type disconnectDuringMerge struct {
	sftp.FileCmder
	links atomic.Int32
}

func (c *disconnectDuringMerge) Filecmd(r *sftp.Request) error {
	if r.Method == "Link" && c.links.Add(1) > 1 {
		return sftp.ErrSSHFxConnectionLost
	}
	return c.FileCmder.Filecmd(r)
}

func TestArchiveMergeStopsOnDisconnect(t *testing.T) {
	handlers := sftp.InMemHandler()
	commands := &disconnectDuringMerge{FileCmder: handlers.FileCmd}
	handlers.FileCmd = commands
	m, c := newTransferTestManager(t, handlers)
	putMergeFiles(t, c, mergeTestStage, map[string]string{"dir/a": "a", "dir/b": "b", "dir/c": "c", "last": "d"})
	preview, err := m.PreviewArchiveMerge("test", mergeTestArchive, mergeTestStage, "digest")
	if err != nil {
		t.Fatal(err)
	}
	result, err := m.ApplyArchiveMerge("test", mergeTestArchive, mergeTestStage, "digest", preview.Version, nil)
	if err == nil || m.cache["test"] != nil || commands.links.Load() != 2 {
		t.Fatalf("merge failed to stop on lost connection: %v after %d links", err, commands.links.Load())
	}
	if result.Written != 1 || result.Failed != 3 || len(result.Errors) != 1 || !strings.Contains(result.Errors[0], "dir/b") {
		t.Fatalf("incorrect partial result: %+v", result)
	}
}

func TestArchiveMergeDirectoryConflictsAndPartialFailure(t *testing.T) {
	m, c := newTransferTestManager(t, sftp.InMemHandler())
	putMergeFiles(t, c, "/srv", map[string]string{"config": "existing", "log": "keep", "busy": "old"})
	putMergeFiles(t, c, mergeTestStage, map[string]string{
		"config/file": "new", "log/file": "skip", "log/other": "skip", "busy": "incoming",
	})
	preview, err := m.PreviewArchiveMerge("test", mergeTestArchive, mergeTestStage, "digest")
	if err != nil || preview.Total != 4 || len(preview.Conflicts) != 3 {
		t.Fatalf("preview: %+v, %v", preview, err)
	}
	// Simulate a second window publishing an upload after the preview.
	unclaim, err := m.claimPromotion(&transferJob{sessionID: "test", direction: "upload"}, "/srv/busy")
	if err != nil {
		t.Fatal(err)
	}
	defer unclaim()
	result, err := m.ApplyArchiveMerge("test", mergeTestArchive, mergeTestStage, "digest", preview.Version, []ArchiveMergeChoice{
		{Path: "config", Action: "rename", Name: "saved"},
		{Path: "busy", Action: "replace"},
	})
	if err != nil || result.Written != 1 || result.Skipped != 2 || result.Failed != 1 || len(result.Errors) != 1 || !strings.Contains(result.Errors[0], "busy") {
		t.Fatalf("partial result: %+v, %v", result, err)
	}
	for name, want := range map[string]string{"config": "existing", "log": "keep", "busy": "old", "saved/file": "new"} {
		if got := string(readTransferTestFile(t, c, "/srv/"+name)); got != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
}

func TestArchiveMergeRejectsUnsafeChoices(t *testing.T) {
	for _, choice := range []ArchiveMergeChoice{
		{Path: "config", Action: "rename", Name: "occupied"},
		{Path: "config", Action: "rename", Name: "../outside"},
		{Path: "config", Action: "rename", Name: "dir/nested"},
		{Path: "dir", Action: "replace"},
		{Path: "link", Action: "replace"},
		{Path: "release.tar", Action: "replace"},
	} {
		t.Run(choice.Path+"-"+choice.Name, func(t *testing.T) {
			m, c := newTransferTestManager(t, sftp.InMemHandler())
			current := map[string]string{"release.tar": "archive", "config": "old", "occupied": "keep", "dir/file": "child"}
			putMergeFiles(t, c, "/srv", current)
			if err := c.Symlink("/srv/occupied", "/srv/link"); err != nil {
				t.Fatal(err)
			}
			putMergeFiles(t, c, mergeTestStage, map[string]string{choice.Path: "new"})
			preview, err := m.PreviewArchiveMerge("test", "/srv/./release.tar", mergeTestStage, "digest")
			if err != nil || len(preview.Conflicts) != 1 || preview.Conflicts[0].CanReplace != (choice.Path == "config") {
				t.Fatalf("incorrect replacement policy: %+v, %v", preview, err)
			}
			result, err := m.ApplyArchiveMerge("test", mergeTestArchive, mergeTestStage, "digest", preview.Version, []ArchiveMergeChoice{choice})
			if result.Written != 0 || err == nil && (result.Failed != 1 || len(result.Errors) == 0) {
				t.Fatalf("unsafe choice accepted: %+v, %v", result, err)
			}
			checkMergeFiles(t, c, current)
			if info, err := c.Lstat("/srv/link"); err != nil || info.Mode()&os.ModeSymlink == 0 {
				t.Fatalf("link replaced: %v, %v", info, err)
			}
			for _, name := range []string{"/outside", "/srv/dir/nested"} {
				if _, err := c.Lstat(name); !os.IsNotExist(err) {
					t.Errorf("wrote outside chosen directory: %s, %v", name, err)
				}
			}
		})
	}
}
