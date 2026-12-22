package repo

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/cgi"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/gin-gonic/gin"
)

func (s *Store) updateMain(ctx context.Context, id uint64, sha, input string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", "update-ref", "--stdin")
	cmd.Dir = s.Path(id)
	cmd.Stdin = strings.NewReader(input)
	if out, e := cmd.CombinedOutput(); e != nil {
		current, readErr := s.Main(ctx, id)
		if readErr != nil {
			return "", readErr
		}
		if current == sha {
			return sha, nil
		}
		if strings.Contains(string(out), "cannot lock ref") {
			return "", Behind
		}
		return "", fmt.Errorf("git update-ref: %s: %w", out, e)
	}
	return sha, nil
}
func (s *Store) PutArtifact(id uint64, sha string, body io.Reader) error {
	base := s.artifacts(id)
	tmp, e := os.MkdirTemp(base, ".upload-")
	if e != nil {
		return e
	}
	defer os.RemoveAll(tmp)
	root, e := os.OpenRoot(tmp)
	if e != nil {
		return e
	}
	defer root.Close()
	gz, e := gzip.NewReader(body)
	if e != nil {
		return e
	}
	defer gz.Close()
	r := tar.NewReader(gz)
	for {
		h, e := r.Next()
		if errors.Is(e, io.EOF) {
			break
		}
		if e != nil {
			return e
		}
		name := filepath.FromSlash(h.Name)
		if !filepath.IsLocal(name) {
			return fmt.Errorf("invalid artifact path %q", h.Name)
		}
		switch h.Typeflag {
		case tar.TypeDir:
			if e = root.MkdirAll(name, 0755); e != nil {
				return e
			}
		case tar.TypeReg, tar.TypeRegA:
			if e = root.MkdirAll(filepath.Dir(name), 0755); e != nil {
				return e
			}
			f, e := root.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
			if e != nil {
				return e
			}
			_, copyErr := io.Copy(f, r)
			if e = errors.Join(copyErr, f.Close()); e != nil {
				return e
			}
		default:
			return fmt.Errorf("unsupported artifact entry %q", h.Name)
		}
	}
	if _, e = io.Copy(io.Discard, gz); e != nil {
		return e
	}
	f, e := root.Stat("index.html")
	if e != nil {
		return e
	}
	if !f.Mode().IsRegular() {
		return errors.New("artifact requires index.html")
	}
	root.Close()
	return os.Rename(tmp, s.Artifact(id, sha))
}
func (s *Store) Register(router *gin.Engine) error {
	git, e := exec.LookPath("git")
	if e != nil {
		return e
	}
	backend := &cgi.Handler{Path: git, Root: "/git", Args: []string{"http-backend"}, Env: []string{"GIT_PROJECT_ROOT=" + filepath.Join(s.Dir, "repos"), "GIT_HTTP_EXPORT_ALL=1"}}
	router.Any("/git/*path", func(c *gin.Context) {
		// git sends a push larger than its http.postBuffer in chunks, which CGI cannot pass on, so the
		// body is written to a file first and handed to git http-backend with its length.
		if c.Request.ContentLength < 0 && len(c.Request.TransferEncoding) > 0 {
			f, err := os.CreateTemp(s.Dir, ".push-")
			if err != nil {
				api.Abort(c, err)
				return
			}
			defer os.Remove(f.Name())
			defer f.Close()
			n, err := io.Copy(f, c.Request.Body)
			if err == nil {
				_, err = f.Seek(0, io.SeekStart)
			}
			if err != nil {
				api.Abort(c, err)
				return
			}
			c.Request.Body, c.Request.ContentLength, c.Request.TransferEncoding = f, n, nil
		}
		backend.ServeHTTP(c.Writer, c.Request)
	})
	return nil
}

// ServePlay answers one file of the build of commit sha to the studio, whose play page can pick 3D objects.
func (s *Store) ServePlay(c *gin.Context, id uint64, sha, file string) {
	s.serveArtifact(c, id, sha, file, bridgeScript+pickScript)
}

// ServePublished answers one file of the build of commit sha to players, without its source maps.
func (s *Store) ServePublished(c *gin.Context, id uint64, sha, file string) {
	if sourceMap.MatchString(file) {
		api.Abort(c, Missing)
		return
	}
	s.serveArtifact(c, id, sha, file, bridgeScript)
}

// serveArtifact answers one file of the build of commit sha. index.html gets scripts, the bridge to the play page.
func (s *Store) serveArtifact(c *gin.Context, id uint64, sha, file, scripts string) {
	name := strings.TrimPrefix(file, "/")
	if name == "" {
		name = "index.html"
	}
	if !filepath.IsLocal(name) {
		api.Abort(c, Missing)
		return
	}
	f, e := os.OpenInRoot(s.Artifact(id, sha), filepath.FromSlash(name))
	if e != nil {
		api.Abort(c, Missing)
		return
	}
	defer f.Close()
	stat, e := f.Stat()
	if e != nil || !stat.Mode().IsRegular() {
		api.Abort(c, Missing)
		return
	}
	if name != "index.html" {
		http.ServeContent(c.Writer, c.Request, stat.Name(), stat.ModTime(), f)
		return
	}
	page, e := io.ReadAll(f)
	if e != nil {
		api.Abort(c, e)
		return
	}
	// The page carries the bridge of this build of the core, so it is never answered from a cache.
	c.Header("Cache-Control", "no-cache")
	http.ServeContent(c.Writer, c.Request, stat.Name(), time.Time{}, bytes.NewReader(withBridge(page, scripts)))
}
