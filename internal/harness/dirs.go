package harness

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/MoYoez/openGameBox/internal/wire"
)

// remoteDirs prints the absolute path of the folder in $1 (the home folder when empty), then its subfolders,
// one per line, as the login user; it never asks for more rights than that user has.
const remoteDirs = `cd -- "${1:-$HOME}" 2>/dev/null || { echo "没有这个目录，或没有权限进入它。" >&2; exit 3; }
[ -r . ] || { echo "没有权限读取这个目录。" >&2; exit 3; }
pwd
for d in .[!.]* *; do [ -d "$d" ] && [ ! -L "$d" ] && printf '%s\n' "$d"; done
exit 0`

// listDirs answers the core's request for the folders in a path, on this machine or on a server, with
// the rights of the user the Harness runs as. A folder it cannot read comes back with the reason.
func (r *runner) listDirs(ctx context.Context, in wire.DirList) wire.DirResult {
	out := wire.DirResult{RequestID: in.RequestID, Dirs: []string{}}
	var dirs []string
	var err error
	if in.Server != nil {
		out.Path, dirs, err = r.remoteDirList(ctx, in)
	} else {
		out.Path, dirs, err = localDirList(in.Path)
	}
	if err != nil {
		out.Error = err.Error()
	} else {
		out.Dirs = dirs
	}
	return out
}

func localDirList(path string) (string, []string, error) {
	if path == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", nil, err
		}
		path = home
	}
	if !filepath.IsAbs(path) {
		return "", nil, errors.New("请填写这台机器上的绝对路径。")
	}
	path = filepath.Clean(path)
	entries, err := os.ReadDir(path)
	switch {
	case errors.Is(err, fs.ErrPermission):
		return path, nil, errors.New("没有权限读取这个目录。")
	case errors.Is(err, fs.ErrNotExist):
		return path, nil, errors.New("没有这个目录。")
	case err != nil:
		return path, nil, err
	}
	dirs := []string{}
	for _, e := range entries {
		if e.IsDir() {
			dirs = append(dirs, e.Name())
		}
	}
	slices.Sort(dirs)
	return path, dirs, nil
}

func (r *runner) remoteDirList(ctx context.Context, in wire.DirList) (string, []string, error) {
	host, err := r.remoteHost(agentConfig{Remote: in.Server})
	if err != nil {
		return "", nil, err
	}
	listed, err := host.run(ctx, "bash -c "+shellQuote(remoteDirs)+" _ "+shellQuote(in.Path))
	if err != nil {
		return in.Path, nil, err
	}
	lines := strings.Split(listed, "\n")
	dirs := slices.Clone(lines[1:])
	slices.Sort(dirs)
	return lines[0], slices.DeleteFunc(dirs, func(d string) bool { return d == "" }), nil
}
