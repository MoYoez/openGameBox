package repo

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/MoYoez/openGameBox/internal/api"
)

type FileDiff struct {
	Change
	Patch string `json:"patch"`
}

const authorEmail = "author-%d@opengamebox.local"
const absentRef = "0000000000000000000000000000000000000000"

var BranchMoved = api.Problem{Status: 409, Message: "这个分支刚被更新，请刷新后再保存。"}

// Both outputs come from the same diff of base...head, so the file order matches.
func (s *Store) Compare(ctx context.Context, id uint64, base, head string) ([]FileDiff, error) {
	from, err := s.CommitID(ctx, id, base)
	if err != nil {
		return nil, err
	}
	to, err := s.CommitID(ctx, id, head)
	if err != nil {
		return nil, err
	}
	span := from + "..." + to
	changes, err := s.numstat(ctx, id, span)
	if err != nil {
		return nil, err
	}
	out, err := s.git(ctx, id, "diff", "-U3", "--no-renames", "--no-color", span, "--")
	if err != nil {
		return nil, err
	}
	var patches []string
	for line := range strings.Lines(out) {
		if strings.HasPrefix(line, "diff --git ") {
			patches = append(patches, "")
		}
		patches[len(patches)-1] += line
	}
	if len(patches) != len(changes) {
		return nil, fmt.Errorf("git diff listed %d files, numstat listed %d", len(patches), len(changes))
	}
	files := make([]FileDiff, len(changes))
	for i, c := range changes {
		files[i].Change = c
		if at := strings.Index(patches[i], "\n@@"); at >= 0 {
			files[i].Patch = patches[i][at+1:]
		}
	}
	return files, nil
}

// CommitFile writes one file on top of parent without a worktree and returns the new commit.
func (s *Store) CommitFile(ctx context.Context, id uint64, parent, path, content, message, authorName string, authorID uint64) (string, error) {
	out, err := s.git(ctx, id, "ls-tree", "-z", parent, "--", ":(literal)"+path)
	if err != nil {
		return "", err
	}
	mode, _, _ := strings.Cut(out, " ")
	if !strings.HasPrefix(out, "100") || !strings.Contains(out, " blob ") {
		return "", fileMissing
	}
	stage, err := os.MkdirTemp(s.Dir, ".edit-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(stage)
	email := fmt.Sprintf(authorEmail, authorID)
	env := []string{"GIT_INDEX_FILE=" + filepath.Join(stage, "index"),
		"GIT_AUTHOR_NAME=" + authorName, "GIT_AUTHOR_EMAIL=" + email,
		"GIT_COMMITTER_NAME=" + authorName, "GIT_COMMITTER_EMAIL=" + email}
	blob, err := s.gitWith(ctx, id, env, content, "hash-object", "-w", "--stdin")
	if err != nil {
		return "", err
	}
	if _, err = s.gitWith(ctx, id, env, "", "read-tree", parent); err != nil {
		return "", err
	}
	if _, err = s.gitWith(ctx, id, env, "", "update-index", "--cacheinfo", mode+","+blob+","+path); err != nil {
		return "", err
	}
	tree, err := s.gitWith(ctx, id, env, "", "write-tree")
	if err != nil {
		return "", err
	}
	return s.gitWith(ctx, id, env, message, "commit-tree", tree, "-p", parent, "-F", "-")
}

// FileChange is one change an author makes in the file tree: put writes a file (new, replaced or
// uploaded), delete removes a file or every file under a folder, mode makes a file executable or not,
// and move and copy take a file or a folder to To, which move also renames with.
type FileChange struct {
	Op         string `json:"op"`
	Path       string `json:"path"`
	To         string `json:"to,omitempty"`
	Data       []byte `json:"data,omitempty"`
	Executable bool   `json:"executable,omitempty"`
}

// indexEntry is a file in the index being built, with the mode and blob it keeps when moved or copied.
type indexEntry struct{ mode, blob, path string }

// entries lists the files at path, one file or every file under a folder.
func (s *Store) entries(ctx context.Context, id uint64, env []string, path string) ([]indexEntry, error) {
	out, err := s.gitWith(ctx, id, env, "", "ls-files", "-s", "-z", "--", ":(literal)"+path)
	if err != nil {
		return nil, err
	}
	if out == "" {
		return nil, fileMissing
	}
	var list []indexEntry
	for _, line := range strings.Split(strings.TrimSuffix(out, "\x00"), "\x00") {
		meta, file, _ := strings.Cut(line, "\t")
		fields := strings.Fields(meta)
		list = append(list, indexEntry{mode: fields[0], blob: fields[1], path: file})
	}
	return list, nil
}

// File modes Git records for a regular and an executable file.
const (
	regularMode    = "100644"
	executableMode = "100755"
)

var badChange = api.Problem{Status: 400, Message: "文件操作要有合法的相对路径，不能移动或复制到自己里面，操作只能是 put、delete、mode、move 或 copy。"}

// CommitChanges applies the changes on top of parent without a worktree and returns the new commit.
func (s *Store) CommitChanges(ctx context.Context, id uint64, parent string, changes []FileChange, message, authorName string, authorID uint64) (string, error) {
	stage, err := os.MkdirTemp(s.Dir, ".edit-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(stage)
	email := fmt.Sprintf(authorEmail, authorID)
	// ls-files wants a work tree; the empty stage stands in, as every command here only touches the index.
	env := []string{"GIT_INDEX_FILE=" + filepath.Join(stage, "index"), "GIT_WORK_TREE=" + stage,
		"GIT_AUTHOR_NAME=" + authorName, "GIT_AUTHOR_EMAIL=" + email,
		"GIT_COMMITTER_NAME=" + authorName, "GIT_COMMITTER_EMAIL=" + email}
	if _, err = s.gitWith(ctx, id, env, "", "read-tree", parent); err != nil {
		return "", err
	}
	for _, c := range changes {
		if !filepath.IsLocal(c.Path) || strings.Contains(c.Path, "\\") {
			return "", badChange
		}
		switch c.Op {
		case "put":
			mode := regularMode
			if c.Executable {
				mode = executableMode
			}
			blob, err := s.gitWith(ctx, id, env, string(c.Data), "hash-object", "-w", "--stdin")
			if err != nil {
				return "", err
			}
			if _, err = s.gitWith(ctx, id, env, "", "update-index", "--add", "--cacheinfo", mode+","+blob+","+c.Path); err != nil {
				return "", err
			}
		case "delete", "move", "copy":
			if c.Op != "delete" && (!filepath.IsLocal(c.To) || strings.Contains(c.To, "\\") || c.To == c.Path || strings.HasPrefix(c.To, c.Path+"/")) {
				return "", badChange
			}
			list, err := s.entries(ctx, id, env, c.Path)
			if err != nil {
				return "", err
			}
			for _, e := range list {
				if c.Op != "delete" {
					to := c.To + strings.TrimPrefix(e.path, c.Path)
					if _, err = s.gitWith(ctx, id, env, "", "update-index", "--add", "--cacheinfo", e.mode+","+e.blob+","+to); err != nil {
						return "", err
					}
				}
				if c.Op == "copy" {
					continue
				}
				if _, err = s.gitWith(ctx, id, env, "", "update-index", "--force-remove", "--", e.path); err != nil {
					return "", err
				}
			}
		case "mode":
			mode := regularMode
			if c.Executable {
				mode = executableMode
			}
			list, err := s.entries(ctx, id, env, c.Path)
			if err != nil {
				return "", err
			}
			for _, e := range list {
				if _, err = s.gitWith(ctx, id, env, "", "update-index", "--cacheinfo", mode+","+e.blob+","+e.path); err != nil {
					return "", err
				}
			}
		default:
			return "", badChange
		}
	}
	tree, err := s.gitWith(ctx, id, env, "", "write-tree")
	if err != nil {
		return "", err
	}
	return s.gitWith(ctx, id, env, message, "commit-tree", tree, "-p", parent, "-F", "-")
}

// MoveBranch is a compare-and-swap. An empty old value requires that the branch does not exist yet.
func (s *Store) MoveBranch(ctx context.Context, id uint64, branch, sha, old string) error {
	if old == "" {
		old = absentRef
	}
	cmd := exec.CommandContext(ctx, "git", "update-ref", "refs/heads/"+branch, sha, old)
	cmd.Dir = s.Path(id)
	out, err := cmd.CombinedOutput()
	if err != nil && strings.Contains(string(out), "cannot lock ref") {
		return BranchMoved
	}
	if err != nil {
		return fmt.Errorf("git update-ref: %s: %w", out, err)
	}
	return nil
}

func (s *Store) gitWith(ctx context.Context, id uint64, env []string, stdin string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir = s.Path(id)
	cmd.Env = append(os.Environ(), env...)
	cmd.Stdin = strings.NewReader(stdin)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("git %s: %s: %w", args[0], strings.TrimSpace(stderr.String()), err)
	}
	return strings.TrimSpace(string(out)), nil
}
