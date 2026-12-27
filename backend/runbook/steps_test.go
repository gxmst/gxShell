package runbook

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestNamedStepsKeepExactTextAndSource(t *testing.T) {
	dir := t.TempDir()
	doc := strings.Join([]string{
		"\ufeff```sh name=\"检查 磁盘\"",
		"  df -h  ", "echo done", "```",
		"````markdown", "```sh name=example", "echo skip", "```", "````",
		"~~~bash name=check", "uptime", "~~~",
		"```sh name=incomplete", "uptime",
	}, "\r\n")
	path := filepath.Join(dir, "ops.md")
	if err := os.WriteFile(path, []byte(doc), 0600); err != nil {
		t.Fatal(err)
	}
	roots := []string{dir, t.TempDir()}
	hit := SearchWithReport(roots, "磁盘", 1).Matches[0]
	source := Source{hit.RootID, hit.RelPath, hit.Revision}
	result, err := ReadDocument(roots, source, 2)
	want := []Step{{"检查 磁盘", 2, 3, "  df -h  \necho done"}, {"check", 11, 11, "uptime"}}
	if err != nil || !reflect.DeepEqual(result.Steps, want) || !strings.HasPrefix(result.Excerpt.Content, "2:   df -h  \n") {
		t.Fatalf("unexpected document: %+v %v", result, err)
	}
	for _, invalid := range []Source{{"", hit.RelPath, hit.Revision}, {hit.RootID, "../ops.md", hit.Revision}, {hit.RootID, hit.RelPath, ""}} {
		if _, err := ReadDocument(roots, invalid, 1); !errors.Is(err, ErrChanged) {
			t.Fatal("invalid citation accepted", invalid)
		}
	}
	if err := os.WriteFile(path, []byte(doc+"\r\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := ReadDocument(roots, source, 1); !errors.Is(err, ErrChanged) {
		t.Fatal("stale source accepted")
	}
}

func TestNamedStepsIgnoreInlineBackticksBeforeExample(t *testing.T) {
	steps := namedSteps([]string{
		"```inline```",
		"````", "```sh name=example", "echo skip", "```", "````",
		"````code````",
		"```sh name=real", "uptime", "```",
		"~~~sh name=\"check `time`\"", "date", "~~~",
	})
	want := []Step{{"real", 9, 9, "uptime"}, {"check `time`", 12, 12, "date"}}
	if !reflect.DeepEqual(steps, want) {
		t.Fatalf("got steps %+v, want %+v", steps, want)
	}
}

func TestNamedStepsDoNotFollowReassignedRoot(t *testing.T) {
	parent := t.TempDir()
	a, b, c := filepath.Join(parent, "a"), filepath.Join(parent, "b"), filepath.Join(parent, "c")
	for _, dir := range []string{a, b, c} {
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
		// Even byte-identical copies cannot take over an old citation.
		if err := os.WriteFile(filepath.Join(dir, "ops.md"), []byte("~~~sh name=Health\nuptime\n~~~"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	report := SearchWithReport([]string{b, a}, "Health", 10)
	if len(report.Matches) != 2 || report.Matches[0].Revision == report.Matches[1].Revision {
		t.Fatal("expected two distinct file identities", report)
	}
	hit := report.Matches[1]
	source := Source{hit.RootID, hit.RelPath, hit.Revision}
	// Windows runners may spell TEMP differently from the resolved directory.
	wantPath, err := filepath.EvalSymlinks(filepath.Join(b, "ops.md"))
	if err != nil {
		t.Fatal(err)
	}
	doc, err := ReadDocument([]string{a, b}, source, 1)
	if err != nil || doc.Excerpt.Path != wantPath || len(doc.Steps) != 1 {
		t.Fatalf("reordered roots: want %q with one step, got %+v, err %v", wantPath, doc, err)
	}
	if _, err := ReadDocument([]string{a, c}, source, 1); !errors.Is(err, ErrChanged) {
		t.Fatal("reassigned root accepted", err)
	}
}

func TestNamedStepsIgnoreOrdinaryAndUnpreviewableBlocks(t *testing.T) {
	for _, block := range []string{
		"sh\nuptime", "js name=test\nalert(1)", "sh name=\"\"\necho", "sh name=A extra\necho",
		"sh name=A\n ", "sh name=A\necho \x1b[2K", "sh name=A\na\rb", "sh name=A\na\u202eb",
		"sh name=A\n" + strings.Repeat("x", 4001), "sh name=A\n" + strings.Repeat("x\n", maxSliceLines+1),
	} {
		if got := namedSteps(strings.Split("```"+block+"\n```", "\n")); len(got) != 0 {
			t.Fatalf("unsafe or unnamed block: %q", block)
		}
	}
}
