package runbook

import (
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Source is a citation, never a command or an absolute path. A single search
// root has an empty ID for compatibility with existing search results.
type Source struct {
	RootID   string `json:"rootId,omitempty"`
	RelPath  string `json:"relPath"`
	Revision string `json:"revision"`
}

type Step struct {
	Name      string `json:"name"`
	StartLine int    `json:"startLine"`
	EndLine   int    `json:"endLine"`
	Command   string `json:"command"`
}

type Document struct {
	Excerpt Slice  `json:"excerpt"`
	Steps   []Step `json:"steps"`
}

var ErrChanged = errors.New("GX_RUNBOOK_CHANGED")

// ReadDocument resolves the citation afresh, including after approval. The
// code and numbered lines are derived from the same bounded read.
func ReadDocument(dirs []string, source Source, startLine int) (Document, error) {
	roots := NormalizeDirs(dirs)
	sort.Strings(roots)
	rel, err := filepath.Localize(source.RelPath)
	if err != nil || !allowedExtensions[strings.ToLower(filepath.Ext(rel))] || source.Revision == "" {
		return Document{}, ErrChanged
	}
	for i, root := range roots {
		id := ""
		if len(roots) > 1 {
			id = fmt.Sprintf("root-%d", i+1)
		}
		if id != source.RootID {
			continue
		}
		abs, err := filepath.Abs(root)
		if err != nil {
			break
		}
		dir, err := filepath.EvalSymlinks(abs)
		if err != nil {
			break
		}
		lines, revision, err := readLines(dir, rel)
		if err != nil || revision != source.Revision {
			break
		}
		doc := Document{Excerpt: numberedSlice(filepath.Join(dir, rel), lines, startLine, 0), Steps: []Step{}}
		if strings.EqualFold(filepath.Ext(rel), ".md") {
			doc.Steps = namedSteps(lines)
		}
		return doc, nil
	}
	return Document{}, ErrChanged
}

var (
	fenceStart = regexp.MustCompile("^ {0,3}(`{3,}|~{3,})(.*)$")
	stepHeader = regexp.MustCompile(`^(sh|bash|shell)[ \t]+name=(?:"([^"]+)"|([^"' \t]+))[ \t]*$`)
)

// Only opt-in, top-level, complete fences are candidates. Track other fences
// too, so a literal example inside a longer Markdown fence stays inert.
func namedSteps(lines []string) []Step {
	steps := []Step{}
	var fence, name string
	var first int
	for i, line := range lines {
		if i == 0 {
			line = strings.TrimPrefix(line, "\ufeff")
		}
		if fence == "" {
			match := fenceStart.FindStringSubmatch(line)
			// CommonMark permits backticks in the info string only on tilde fences.
			if match == nil || (match[1][0] == '`' && strings.ContainsRune(match[2], '`')) {
				continue
			}
			fence, name, first = match[1], "", i+1
			if header := stepHeader.FindStringSubmatch(strings.TrimSpace(match[2])); header != nil && strings.HasPrefix(line, fence) {
				name = strings.TrimSpace(header[2] + header[3])
			}
			continue
		}
		closing := strings.TrimRight(line, " \t")
		marker := strings.TrimLeft(closing, " ")
		if len(closing)-len(marker) > 3 || len(marker) < len(fence) || strings.Trim(marker, fence[:1]) != "" {
			continue
		}
		fence = ""
		if name == "" || len(name) > 160 || i-first > maxSliceLines || !visibleText(name) {
			continue
		}
		command := strings.Join(lines[first:i], "\n")
		if strings.TrimSpace(command) == "" || len(command) > 4000 || !visibleText(command) {
			continue
		}
		steps = append(steps, Step{Name: name, StartLine: first + 1, EndLine: i, Command: command})
	}
	return steps
}

// Reject terminal controls, invisible format characters and invalid UTF-8.
// These could otherwise make the preview differ from the actual input.
func visibleText(text string) bool {
	return utf8.ValidString(text) && !strings.ContainsFunc(text, func(r rune) bool {
		return r != '\n' && r != '\t' && (unicode.IsControl(r) || unicode.Is(unicode.Cf, r))
	})
}
