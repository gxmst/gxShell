package app

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCompareSftpTextFilesDoesNotGrantEditorAccess(t *testing.T) {
	dir := t.TempDir()
	local := filepath.Join(dir, "app.conf")
	if err := os.WriteFile(local, []byte("left"), 0600); err != nil {
		t.Fatal(err)
	}
	files := map[string][]byte{"/srv/app.conf": []byte("rght")}
	a := remoteDocumentTestApp(files)
	a.allowedFiles = newAllowedFileSet()
	entries, err := a.ListLocalDir(dir)
	if err != nil || len(entries) != 1 {
		t.Fatalf("listing: %v, %v", entries, err)
	}
	if _, err := a.ReadLocalFile(local); err == nil {
		t.Fatal("listing granted editor access")
	}
	for _, content := range []string{"rght", "left"} {
		files["/srv/app.conf"] = []byte(content)
		versions, err := a.CompareSftpTextFiles("test", dir, "/srv", entries[0].Name, entries[0].Size)
		if err != nil || versions.Local != documentVersion([]byte("left")) || versions.Remote != documentVersion([]byte(content)) {
			t.Fatalf("comparison with %q: %+v, %v", content, versions, err)
		}
	}
	if _, err := a.ReadLocalFile(local); err == nil {
		t.Fatal("comparison granted editor access")
	}
}

func TestCompareSftpTextFilesRejectsInvalidOrChangedInputs(t *testing.T) {
	dir := t.TempDir()
	for _, tc := range []struct {
		name, local, remote string
		size                int64
	}{
		{"source.bin", "abc", "abc", 3},
		{"local.txt", "a\x00c", "abc", 3},
		{"remote.txt", "abc", "a\x00c", 3},
		{"smaller.txt", "ab", "abc", 3},
		{"larger.txt", "abcd", "abc", 3},
		{"changed.txt", "abc", "abcd", 3},
		{"oversized.txt", "abc", "abc", maxTextFileSize + 1},
	} {
		if err := os.WriteFile(filepath.Join(dir, tc.name), []byte(tc.local), 0600); err != nil {
			t.Fatal(err)
		}
		a := remoteDocumentTestApp(map[string][]byte{"/" + tc.name: []byte(tc.remote)})
		if got, err := a.CompareSftpTextFiles("test", dir, "/", tc.name, tc.size); err == nil || got != (SftpTextDigests{}) {
			t.Errorf("%s: unexpected result %+v, %v", tc.name, got, err)
		}
	}
	if err := os.Mkdir(filepath.Join(dir, "sub"), 0700); err != nil {
		t.Fatal(err)
	}
	a := remoteDocumentTestApp(map[string][]byte{"/sub/local.txt": []byte("abc")})
	if err := os.WriteFile(filepath.Join(dir, "sub", "local.txt"), []byte("abc"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := a.CompareSftpTextFiles("test", dir, "/", "sub/local.txt", 3); err == nil {
		t.Fatal("accepted a nested path")
	}
}
