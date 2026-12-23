package runbook

import (
	"bufio"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

const (
	maxScanFiles   = 500
	maxFileBytes   = 512 * 1024
	maxScanDepth   = 6
	maxSliceLines  = 120
	contextRadius  = 3
	defaultMaxHits = 8
)

var allowedExtensions = map[string]bool{
	".md":   true,
	".txt":  true,
	".yaml": true,
	".yml":  true,
	".conf": true,
	".ini":  true,
	".sh":   true,
	".toml": true,
	".json": true,
}

var skippedDirNames = map[string]bool{
	".git":         true,
	"node_modules": true,
	".venv":        true,
	"venv":         true,
	"dist":         true,
	"build":        true,
	"target":       true,
}

// Match is a deterministic verbatim line-window match from a local runbook file.
type Match struct {
	Path      string `json:"path"`
	RelPath   string `json:"relPath"`
	FileName  string `json:"fileName"`
	StartLine int    `json:"startLine"`
	EndLine   int    `json:"endLine"`
	Score     int    `json:"score"`
	Excerpt   string `json:"excerpt"`
}

// Slice is a verbatim numbered line range read from an allowlisted runbook file.
type Slice struct {
	Path      string `json:"path"`
	FileName  string `json:"fileName"`
	StartLine int    `json:"startLine"`
	EndLine   int    `json:"endLine"`
	Total     int    `json:"totalLines"`
	Content   string `json:"content"`
}

// NormalizeDirs deduplicates and cleans configured runbook directories.
func NormalizeDirs(dirs []string) []string {
	if len(dirs) == 0 {
		return nil
	}
	seen := make(map[string]bool, len(dirs))
	out := make([]string, 0, len(dirs))
	for _, dir := range dirs {
		cleaned := filepath.Clean(strings.TrimSpace(dir))
		if cleaned == "" || cleaned == "." {
			continue
		}
		key := strings.ToLower(cleaned)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, cleaned)
	}
	return out
}

func tokenizeQuery(query string) []string {
	lower := strings.ToLower(strings.TrimSpace(query))
	if lower == "" {
		return nil
	}
	fields := strings.FieldsFunc(lower, func(r rune) bool {
		return r == ' ' || r == '\t' || r == '\n' || r == '\r' || r == ',' || r == '，' || r == ';' || r == '；'
	})
	seen := make(map[string]bool, len(fields))
	tokens := make([]string, 0, len(fields))
	for _, f := range fields {
		if f == "" || seen[f] {
			continue
		}
		seen[f] = true
		tokens = append(tokens, f)
	}
	return tokens
}

// Search performs deterministic read-only keyword/substring retrieval across
// user-configured directories and returns verbatim excerpts with line numbers.
func Search(dirs []string, query string, maxResults int) ([]Match, error) {
	roots := NormalizeDirs(dirs)
	if len(roots) == 0 {
		return []Match{}, nil
	}
	tokens := tokenizeQuery(query)
	if len(tokens) == 0 {
		return []Match{}, nil
	}
	if maxResults <= 0 || maxResults > 30 {
		maxResults = defaultMaxHits
	}
	fullNeedle := strings.ToLower(strings.TrimSpace(query))

	matches := make([]Match, 0, maxResults*2)
	scanned := 0

	for _, root := range roots {
		absRoot, err := filepath.Abs(root)
		if err != nil {
			continue
		}
		realRoot, err := filepath.EvalSymlinks(absRoot)
		if err != nil {
			continue
		}
		info, err := os.Stat(realRoot)
		if err != nil || !info.IsDir() {
			continue
		}
		rootDepth := strings.Count(filepath.ToSlash(realRoot), "/")

		_ = filepath.WalkDir(realRoot, func(path string, d fs.DirEntry, walkErr error) error {
			if walkErr != nil {
				return nil
			}
			if scanned >= maxScanFiles {
				return fs.SkipAll
			}
			if d.IsDir() {
				if path != realRoot {
					if skippedDirNames[strings.ToLower(d.Name())] {
						return filepath.SkipDir
					}
					if strings.Count(filepath.ToSlash(path), "/")-rootDepth > maxScanDepth {
						return filepath.SkipDir
					}
				}
				return nil
			}
			if d.Type()&os.ModeSymlink != 0 {
				return nil
			}
			ext := strings.ToLower(filepath.Ext(d.Name()))
			if !allowedExtensions[ext] {
				return nil
			}
			fi, err := d.Info()
			if err != nil || fi.Size() <= 0 || fi.Size() > maxFileBytes {
				return nil
			}
			scanned++
			rel, _ := filepath.Rel(realRoot, path)
			if hit, ok := searchFile(path, filepath.ToSlash(rel), d.Name(), fullNeedle, tokens); ok {
				matches = append(matches, hit)
			}
			return nil
		})
	}

	sort.Slice(matches, func(i, j int) bool {
		if matches[i].Score != matches[j].Score {
			return matches[i].Score > matches[j].Score
		}
		if matches[i].RelPath != matches[j].RelPath {
			return matches[i].RelPath < matches[j].RelPath
		}
		return matches[i].StartLine < matches[j].StartLine
	})
	if len(matches) > maxResults {
		matches = matches[:maxResults]
	}
	return matches, nil
}

func searchFile(path, relPath, fileName, fullNeedle string, tokens []string) (Match, bool) {
	f, err := os.Open(path)
	if err != nil {
		return Match{}, false
	}
	defer f.Close()

	lines := make([]string, 0, 128)
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 0, 64*1024), maxFileBytes)
	for scanner.Scan() {
		lines = append(lines, scanner.Text())
	}
	if len(lines) == 0 {
		return Match{}, false
	}

	fileNameLower := strings.ToLower(relPath)
	fileBonus := 0
	for _, tok := range tokens {
		if strings.Contains(fileNameLower, tok) {
			fileBonus += 3
		}
	}

	bestLine := -1
	bestScore := 0
	matchedTokensInFile := make(map[string]bool, len(tokens))

	for idx, line := range lines {
		lower := strings.ToLower(line)
		score := 0
		if fullNeedle != "" && strings.Contains(lower, fullNeedle) {
			score += 8
		}
		for _, tok := range tokens {
			if strings.Contains(lower, tok) {
				score += 3
				matchedTokensInFile[tok] = true
			}
		}
		if score > bestScore {
			bestScore = score
			bestLine = idx
		}
	}

	if bestLine < 0 && fileBonus == 0 {
		return Match{}, false
	}
	if bestLine < 0 {
		bestLine = 0
	}
	totalScore := bestScore + fileBonus + len(matchedTokensInFile)*2

	start := bestLine - contextRadius
	if start < 0 {
		start = 0
	}
	end := bestLine + contextRadius
	if end >= len(lines) {
		end = len(lines) - 1
	}

	var b strings.Builder
	for i := start; i <= end; i++ {
		if i > start {
			b.WriteByte('\n')
		}
		fmt.Fprintf(&b, "%d: %s", i+1, lines[i])
	}

	return Match{
		Path:      path,
		RelPath:   relPath,
		FileName:  fileName,
		StartLine: start + 1,
		EndLine:   end + 1,
		Score:     totalScore,
		Excerpt:   b.String(),
	}, true
}

// ReadSlice reads a bounded verbatim line range from a file inside one of the
// allowlisted runbook directories. Symlink escapes and traversal are rejected.
func ReadSlice(dirs []string, filePath string, startLine, endLine int) (Slice, error) {
	roots := NormalizeDirs(dirs)
	if len(roots) == 0 {
		return Slice{}, errors.New("no runbook directories configured")
	}
	absTarget, err := filepath.Abs(strings.TrimSpace(filePath))
	if err != nil {
		return Slice{}, err
	}
	realTarget, err := filepath.EvalSymlinks(absTarget)
	if err != nil {
		return Slice{}, err
	}
	allowed := false
	for _, root := range roots {
		absRoot, rerr := filepath.Abs(root)
		if rerr != nil {
			continue
		}
		realRoot, rerr := filepath.EvalSymlinks(absRoot)
		if rerr != nil {
			continue
		}
		rel, rerr := filepath.Rel(realRoot, realTarget)
		if rerr == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			allowed = true
			break
		}
	}
	if !allowed {
		return Slice{}, errors.New("path is outside configured runbook directories")
	}
	ext := strings.ToLower(filepath.Ext(realTarget))
	if !allowedExtensions[ext] {
		return Slice{}, errors.New("unsupported runbook file extension")
	}
	info, err := os.Stat(realTarget)
	if err != nil {
		return Slice{}, err
	}
	if info.IsDir() || info.Size() > maxFileBytes {
		return Slice{}, errors.New("runbook file unavailable or exceeds size limit")
	}
	f, err := os.Open(realTarget)
	if err != nil {
		return Slice{}, err
	}
	defer f.Close()

	lines := make([]string, 0, 128)
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 0, 64*1024), maxFileBytes)
	for scanner.Scan() {
		lines = append(lines, scanner.Text())
	}
	total := len(lines)
	if total == 0 {
		return Slice{Path: realTarget, FileName: filepath.Base(realTarget), StartLine: 1, EndLine: 0, Total: 0}, nil
	}
	if startLine < 1 {
		startLine = 1
	}
	if startLine > total {
		startLine = total
	}
	if endLine < startLine {
		endLine = startLine + 39
	}
	if endLine-startLine+1 > maxSliceLines {
		endLine = startLine + maxSliceLines - 1
	}
	if endLine > total {
		endLine = total
	}
	var b strings.Builder
	for i := startLine - 1; i < endLine; i++ {
		if i > startLine-1 {
			b.WriteByte('\n')
		}
		fmt.Fprintf(&b, "%d: %s", i+1, lines[i])
	}
	return Slice{
		Path:      realTarget,
		FileName:  filepath.Base(realTarget),
		StartLine: startLine,
		EndLine:   endLine,
		Total:     total,
		Content:   b.String(),
	}, nil
}

// FormatSearchMatches renders deterministic verbatim excerpts with file/line
// citations suitable for AI tool responses.
func FormatSearchMatches(matches []Match) string {
	if len(matches) == 0 {
		return "(no matching runbook excerpts found)"
	}
	var b strings.Builder
	for i, m := range matches {
		if i > 0 {
			b.WriteString("\n\n")
		}
		fmt.Fprintf(&b, "[%s:%d-%d]\n%s", m.RelPath, m.StartLine, m.EndLine, m.Excerpt)
	}
	return b.String()
}
