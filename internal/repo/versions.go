package repo

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/MoYoez/openGameBox/internal/api"
)

type Change struct {
	Path    string `json:"path"`
	Added   int    `json:"added"`
	Removed int    `json:"removed"`
}
type Version struct {
	ID           string    `json:"id"`
	Parents      []string  `json:"parents"`
	Branch       *string   `json:"branch"`
	Message      string    `json:"message"`
	CreatedAt    time.Time `json:"createdAt"`
	ChangedFiles []Change  `json:"changedFiles"`
	Playable     bool      `json:"playable"`
	TaskID       *uint64   `json:"taskId"`
}
type Versions struct {
	CurrentVersionID string    `json:"currentVersionId"`
	Commits          []Version `json:"commits"`
}
type Draft struct{ Name, Tip string }

var fileMissing = api.Problem{Status: 404, Message: "该版本中未找到目标文件。"}
var binaryFile = api.Problem{Status: 415, Message: "这个文件不是文本，无法预览。"}

const contentTypeSampleSize = 512 // Maximum examined by http.DetectContentType.

// File is the raw content of path in version, text or binary.
func (s *Store) File(ctx context.Context, id uint64, version, path string) (string, error) {
	sha, err := s.CommitID(ctx, id, version)
	if err != nil {
		return "", err
	}
	found, err := s.ExistsFile(ctx, id, sha, path)
	if err != nil {
		return "", err
	}
	if !found {
		return "", fileMissing
	}
	return s.git(ctx, id, "cat-file", "blob", sha+":"+path)
}
func (s *Store) FileText(ctx context.Context, id uint64, version, path string) (string, error) {
	content, err := s.File(ctx, id, version, path)
	if err != nil {
		return "", err
	}
	sample := content[:min(len(content), contentTypeSampleSize)]
	textType := strings.HasPrefix(http.DetectContentType([]byte(sample)), "text/")
	if !textType || strings.IndexByte(content, 0) >= 0 || !utf8.ValidString(content) {
		return "", binaryFile
	}
	return content, nil
}
func (s *Store) Files(ctx context.Context, id uint64, version string) ([]string, error) {
	sha, err := s.CommitID(ctx, id, version)
	if err != nil {
		return nil, err
	}
	out, err := s.git(ctx, id, "ls-tree", "-r", "--name-only", "-z", sha)
	if err != nil {
		return nil, err
	}
	if out == "" {
		return []string{}, nil
	}
	return strings.Split(strings.TrimSuffix(out, "\x00"), "\x00"), nil
}

func (s *Store) Drafts(ctx context.Context, id uint64) ([]Draft, error) {
	out, e := s.git(ctx, id, "for-each-ref", "--format=%(refname:lstrip=2) %(objectname)", "refs/heads/opengamebox-feat/", "refs/heads/draft/")
	if e != nil {
		return nil, e
	}
	var branches []Draft
	for line := range strings.Lines(out) {
		n, tip, ok := strings.Cut(strings.TrimSpace(line), " ")
		if ok {
			branches = append(branches, Draft{n, tip})
		}
	}
	return branches, nil
}
func (s *Store) tipBranches(ctx context.Context, id uint64, sha string) ([]string, error) {
	branches, e := s.Drafts(ctx, id)
	if e != nil {
		return nil, e
	}
	var names []string
	for _, b := range branches {
		if b.Tip == sha {
			names = append(names, b.Name)
		}
	}
	return names, nil
}
func (s *Store) DraftAt(ctx context.Context, id uint64, sha string) (string, error) {
	names, e := s.tipBranches(ctx, id, sha)
	if e != nil || len(names) == 0 {
		return "", e
	}
	return names[0], nil
}
func (s *Store) BranchTip(ctx context.Context, id uint64, branch string) (string, error) {
	out, e := s.git(ctx, id, "rev-parse", "--verify", "refs/heads/"+branch)
	return strings.TrimSpace(out), e
}
func (s *Store) HasArtifact(id uint64, sha string) (bool, error) {
	f, e := os.Stat(filepath.Join(s.Artifact(id, sha), "index.html"))
	if errors.Is(e, os.ErrNotExist) {
		return false, nil
	}
	if e != nil {
		return false, e
	}
	return f.Mode().IsRegular(), nil
}
func (s *Store) Changes(ctx context.Context, id uint64, parent, sha string) ([]Change, error) {
	return s.numstat(ctx, id, parent, sha)
}
func (s *Store) numstat(ctx context.Context, id uint64, revisions ...string) ([]Change, error) {
	changes := []Change{}
	args := append(append([]string{"diff", "--numstat", "--no-renames", "-z"}, revisions...), "--")
	out, e := s.git(ctx, id, args...)
	if e != nil {
		return nil, e
	}
	for _, line := range strings.Split(strings.TrimSuffix(out, "\x00"), "\x00") {
		if line == "" {
			continue
		}
		f := strings.SplitN(line, "\t", 3)
		if len(f) != 3 {
			return nil, fmt.Errorf("invalid git numstat record")
		}
		c := Change{Path: f[2]}
		if f[0] != "-" {
			if c.Added, e = strconv.Atoi(f[0]); e != nil {
				return nil, e
			}
			if c.Removed, e = strconv.Atoi(f[1]); e != nil {
				return nil, e
			}
		}
		changes = append(changes, c)
	}
	return changes, nil
}
func (s *Store) Versions(ctx context.Context, id uint64, only string) (Versions, error) {
	main, e := s.Main(ctx, id)
	if e != nil {
		return Versions{}, e
	}
	result := Versions{CurrentVersionID: main, Commits: []Version{}}
	branches, e := s.Drafts(ctx, id)
	if e != nil {
		return result, e
	}
	membership := map[string]string{}
	for _, b := range branches {
		out, e := s.git(ctx, id, "rev-list", b.Tip, "^"+main)
		if e != nil {
			return result, e
		}
		for sha := range strings.FieldsSeq(out) {
			if _, ok := membership[sha]; !ok {
				membership[sha] = b.Name
			}
		}
	}
	args := []string{"log", "--topo-order", "-z", "--format=%H%x00%P%x00%aI%x00%s%x00%(trailers:key=OpenGameBox-Task,valueonly,separator=%x2C)"}
	if only == "" {
		args = append(args, "--all")
	} else {
		sha, e := s.CommitID(ctx, id, only)
		if e != nil {
			return result, e
		}
		args = append(args, "-1", sha)
	}
	out, e := s.git(ctx, id, args...)
	if e != nil {
		return result, e
	}
	fields := strings.Split(strings.TrimSuffix(out, "\x00"), "\x00")
	for len(fields) >= 5 {
		f := fields[:5]
		fields = fields[5:]
		v := Version{ID: f[0], Message: f[3], Parents: []string{}, ChangedFiles: []Change{}}
		if f[1] != "" {
			v.Parents = strings.Fields(f[1])
			v.ChangedFiles, e = s.Changes(ctx, id, v.Parents[0], v.ID)
			if e != nil {
				return result, e
			}
		}
		if v.CreatedAt, e = time.Parse(time.RFC3339, f[2]); e != nil {
			return result, e
		}
		if b, ok := membership[v.ID]; ok {
			v.Branch = &b
		}
		if trailer := strings.TrimSpace(f[4]); trailer != "" {
			n, e := strconv.ParseUint(trailer, 10, 64)
			if e != nil {
				return result, e
			}
			v.TaskID = &n
		}
		if v.Playable, e = s.HasArtifact(id, v.ID); e != nil {
			return result, e
		}
		result.Commits = append(result.Commits, v)
	}
	if len(result.Commits) == 0 {
		return result, Missing
	}
	return result, nil
}
func (s *Store) Adopt(ctx context.Context, id uint64, revision string) (string, error) {
	sha, e := s.CommitID(ctx, id, revision)
	if e != nil {
		return "", e
	}
	main, e := s.Main(ctx, id)
	if e != nil || main == sha {
		return main, e
	}
	ok, e := s.Ancestor(ctx, id, main, sha)
	if e != nil {
		return "", e
	}
	if !ok {
		return "", Behind
	}
	branches, e := s.tipBranches(ctx, id, sha)
	if e != nil {
		return "", e
	}
	sort.Strings(branches)
	var command strings.Builder
	fmt.Fprintf(&command, "update refs/heads/main %s %s\n", sha, main)
	for _, b := range branches {
		fmt.Fprintf(&command, "delete refs/heads/%s %s\n", b, sha)
	}
	return s.updateMain(ctx, id, sha, command.String())
}
