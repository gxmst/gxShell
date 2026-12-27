package runbook

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"iter"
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
	Revision  string `json:"revision"`
	RootID    string `json:"rootId,omitempty"`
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
	return SearchWithReport(dirs, query, maxResults).Matches, nil
}

// SearchReport distinguishes a limited scan from a complete negative result.
// Only root identifiers, never absolute paths, appear in the tool response.
type SearchReport struct {
	Matches      []Match  `json:"matches"`
	RootCount    int      `json:"rootCount"`
	ScannedFiles int      `json:"scannedFiles"`
	SkippedRoots []string `json:"skippedRoots"`
	ReadErrors   int      `json:"readErrors"`
	Truncated    bool     `json:"truncated"`
	OmittedHits  int      `json:"omittedHits"`
}

type candidate struct {
	root, rel string
}

func candidates(root, id string, report *SearchReport) iter.Seq[candidate] {
	return func(yield func(candidate) bool) {
		abs, err := filepath.Abs(root)
		if err != nil {
			report.SkippedRoots = append(report.SkippedRoots, id)
			return
		}
		realRoot, err := filepath.EvalSymlinks(abs)
		if err != nil {
			report.SkippedRoots = append(report.SkippedRoots, id)
			return
		}
		rootDepth := strings.Count(filepath.ToSlash(realRoot), "/")
		_ = filepath.WalkDir(realRoot, func(path string, d fs.DirEntry, walkErr error) error {
			if path == realRoot && (walkErr != nil || !d.IsDir()) {
				report.SkippedRoots = append(report.SkippedRoots, id)
				return fs.SkipAll
			}
			if walkErr != nil {
				report.ReadErrors++
				return nil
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
			if !d.Type().IsRegular() {
				return nil
			}
			ext := strings.ToLower(filepath.Ext(d.Name()))
			if !allowedExtensions[ext] {
				return nil
			}
			fi, err := d.Info()
			if err != nil {
				report.ReadErrors++
				return nil
			}
			if !fi.Mode().IsRegular() || fi.Size() <= 0 || fi.Size() > maxFileBytes {
				return nil
			}
			rel, err := filepath.Rel(realRoot, path)
			if err != nil {
				report.ReadErrors++
				return nil
			}
			if !yield(candidate{realRoot, filepath.ToSlash(rel)}) {
				return fs.SkipAll
			}
			return nil
		})
	}
}

// SearchWithReport takes one eligible file per root per round. Pulling lazily
// lets a small root donate all its unused budget without walking any tree twice.
func SearchWithReport(dirs []string, query string, maxResults int) SearchReport {
	roots := NormalizeDirs(dirs)
	tokens := tokenizeQuery(query)
	report := SearchReport{Matches: []Match{}, RootCount: len(roots), SkippedRoots: []string{}}
	if len(roots) == 0 || len(tokens) == 0 {
		return report
	}
	sort.Strings(roots)
	if maxResults <= 0 || maxResults > 30 {
		maxResults = defaultMaxHits
	}
	fullNeedle := strings.ToLower(strings.TrimSpace(query))
	type cursor struct {
		id   string
		next func() (candidate, bool)
		file candidate
	}
	active := make([]cursor, 0, min(len(roots), maxScanFiles))
	for i, root := range roots {
		id := fmt.Sprintf("root-%d", i+1)
		if len(active) >= maxScanFiles {
			report.Truncated = true
			report.SkippedRoots = append(report.SkippedRoots, id)
			continue
		}
		next, stop := iter.Pull(candidates(root, id, &report))
		file, ok := next()
		if !ok {
			stop()
			continue
		}
		defer stop()
		active = append(active, cursor{id, next, file})
	}
	matches := make([]Match, 0, maxResults*2)
scan:
	for len(active) > 0 {
		remaining := active[:0]
		for _, c := range active {
			if report.ScannedFiles >= maxScanFiles {
				report.Truncated = true
				break scan
			}
			report.ScannedFiles++
			hit, found, err := searchFile(c.file.root, c.file.rel, fullNeedle, tokens)
			if err != nil {
				report.ReadErrors++
			} else if found {
				if len(roots) > 1 {
					hit.RootID = c.id
				}
				matches = append(matches, hit)
			}
			if file, ok := c.next(); ok {
				c.file = file
				remaining = append(remaining, c)
			}
		}
		active = remaining
	}

	sort.Slice(matches, func(i, j int) bool {
		if matches[i].Score != matches[j].Score {
			return matches[i].Score > matches[j].Score
		}
		if matches[i].RelPath != matches[j].RelPath {
			return matches[i].RelPath < matches[j].RelPath
		}
		if matches[i].RootID != matches[j].RootID {
			return matches[i].RootID < matches[j].RootID
		}
		return matches[i].StartLine < matches[j].StartLine
	})
	if len(matches) > maxResults {
		report.OmittedHits = len(matches) - maxResults
		matches = matches[:maxResults]
	}
	report.Matches = matches
	return report
}

// Bound the read itself as well as the directory scan. A manual may have
// changed since discovery. Include its location in the revision so reassigning
// a root number never redirects an old citation to a different manual.
func readLines(dir, rel string) ([]string, string, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, "", err
	}
	defer root.Close()
	info, err := root.Lstat(rel)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxFileBytes {
		return nil, "", errors.New("runbook file unavailable or exceeds size limit")
	}
	f, err := root.Open(rel)
	if err != nil {
		return nil, "", err
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, maxFileBytes+1))
	if err != nil || len(raw) > maxFileBytes {
		return nil, "", errors.New("runbook read failed or exceeds size limit")
	}
	revision := fmt.Sprintf("%x", sha256.Sum256(append([]byte(filepath.Join(dir, rel)+"\x00"), raw...)))
	if len(raw) == 0 {
		return nil, revision, nil
	}
	content := strings.ReplaceAll(string(raw), "\r\n", "\n")
	return strings.Split(strings.TrimSuffix(content, "\n"), "\n"), revision, nil
}

func searchFile(dir, relPath, fullNeedle string, tokens []string) (Match, bool, error) {
	lines, revision, err := readLines(dir, filepath.FromSlash(relPath))
	if err != nil {
		return Match{}, false, err
	}
	if len(lines) == 0 {
		return Match{}, false, nil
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
		return Match{}, false, nil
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
		Revision:  revision,
		Path:      filepath.Join(dir, relPath),
		RelPath:   relPath,
		FileName:  filepath.Base(relPath),
		StartLine: start + 1,
		EndLine:   end + 1,
		Score:     totalScore,
		Excerpt:   b.String(),
	}, true, nil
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
	lines, _, err := readLines(filepath.Dir(realTarget), filepath.Base(realTarget))
	if err != nil {
		return Slice{}, err
	}
	return numberedSlice(realTarget, lines, startLine, endLine), nil
}

func numberedSlice(realTarget string, lines []string, startLine, endLine int) Slice {
	total := len(lines)
	if total == 0 {
		return Slice{Path: realTarget, FileName: filepath.Base(realTarget), StartLine: 1, EndLine: 0, Total: 0}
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
	}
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
		if m.RootID != "" {
			fmt.Fprintf(&b, "%s ", m.RootID)
		}
		fmt.Fprintf(&b, "[%s:%d-%d]\n%s", m.RelPath, m.StartLine, m.EndLine, m.Excerpt)
	}
	return b.String()
}

func (r SearchReport) Format() string {
	var b strings.Builder
	fmt.Fprintf(&b, "Scanned %d runbook files.", r.ScannedFiles)
	if r.Truncated {
		fmt.Fprintf(&b, " Scan truncated at the %d-file limit.", maxScanFiles)
	}
	if len(r.SkippedRoots) > 0 {
		fmt.Fprintf(&b, " Skipped roots: %s.", strings.Join(r.SkippedRoots, ", "))
	}
	if r.ReadErrors > 0 {
		fmt.Fprintf(&b, " Read errors: %d.", r.ReadErrors)
	}
	if r.OmittedHits > 0 {
		fmt.Fprintf(&b, " Additional matches omitted: %d.", r.OmittedHits)
	}
	if len(r.Matches) == 0 && (r.Truncated || len(r.SkippedRoots) > 0 || r.ReadErrors > 0) {
		return b.String() + " No match in the files checked. Search incomplete."
	}
	return b.String() + "\n" + FormatSearchMatches(r.Matches)
}
