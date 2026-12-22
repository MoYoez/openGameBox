package repo

import (
	"archive/zip"
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strings"

	"github.com/MoYoez/openGameBox/internal/api"
)

var badImport = api.Problem{Status: http.StatusBadRequest, Message: "导入的工程要是一个 zip，根目录或唯一的顶层文件夹里有 opengamebox.yaml，里面不能带 .git。"}

// Export writes the files of version sha as a zip: the project as someone else can import it and go on making it.
func (s *Store) Export(ctx context.Context, id uint64, sha string, w io.Writer) error {
	cmd := exec.CommandContext(ctx, "git", "archive", "--format=zip", sha)
	cmd.Dir = s.Path(id)
	cmd.Stdout = w
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("git archive: %s: %w", strings.TrimSpace(stderr.String()), err)
	}
	return nil
}

// Import makes project id's repository from a zip of a project's files, such as Export writes, and returns
// the project's opengamebox.yaml. The files may sit in one top folder, as in an archive of a repository.
func (s *Store) Import(ctx context.Context, id uint64, archive *zip.Reader) (BuildConfig, error) {
	root, err := importRoot(archive)
	if err != nil {
		return BuildConfig{}, err
	}
	var cfg BuildConfig
	err = s.seed(ctx, id, "导入的工程", func(work string) error {
		for _, f := range archive.File {
			name := strings.TrimPrefix(f.Name, root)
			if name == "" || strings.HasSuffix(name, "/") {
				continue
			}
			if !filepath.IsLocal(filepath.FromSlash(name)) || name == ".git" || strings.HasPrefix(name, ".git/") {
				return badImport
			}
			if err := extract(f, filepath.Join(work, filepath.FromSlash(name))); err != nil {
				return err
			}
		}
		var err error
		cfg, err = ReadBuild(work)
		return err
	})
	return cfg, err
}

// importRoot is the folder of the zip that holds opengamebox.yaml: the zip's root, or its only top folder.
func importRoot(archive *zip.Reader) (string, error) {
	tops := map[string]bool{}
	for _, f := range archive.File {
		if f.Name == BuildFile {
			return "", nil
		}
		top, _, _ := strings.Cut(f.Name, "/")
		tops[top] = true
	}
	for top := range tops {
		if len(tops) != 1 {
			break
		}
		for _, f := range archive.File {
			if f.Name == path.Join(top, BuildFile) {
				return top + "/", nil
			}
		}
	}
	return "", badImport
}

func extract(f *zip.File, to string) error {
	if err := os.MkdirAll(filepath.Dir(to), 0755); err != nil {
		return err
	}
	in, err := f.Open()
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(to, os.O_CREATE|os.O_EXCL|os.O_WRONLY, f.Mode().Perm()|0600)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if closeErr := out.Close(); err == nil {
		err = closeErr
	}
	return err
}

// WriteBuild writes the play build of version sha as a zip that plays from any static file server. index.html
// carries the bridge, so the game's properties() and cheat() calls work outside the studio with their defaults.
// Source maps stay out, as they hold the game's source.
func (s *Store) WriteBuild(id uint64, sha string, w io.Writer) error {
	root := s.Artifact(id, sha)
	archive := zip.NewWriter(w)
	err := filepath.WalkDir(root, func(file string, entry os.DirEntry, err error) error {
		if err != nil || entry.IsDir() || sourceMap.MatchString(file) {
			return err
		}
		rel, err := filepath.Rel(root, file)
		if err != nil {
			return err
		}
		content, err := os.ReadFile(file)
		if err != nil {
			return err
		}
		if rel == "index.html" {
			content = withBridge(content, bridgeScript)
		}
		out, err := archive.Create(filepath.ToSlash(rel))
		if err != nil {
			return err
		}
		_, err = out.Write(content)
		return err
	})
	if err != nil {
		return err
	}
	return archive.Close()
}
