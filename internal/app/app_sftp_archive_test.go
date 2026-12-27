package app

import (
	"archive/zip"
	"crypto/sha256"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestRestoreRemoteBackupChecksTargetVersion(t *testing.T) {
	const target = "/srv/app/notes.md"
	const backup = "/srv/app/notes.md.bak.snapshot"

	t.Run("matching version restores backup", func(t *testing.T) {
		files := map[string][]byte{
			target: []byte("current document"),
			backup: []byte("backup document"),
		}
		app := remoteDocumentTestApp(files)
		result, err := app.RestoreRemoteBackup("session", target, backup, documentVersion(files[target]), documentVersion(files[backup]))
		if err != nil {
			t.Fatal(err)
		}
		if result.Conflict || result.Content != string(files[backup]) {
			t.Fatalf("restore result = %+v, want the backup content", result)
		}
		if string(files[target]) != string(files[backup]) {
			t.Fatalf("target = %q, want restored backup", files[target])
		}
	})

	t.Run("changed snapshot conflicts without writing", func(t *testing.T) {
		files := map[string][]byte{target: []byte("unchanged"), backup: []byte("preview")}
		app := remoteDocumentTestApp(files)
		preview, err := app.ReadRemoteBackup("session", target, backup)
		if err != nil {
			t.Fatal(err)
		}
		files[backup] = []byte("different")
		result, err := app.RestoreRemoteBackup("session", target, backup, documentVersion(files[target]), preview.Version)
		if err != nil || !result.Conflict || string(files[target]) != "unchanged" {
			t.Fatalf("overwrote unreviewed file: %+v %v", result, err)
		}
	})

	t.Run("changed target conflicts without writing", func(t *testing.T) {
		files := map[string][]byte{
			target: []byte("external edit"),
			backup: []byte("backup document"),
		}
		app := remoteDocumentTestApp(files)
		result, err := app.RestoreRemoteBackup("session", target, backup, documentVersion([]byte("old document")), documentVersion(files[backup]))
		if err != nil {
			t.Fatal(err)
		}
		if !result.Conflict || result.Version != documentVersion(files[target]) {
			t.Fatalf("restore result = %+v, want current target version conflict", result)
		}
		if string(files[target]) != "external edit" {
			t.Fatalf("conflict changed target to %q", files[target])
		}
	})

	t.Run("target change while reading backup conflicts without writing", func(t *testing.T) {
		files := map[string][]byte{
			target: []byte("current document"),
			backup: []byte("backup document"),
		}
		reads := 0
		app := remoteDocumentTestApp(files)
		app.remoteFileReadFn = func(_ string, remotePath string, _ int64) ([]byte, error) {
			reads++
			if remotePath == backup {
				files[target] = []byte("concurrent edit")
			}
			return append([]byte(nil), files[remotePath]...), nil
		}
		result, err := app.RestoreRemoteBackup("session", target, backup, documentVersion([]byte("current document")), documentVersion(files[backup]))
		if err != nil {
			t.Fatal(err)
		}
		if !result.Conflict || result.Version != documentVersion(files[target]) {
			t.Fatalf("restore result = %+v, want concurrent target version conflict", result)
		}
		if reads != 3 || string(files[target]) != "concurrent edit" {
			t.Fatalf("reads = %d, target = %q", reads, files[target])
		}
	})
}

func remoteDocumentTestApp(files map[string][]byte) *App {
	app := &App{}
	app.remoteFileReadFn = func(_ string, remotePath string, _ int64) ([]byte, error) {
		data, ok := files[remotePath]
		if !ok {
			return nil, fmt.Errorf("missing test remote file %s", remotePath)
		}
		return append([]byte(nil), data...), nil
	}
	app.remoteFileWriteFn = func(_ string, remotePath string, content []byte, beforeReplace func() error) error {
		if err := beforeReplace(); err != nil {
			return err
		}
		files[remotePath] = append([]byte(nil), content...)
		return nil
	}
	return app
}

func TestValidateSiblingBackupPath(t *testing.T) {
	target, backup, err := validateSiblingBackupPath("/etc/nginx/nginx.conf", "/etc/nginx/nginx.conf.bak.20261219-080000")
	if err != nil {
		t.Fatalf("expected valid backup path, got %v", err)
	}
	if target != "/etc/nginx/nginx.conf" || backup != "/etc/nginx/nginx.conf.bak.20261219-080000" {
		t.Fatalf("unexpected paths: %s, %s", target, backup)
	}

	// Cross-directory or traversal attempts must be rejected.
	for _, bad := range []string{
		"/etc/nginx/../passwd.bak.20261219",
		"/tmp/nginx.conf.bak.20261219",
		"/etc/nginx/other.conf.bak.20261219",
		"/etc/nginx/nginx.conf",
	} {
		if _, _, err := validateSiblingBackupPath("/etc/nginx/nginx.conf", bad); err == nil {
			t.Fatalf("expected error for %q", bad)
		}
	}
}

func TestBuildRemoteCompressCommand(t *testing.T) {
	dest, cmd, err := buildRemoteCompressCommand("/var/log", []string{"app.log", "dir with space"}, "bundle")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if dest != "/var/log/bundle.tar.gz" {
		t.Fatalf("expected auto .tar.gz suffix, got %s", dest)
	}
	if !strings.Contains(cmd, "tar -czf - -C '/var/log' -- 'app.log' 'dir with space'") {
		t.Fatalf("unexpected command: %s", cmd)
	}
	homeDest, homeCmd, err := buildRemoteCompressCommand(".", []string{"notes.txt"}, "notes")
	if err != nil {
		t.Fatalf("unexpected error for home dir: %v", err)
	}
	if homeDest != "notes.tar.gz" || homeCmd != "tar -czf - -C '.' -- 'notes.txt'" {
		t.Fatalf("home dir compress mismatch: dest=%q cmd=%q", homeDest, homeCmd)
	}
	if _, _, err := buildRemoteCompressCommand("/var/log", []string{"bundle.tar.gz"}, "bundle"); err == nil {
		t.Fatal("allowed source as archive target")
	}
	if _, _, err := buildRemoteCompressCommand("/var/log", []string{"../etc/passwd"}, "x.tar.gz"); err == nil {
		t.Fatal("expected traversal entry name to be rejected")
	}
	if _, _, err := buildRemoteCompressCommand("/var/log", []string{"a.txt"}, "sub/x.tar.gz"); err == nil {
		t.Fatal("expected archive name with slash to be rejected")
	}
}

func TestBuildRemoteExtractCommand(t *testing.T) {
	cases := []struct {
		archive string
		want    string
	}{
		{"/tmp/a.tar.gz", "tar -kxzf"},
		{"/tmp/a.tgz", "tar -kxzf"},
		{"/tmp/a.tar.bz2", "tar -kxjf"},
		{"/tmp/a.tar.xz", "tar -kxJf"},
		{"/tmp/a.tar", "tar -kxf"},
		{`backup_13:00\data.tar`, `tar -kxf - -C "$stage" <"$archive"`},
		{"/tmp/a.zip", `unzip -q input.zip -d files </dev/null`},
	}
	for _, tc := range cases {
		got, err := buildRemoteExtractCommand(tc.archive, "/tmp/out")
		if err != nil {
			t.Fatalf("%s: unexpected error: %v", tc.archive, err)
		}
		for _, required := range []string{tc.want, "archive=" + singleQuote(tc.archive), "target='/tmp/out'", "mkdir --", "mv -nT --"} {
			if !strings.Contains(got, required) {
				t.Fatalf("%s: missing %q in %s", tc.archive, required, got)
			}
		}
	}
	if _, err := buildRemoteExtractCommand("/tmp/a.rar", "/tmp/out"); err == nil {
		t.Fatal("expected unsupported archive format to fail")
	}
	if _, err := buildRemoteExtractCommand("a.zip", "."); err == nil || !strings.Contains(err.Error(), "GX_EXTRACT_EXISTS") {
		t.Fatalf("expected a clear conflict for the old current-directory request, got %v", err)
	}
}

func TestArchiveCleanupRetriesReadOnlyDirectories(t *testing.T) {
	if _, err := exec.LookPath("sh"); err != nil {
		t.Skip("requires a POSIX shell")
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "input.tar"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	// Force the first removal to fail even on Windows and when running as root.
	// The second attempt must be able to remove the extracted directories.
	script := prepareArchiveWorkspace("input.tar", "private work") + `
mkdir "$stage/nested" || exit 1
echo content > "$stage/nested/file" || exit 1
chmod 0500 "$stage/nested" || exit 1
rm() {
    if [ ! -f attempted ]; then touch attempted; return 1; fi
    command rm "$@"
}
exit 17`
	cmd := exec.Command("sh", "-c", script)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != 17 {
		t.Fatalf("cleanup changed the extraction error: %v %s", err, out)
	}
	if _, err := os.Stat(filepath.Join(dir, "private work")); !os.IsNotExist(err) {
		t.Fatalf("temporary directory survived cleanup: %v %s", err, out)
	}
}

func TestExtractPublishesOnlyCompleteNewDirectories(t *testing.T) {
	for _, tool := range []string{"sh", "tar", "unzip", "ln", "mv"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skipf("%s unavailable", tool)
		}
	}
	if err := exec.Command("sh", "-c", "mv -nT --version").Run(); err != nil {
		t.Skip("test requires mv -nT")
	}
	for _, archive := range []string{"file's archive.tar", "file's archive[1].zip"} {
		t.Run(archive, func(t *testing.T) {
			dir := t.TempDir()
			write := func(name, value string) {
				t.Helper()
				if err := os.WriteFile(filepath.Join(dir, name), []byte(value), 0600); err != nil {
					t.Fatal(err)
				}
			}
			check := func(name, value string) {
				t.Helper()
				data, err := os.ReadFile(filepath.Join(dir, name))
				if err != nil || string(data) != value {
					t.Fatalf("%s: %q, %v", name, data, err)
				}
			}
			run := func(target, prelude string, wantExit int) {
				t.Helper()
				script, err := buildRemoteExtractCommand(archive, target)
				if err != nil {
					t.Fatal(err)
				}
				cmd := exec.Command("sh", "-c", prelude+"\n"+script)
				cmd.Dir = dir
				out, err := cmd.CombinedOutput()
				if cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != wantExit {
					t.Fatalf("extract %s into %s: %v %s", archive, target, err, out)
				}
				if left, err := filepath.Glob(filepath.Join(dir, ".gxshell-*")); err != nil || len(left) != 0 {
					t.Fatalf("unexpected partial extraction %v, %v", left, err)
				}
			}
			writeZip := func(name string, entries int) {
				t.Helper()
				file, err := os.Create(filepath.Join(dir, name))
				if err != nil {
					t.Fatal(err)
				}
				z := zip.NewWriter(file)
				if err := z.SetComment("a comment on the archive"); err != nil {
					t.Fatal(err)
				}
				for range entries {
					entry, err := z.Create("config.txt")
					if err != nil {
						t.Fatal(err)
					}
					if _, err := entry.Write([]byte("archive")); err != nil {
						t.Fatal(err)
					}
				}
				if err := z.Close(); err != nil {
					t.Fatal(err)
				}
				if err := file.Close(); err != nil {
					t.Fatal(err)
				}
			}
			if strings.HasSuffix(archive, ".tar") {
				write("config.txt", "archive")
				create := exec.Command("tar", "-cf", archive, "config.txt")
				create.Dir = dir
				if out, err := create.CombinedOutput(); err != nil {
					t.Fatalf("create tar: %v %s", err, out)
				}
			} else {
				// Info-ZIP tries appending another extension when the selected
				// archive disappeared between listing and extraction.
				writeZip(archive+".zip", 1)
				run("missing", "", 1)
				// [1] in the selected name must not match this second archive.
				writeZip("file's archive1.zip", 2)
				writeZip(archive, 1)
			}
			write("config.txt", "current")
			// The merge preview extracts the same literal file into an
			// unpublished tree. Its version must identify those exact bytes.
			input, err := os.ReadFile(filepath.Join(dir, archive))
			if err != nil {
				t.Fatal(err)
			}
			merge, err := buildRemoteMergeCommand(archive, "private work")
			if err != nil {
				t.Fatal(err)
			}
			// Some extractors and user options print diagnostics on stdout.
			const verbose = `tar() { echo extracting; command tar "$@"; }
unzip() { echo extracting; command unzip "$@"; }
`
			stage := exec.Command("sh", "-c", verbose+merge)
			stage.Dir = dir
			out, err := stage.Output()
			if err != nil || strings.TrimSpace(string(out)) != fmt.Sprintf("%x", sha256.Sum256(input)) {
				t.Fatalf("merge staging: %v %s", err, out)
			}
			check("private work/files/config.txt", "archive")
			check("config.txt", "current")
			run("new folder", "", 0)
			check("new folder/config.txt", "archive")
			check("config.txt", "current")
			write("new folder/config.txt", "edited")
			run("new folder", "", extractConflictExit)
			check("new folder/config.txt", "edited")
			run("config.txt", "", extractConflictExit)
			check("config.txt", "current")
			// Place a new directory after extraction, just before publication.
			run("raced", "mv() { mkdir raced && printf other >raced/config.txt && command mv \"$@\"; }", extractConflictExit)
			check("raced/config.txt", "other")
			// A failed mkdir, an interrupted extractor and a server with an
			// incompatible mv must all leave the requested path absent.
			run("denied", "mkdir() { return 1; }", 1)
			run("partial", "tar() { printf partial >\"$stage/config.txt\"; return 1; }\nunzip() { printf partial >files/config.txt; return 1; }", 1)
			run("unsupported", "mv() { return 2; }", 1)
			if strings.HasSuffix(archive, ".zip") {
				// A skipped duplicate is a partial extraction even when unzip -n exits 0.
				writeZip(archive, 2)
				run("duplicate", "", 1)
			}
			write(archive, "broken archive")
			run("broken", "", 1)
			for _, name := range []string{"missing", "denied", "partial", "unsupported", "duplicate", "broken"} {
				if _, err := os.Stat(filepath.Join(dir, name)); !os.IsNotExist(err) {
					t.Fatalf("published partial extraction %s: %v", name, err)
				}
			}
		})
	}
}
