package app

import (
	"fmt"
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
		{"/tmp/a.tar.gz", "tar -xzf '/tmp/a.tar.gz' -C '/tmp/out'"},
		{"/tmp/a.tgz", "tar -xzf '/tmp/a.tgz' -C '/tmp/out'"},
		{"/tmp/a.tar.bz2", "tar -xjf '/tmp/a.tar.bz2' -C '/tmp/out'"},
		{"/tmp/a.tar.xz", "tar -xJf '/tmp/a.tar.xz' -C '/tmp/out'"},
		{"/tmp/a.tar", "tar -xf '/tmp/a.tar' -C '/tmp/out'"},
		{"/tmp/a.zip", "unzip -o '/tmp/a.zip' -d '/tmp/out'"},
	}
	for _, tc := range cases {
		got, err := buildRemoteExtractCommand(tc.archive, "/tmp/out")
		if err != nil {
			t.Fatalf("%s: unexpected error: %v", tc.archive, err)
		}
		if got != tc.want {
			t.Fatalf("%s: got %q, want %q", tc.archive, got, tc.want)
		}
	}
	if _, err := buildRemoteExtractCommand("/tmp/a.rar", "/tmp/out"); err == nil {
		t.Fatal("expected unsupported archive format to fail")
	}
}
