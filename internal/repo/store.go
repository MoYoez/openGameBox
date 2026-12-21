package repo

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/goccy/go-yaml"
)

type Store struct {
	Dir       string
	Templates []Template
}

// Template is one subdirectory of projectTemplate. Name and Description come from its opengamebox.yaml.
type Template struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	License     string `json:"license,omitempty"`
	dir         string
}
type BuildConfig struct {
	Name        string `yaml:"name,omitempty"`
	Description string `yaml:"description,omitempty"`
	// License credits the third-party engine a template is built on; the template card shows it.
	License string   `yaml:"license,omitempty"`
	Build   []string `yaml:"build"`
	Output  string   `yaml:"output"`
	// Properties are the game's tunable numbers; cheats are switches and actions for testing.
	// The play page changes both live through the bridge injected into index.html.
	Properties []Property `yaml:"properties,omitempty" json:"properties"`
	Cheats     []Cheat    `yaml:"cheats,omitempty" json:"cheats"`
	// Viewport is the size the game is made for. Play pages show the game at this size, scaled to fit;
	// without it the game fills the space it gets.
	Viewport *Viewport `yaml:"viewport,omitempty" json:"viewport"`
}

type Viewport struct {
	Width  int `yaml:"width" json:"width"`
	Height int `yaml:"height" json:"height"`
}

type Property struct {
	Key     string  `yaml:"key" json:"key"`
	Name    string  `yaml:"name" json:"name"`
	Min     float64 `yaml:"min" json:"min"`
	Max     float64 `yaml:"max" json:"max"`
	Step    float64 `yaml:"step" json:"step"`
	Default float64 `yaml:"default" json:"default"`
}

type Cheat struct {
	ID   string `yaml:"id" json:"id"`
	Name string `yaml:"name" json:"name"`
	Kind string `yaml:"kind" json:"kind"` // toggle | action
}

// The first templates are listed in this order. Other subdirectories follow by name.
var templateOrder = []string{"threejs", "2d", "galgame", "blank"}

// Projects created before templates existed started from the platformer now in 2d.
const legacyTemplate = "2d"

// A template ships its project .gitignore under this name so that it does not apply to
// the template directory itself. The initial commit renames it.
const templateIgnore = "_gitignore"

// Each template shows this screenshot on the home page. It is not part of the project.
const templatePreview = "preview.png"

var TemplateMissing = api.Problem{Status: 400, Message: "没有这个模板。"}

const BuildFile = "opengamebox.yaml"

// pushHook lets HTTP pushes publish feature branches, and drafts made before them. The core advances main through update-ref.
const pushHook = "#!/bin/sh\ncase \"$1\" in refs/heads/opengamebox-feat/*|refs/heads/draft/*) exit 0;; *) echo 'only feature branches can be pushed' >&2; exit 1;; esac\n"

func ReadBuild(dir string) (BuildConfig, error) {
	b, err := os.ReadFile(filepath.Join(dir, BuildFile))
	if err != nil {
		return BuildConfig{}, err
	}
	return ParseBuild(b)
}
func ParseBuild(b []byte) (BuildConfig, error) {
	var cfg BuildConfig
	if err := yaml.UnmarshalWithOptions(b, &cfg, yaml.Strict()); err != nil {
		return cfg, err
	}
	if len(cfg.Build) == 0 || cfg.Build[0] == "" || !filepath.IsLocal(cfg.Output) || cfg.Output == "." {
		return cfg, errors.New("opengamebox.yaml requires build and a relative output directory")
	}
	for _, p := range cfg.Properties {
		if p.Key == "" || p.Name == "" || p.Min >= p.Max || p.Step <= 0 || p.Default < p.Min || p.Default > p.Max {
			return cfg, fmt.Errorf("opengamebox.yaml property %q needs key, name, min < max, step > 0 and a default in range", p.Key)
		}
	}
	for _, c := range cfg.Cheats {
		if c.ID == "" || c.Name == "" || c.Kind != "toggle" && c.Kind != "action" {
			return cfg, fmt.Errorf("opengamebox.yaml cheat %q needs id, name and kind toggle or action", c.ID)
		}
	}
	if v := cfg.Viewport; v != nil && (v.Width < 1 || v.Height < 1) {
		return cfg, errors.New("opengamebox.yaml viewport needs a positive width and height")
	}
	return cfg, nil
}

func New(dir, templateRoot string) (*Store, error) {
	d, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	templates, err := loadTemplates(templateRoot)
	if err != nil {
		return nil, err
	}
	for _, sub := range []string{"repos", "artifacts", "targets", "attachments", "terminals", "avatars", "covers", "keys"} {
		if err = os.MkdirAll(filepath.Join(d, sub), 0755); err != nil {
			return nil, err
		}
	}
	// Repositories created before feature branches get the current push hook.
	hooks, err := filepath.Glob(filepath.Join(d, "repos", "*.git", "hooks"))
	if err != nil {
		return nil, err
	}
	for _, dir := range hooks {
		if err := os.WriteFile(filepath.Join(dir, "update"), []byte(pushHook), 0755); err != nil {
			return nil, err
		}
	}
	return &Store{d, templates}, nil
}

func loadTemplates(root string) ([]Template, error) {
	root, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil, err
	}
	var templates []Template
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		dir := filepath.Join(root, entry.Name())
		cfg, err := ReadBuild(dir)
		if err != nil {
			return nil, fmt.Errorf("template %s: %w", entry.Name(), err)
		}
		if cfg.Name == "" || cfg.Description == "" {
			return nil, fmt.Errorf("template %s: opengamebox.yaml requires name and description", entry.Name())
		}
		if _, err = os.Stat(filepath.Join(dir, cfg.Output, "index.html")); err != nil {
			return nil, fmt.Errorf("template %s: %w", entry.Name(), err)
		}
		if _, err = os.Stat(filepath.Join(dir, templatePreview)); err != nil {
			return nil, fmt.Errorf("template %s: %w", entry.Name(), err)
		}
		templates = append(templates, Template{ID: entry.Name(), Name: cfg.Name, Description: cfg.Description, License: cfg.License, dir: dir})
	}
	rank := func(id string) int {
		if i := slices.Index(templateOrder, id); i >= 0 {
			return i
		}
		return len(templateOrder)
	}
	slices.SortStableFunc(templates, func(a, b Template) int { return cmp.Compare(rank(a.ID), rank(b.ID)) })
	if !slices.ContainsFunc(templates, func(t Template) bool { return t.ID == legacyTemplate }) {
		return nil, fmt.Errorf("projectTemplate %s requires the %s template", root, legacyTemplate)
	}
	return templates, nil
}

func (s *Store) TemplatePreview(id string) (string, bool) {
	i := slices.IndexFunc(s.Templates, func(t Template) bool { return t.ID == id })
	if i < 0 {
		return "", false
	}
	return filepath.Join(s.Templates[i].dir, templatePreview), true
}

func (s *Store) Path(id uint64) string {
	return filepath.Join(s.Dir, "repos", strconv.FormatUint(id, 10)+".git")
}
func (s *Store) artifacts(id uint64) string {
	return filepath.Join(s.Dir, "artifacts", strconv.FormatUint(id, 10))
}
func (s *Store) Artifact(id uint64, sha string) string { return filepath.Join(s.artifacts(id), sha) }
func (s *Store) Screenshot(id uint64) string {
	return filepath.Join(s.Dir, "targets", strconv.FormatUint(id, 10)+".png")
}
func (s *Store) TargetScreenshot(id uint64, index int) string {
	return filepath.Join(s.Dir, "targets", fmt.Sprintf("%d-%d.png", id, index))
}
func run(ctx context.Context, dir string, args ...string) (string, error) {
	c := exec.CommandContext(ctx, "git", args...)
	c.Dir = dir
	out, err := c.Output()
	if e, ok := err.(*exec.ExitError); ok {
		return "", fmt.Errorf("git %s: %s: %w", args[0], strings.TrimSpace(string(e.Stderr)), err)
	}
	return string(out), err
}
func (s *Store) git(ctx context.Context, id uint64, args ...string) (string, error) {
	return run(ctx, s.Path(id), args...)
}
func (s *Store) RecentLog(ctx context.Context, id uint64, version string) (string, error) {
	out, err := s.git(ctx, id, "log", "--oneline", "-20", version)
	return strings.TrimSpace(out), err
}
func (s *Store) Main(ctx context.Context, id uint64) (string, error) {
	out, e := s.git(ctx, id, "rev-parse", "refs/heads/main")
	return strings.TrimSpace(out), e
}

func (s *Store) Create(ctx context.Context, id uint64, template string) error {
	i := slices.IndexFunc(s.Templates, func(t Template) bool { return t.ID == template })
	if i < 0 {
		return TemplateMissing
	}
	return s.seed(ctx, id, "初始工程", func(work string) error {
		if e := os.CopyFS(work, os.DirFS(s.Templates[i].dir)); e != nil {
			return e
		}
		if e := os.Remove(filepath.Join(work, templatePreview)); e != nil {
			return e
		}
		if _, e := os.Stat(filepath.Join(work, templateIgnore)); e == nil {
			return os.Rename(filepath.Join(work, templateIgnore), filepath.Join(work, ".gitignore"))
		} else if !errors.Is(e, os.ErrNotExist) {
			return e
		}
		return nil
	})
}

// seed creates the first commit on main and keeps its play build when the files include one.
func (s *Store) seed(ctx context.Context, id uint64, message string, fill func(work string) error) error {
	stage, e := os.MkdirTemp(s.Dir, ".project-")
	if e != nil {
		return e
	}
	defer os.RemoveAll(stage)
	work := filepath.Join(stage, "work")
	bare := filepath.Join(stage, "repo.git")
	if e = os.Mkdir(work, 0755); e != nil {
		return e
	}
	if e = fill(work); e != nil {
		return e
	}
	commands := [][]string{
		{"init", "--bare", "--initial-branch=main", bare},
		{"--git-dir", bare, "config", "http.receivepack", "true"},
		{"init", "--initial-branch=main"},
		{"add", "-A"},
		{"-c", "user.name=openGameBox", "-c", "user.email=studio@opengamebox.local", "commit", "-m", message},
		{"push", bare, "HEAD:refs/heads/main"},
	}
	for _, args := range commands {
		if _, e = run(ctx, work, args...); e != nil {
			return e
		}
	}
	// HTTP pushes may publish drafts. The core advances main through update-ref.
	if e = os.WriteFile(filepath.Join(bare, "hooks", "update"), []byte(pushHook), 0755); e != nil {
		return e
	}
	sha, e := run(ctx, work, "rev-parse", "HEAD")
	if e != nil {
		return e
	}
	cfg, e := ReadBuild(work)
	if e != nil {
		return e
	}
	stagedArtifacts := filepath.Join(stage, "artifacts")
	output := filepath.Join(work, cfg.Output)
	_, e = os.Stat(filepath.Join(output, "index.html"))
	if errors.Is(e, os.ErrNotExist) {
		// A source archive can omit generated output. Rebuild uploads into the empty project directory.
		e = os.Mkdir(stagedArtifacts, 0755)
	} else if e == nil {
		e = os.CopyFS(filepath.Join(stagedArtifacts, strings.TrimSpace(sha)), os.DirFS(output))
	}
	if e != nil {
		return e
	}
	if e = os.Rename(stagedArtifacts, s.artifacts(id)); e != nil {
		return e
	}
	if e = os.Rename(bare, s.Path(id)); e != nil {
		return errors.Join(e, os.RemoveAll(s.artifacts(id)))
	}
	return nil
}
func (s *Store) Remove(id uint64) error {
	return errors.Join(os.RemoveAll(s.Path(id)), os.RemoveAll(s.artifacts(id)))
}
func (s *Store) Ensure(ctx context.Context, id uint64) error {
	_, err := os.Stat(s.Path(id))
	if errors.Is(err, os.ErrNotExist) {
		return s.Create(ctx, id, legacyTemplate)
	}
	return err
}

var Missing = api.Problem{Status: 404, Message: "未找到该版本。"}
var Behind = api.Problem{Status: 409, Message: "这个分支落后 main，需要先 rebase。"}

func (s *Store) CommitID(ctx context.Context, id uint64, rev string) (string, error) {
	if len(rev) < 4 || len(rev) > 64 || strings.Trim(rev, "0123456789abcdefABCDEF") != "" {
		return "", Missing
	}
	out, e := s.git(ctx, id, "rev-parse", "--verify", "--quiet", rev+"^{commit}")
	if e != nil {
		var ex *exec.ExitError
		if errors.As(e, &ex) && ex.ExitCode() == 1 {
			return "", Missing
		}
		return "", e
	}
	return strings.TrimSpace(out), nil
}
func (s *Store) Ancestor(ctx context.Context, id uint64, a, b string) (bool, error) {
	_, e := s.git(ctx, id, "merge-base", "--is-ancestor", a, b)
	var ex *exec.ExitError
	if errors.As(e, &ex) && ex.ExitCode() == 1 {
		return false, nil
	}
	return e == nil, e
}
func (s *Store) ExistsFile(ctx context.Context, id uint64, sha, path string) (bool, error) {
	if !filepath.IsLocal(path) || strings.Contains(path, "\\") {
		return false, nil
	}
	out, e := s.git(ctx, id, "ls-tree", "-z", sha, "--", ":(literal)"+path)
	return strings.HasPrefix(out, "100") && strings.Contains(out, " blob "), e
}
