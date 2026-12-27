package sftpmanager

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/pkg/sftp"
)

type ArchiveMergePreview struct {
	Version   string                 `json:"version"`
	Total     int                    `json:"total"`
	Conflicts []ArchiveMergeConflict `json:"conflicts"`
}

type ArchiveMergeConflict struct {
	Path       string `json:"path"`
	CanReplace bool   `json:"canReplace"`
}

type ArchiveMergeChoice struct {
	Path   string `json:"path"`
	Action string `json:"action"`
	Name   string `json:"name,omitempty"`
}

type ArchiveMergeResult struct {
	Written int      `json:"written"`
	Skipped int      `json:"skipped"`
	Failed  int      `json:"failed"`
	Errors  []string `json:"errors"`
}

var errArchiveChanged = errors.New("GX_EXTRACT_CHANGED: archive or destination changed, preview again")

// Paths come from a fresh extraction, never from a caller's list of files.
// Count regular files and empty directories, including inside renamed folders.
type archiveEntry struct {
	relative       string
	target         string
	directory      bool
	join           bool
	conflict       bool
	replaceVersion string
	children       []*archiveEntry
	count          int
}

func (m *Manager) PreviewArchiveMerge(sessionID, archive, stage, archiveDigest string) (ArchiveMergePreview, error) {
	client, release, err := m.acquire(sessionID)
	if err != nil {
		return ArchiveMergePreview{}, err
	}
	defer release()
	preview, _, err := m.inspectArchiveMerge(client, sessionID, archive, stage, archiveDigest)
	if isSFTPConnectionLoss(err) {
		m.invalidateClient(sessionID, client)
	}
	return preview, err
}

func (m *Manager) inspectArchiveMerge(client *sftp.Client, sessionID, archive, stage, archiveDigest string) (ArchiveMergePreview, []*archiveEntry, error) {
	archive = path.Clean(archive)
	preview := ArchiveMergePreview{Conflicts: []ArchiveMergeConflict{}}
	root := &archiveEntry{join: true}
	sum := sha256.New()
	fmt.Fprintf(sum, "%q %q %q\n", sessionID, archive, archiveDigest)
	var visit func(*archiveEntry) error
	visit = func(parent *archiveEntry) error {
		files, err := client.ReadDir(path.Join(stage, parent.relative))
		if err != nil {
			return err
		}
		sort.Slice(files, func(i, j int) bool { return files[i].Name() < files[j].Name() })
		for _, file := range files {
			name := file.Name()
			if !utf8.ValidString(name) || name == "" || name == "." || name == ".." || strings.ContainsAny(name, "/\x00") {
				return fmt.Errorf("invalid archive entry %q", name)
			}
			if !file.IsDir() && !file.Mode().IsRegular() {
				return fmt.Errorf("only regular files and directories can be merged: %s", name)
			}
			relative := path.Join(parent.relative, name)
			entry := &archiveEntry{relative: relative, directory: file.IsDir()}
			// Do not descend through destination links or through a file
			// that conflicts with an incoming directory.
			if parent.join {
				target := path.Join(path.Dir(archive), relative)
				current, err := client.Lstat(target)
				if err != nil && !os.IsNotExist(err) {
					return err
				}
				entry.join = err == nil && entry.directory && current.IsDir()
				entry.conflict = err == nil && !entry.join
				if entry.conflict && !entry.directory && current.Mode().IsRegular() && target != archive {
					version, err := m.retryDestination(archiveDigest, sessionID, target, true, nil)
					if err != nil && !os.IsPermission(err) {
						return err
					}
					entry.replaceVersion = version.OverwriteVersion
				}
			}
			if entry.conflict {
				preview.Conflicts = append(preview.Conflicts, ArchiveMergeConflict{Path: relative, CanReplace: entry.replaceVersion != ""})
			}
			fmt.Fprintf(sum, "%q %t %t %t %s\n", relative, entry.directory, entry.join, entry.conflict, entry.replaceVersion)
			if entry.directory {
				if err := visit(entry); err != nil {
					return err
				}
			}
			entry.count = max(1, entry.count)
			parent.count += entry.count
			parent.children = append(parent.children, entry)
		}
		return nil
	}
	if err := visit(root); err != nil {
		return ArchiveMergePreview{}, nil, err
	}
	preview.Total = root.count
	preview.Version = hex.EncodeToString(sum.Sum(nil))
	return preview, root.children, nil
}

// Validate the entire plan before creating even the first directory. A missing
// decision skips the conflict, including its complete subtree.
func planArchiveMerge(client *sftp.Client, root string, entries []*archiveEntry, choices []ArchiveMergeChoice) error {
	decisions := make(map[string]ArchiveMergeChoice, len(choices))
	for _, choice := range choices {
		if _, duplicate := decisions[choice.Path]; duplicate {
			return fmt.Errorf("duplicate choice for %s", choice.Path)
		}
		decisions[choice.Path] = choice
	}
	var plan func(string, []*archiveEntry) error
	plan = func(parent string, siblings []*archiveEntry) error {
		claimed := make(map[string]bool)
		for _, entry := range siblings {
			target := path.Join(parent, path.Base(entry.relative))
			if entry.conflict {
				choice, selected := decisions[entry.relative]
				delete(decisions, entry.relative)
				if !selected || choice.Action == "skip" {
					continue
				}
				switch choice.Action {
				case "replace":
					if entry.replaceVersion == "" {
						return fmt.Errorf("cannot replace %s", target)
					}
				case "rename":
					name := strings.TrimSpace(choice.Name)
					if name == "" || name == "." || name == ".." || strings.ContainsAny(name, "/\\\x00") {
						return fmt.Errorf("invalid name %q", name)
					}
					target = path.Join(parent, name)
					if _, err := client.Lstat(target); err == nil {
						return fmt.Errorf("GX_EXTRACT_EXISTS: %s", target)
					} else if !os.IsNotExist(err) {
						return err
					}
					entry.replaceVersion = ""
				default:
					return fmt.Errorf("invalid choice for %s", target)
				}
			}
			if claimed[target] {
				return fmt.Errorf("duplicate extraction target %s", target)
			}
			claimed[target] = true
			entry.target = target
			if entry.directory {
				if err := plan(target, entry.children); err != nil {
					return err
				}
			}
		}
		return nil
	}
	if err := plan(root, entries); err != nil {
		return err
	}
	if len(decisions) > 0 {
		return errArchiveChanged
	}
	return nil
}

func (m *Manager) ApplyArchiveMerge(sessionID, archive, stage, archiveDigest, version string, choices []ArchiveMergeChoice) (result ArchiveMergeResult, err error) {
	result.Errors = []string{}
	client, release, err := m.acquire(sessionID)
	if err != nil {
		return result, err
	}
	defer release()
	defer func() {
		if isSFTPConnectionLoss(err) {
			m.invalidateClient(sessionID, client)
		}
	}()
	preview, entries, err := m.inspectArchiveMerge(client, sessionID, archive, stage, archiveDigest)
	if err != nil {
		return result, err
	}
	if preview.Version != version {
		return result, errArchiveChanged
	}
	if err := planArchiveMerge(client, path.Dir(archive), entries, choices); err != nil {
		return result, err
	}
	job := &transferJob{sessionID: sessionID, direction: "upload"}
	m.bindTransferSession(job)
	var publish func([]*archiveEntry) error
	publish = func(entries []*archiveEntry) error {
		for _, entry := range entries {
			if entry.target == "" || entry.join && len(entry.children) == 0 {
				result.Skipped += entry.count
				continue
			}
			if err := m.publishArchiveEntry(client, job, stage, archiveDigest, entry); err != nil {
				err = fmt.Errorf("%s: %w", entry.relative, err)
				result.Errors = append(result.Errors, err.Error())
				if isSFTPConnectionLoss(err) {
					// Count all unfinished entries once and stop the entire traversal.
					result.Failed = preview.Total - result.Written - result.Skipped
					return err
				}
				result.Failed += entry.count
				continue
			}
			if len(entry.children) == 0 {
				result.Written++
			} else if err := publish(entry.children); err != nil {
				return err
			}
		}
		return nil
	}
	err = publish(entries)
	return result, err
}

func (m *Manager) publishArchiveEntry(client *sftp.Client, job *transferJob, stage, archiveDigest string, entry *archiveEntry) error {
	target := entry.target
	if entry.join {
		info, err := client.Lstat(target)
		if err != nil && !os.IsNotExist(err) {
			return err
		}
		if err != nil || !info.IsDir() {
			return errArchiveChanged
		}
		return nil
	}
	if entry.directory {
		return client.Mkdir(target)
	}
	unclaim, err := m.claimPromotion(job, target)
	if err != nil {
		return err
	}
	defer unclaim()
	source := path.Join(stage, entry.relative)
	if entry.replaceVersion != "" {
		if err := applyRemoteOwnership(client, source, captureRemoteOwnership(client, target)); err != nil {
			return err
		}
		current, err := m.retryDestination(archiveDigest, job.sessionID, target, true, nil)
		if err != nil {
			return err
		}
		if current.OverwriteVersion != entry.replaceVersion {
			return errArchiveChanged
		}
	}
	return replaceRemoteTemp(client, source, target, entry.replaceVersion != "")
}
