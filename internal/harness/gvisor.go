package harness

import (
	"archive/tar"
	"compress/bzip2"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"github.com/MoYoez/openGameBox/internal/wire"
)

// The gVisor point release the one-click install puts into gvisorDir: runsc, its containerd shim
// and the gvisor-bin/ folder runsc looks for next to itself.
const gvisorRelease = "20261123.2"
const gvisorURL = "https://storage.googleapis.com/gvisor/releases/release/%s/%s/gvisor.tar.bz2"

// Podman's built-in runtime table already looks for runsc here, so only Docker needs registering.
const gvisorDir = "/usr/local/bin"

// gVisor requires Linux 5.6 or later.
const gvisorKernelMajor, gvisorKernelMinor = 5, 6

// gvisorArch names the release bucket's folder for each supported GOARCH.
var gvisorArch = map[string]string{"amd64": "x86_64", "arm64": "aarch64"}

// gvisorChecks is the gVisor precheck: what this machine has, item by item, and what to do about
// what it lacks. engine is the container engine found, registered whether it lists runsc.
func gvisorChecks(engine string, registered bool) []wire.Check {
	if runtime.GOOS != "linux" {
		return []wire.Check{{ID: "linux", Name: "Linux 系统", Detail: "gVisor 只支持 Linux。Windows 和 macOS 上请在 WSL2 或 Linux 虚拟机里运行 runner。"}}
	}
	kernel := kernelRelease()
	checks := []wire.Check{
		{ID: "linux", Name: "Linux 系统", OK: true, Detail: machinePlatform()},
		{ID: "arch", Name: "x86_64 或 ARM64", OK: gvisorArch[runtime.GOARCH] != "", Detail: runtime.GOARCH},
		{ID: "kernel", Name: "内核 5.6 以上", OK: kernelAtLeast(kernel), Detail: kernel},
		{ID: "engine", Name: "Docker 或 Podman", OK: engine != "", Detail: engine},
	}
	if engine == "" {
		checks[3].Detail = "安装 Podman 或 Docker，并确认 podman info 或 docker info 能正常执行。"
	}
	runsc := wire.Check{ID: "runsc", Name: "runsc", Detail: "PATH 里没有 runsc。"}
	if path, err := exec.LookPath("runsc"); err == nil {
		runsc.OK, runsc.Detail = true, path
	}
	registration := wire.Check{ID: "runtime", Name: "容器引擎已登记 runsc", OK: registered, Detail: engine}
	switch {
	case registered:
	case engine == "":
		registration.Detail = "先装好 Docker 或 Podman。"
	case engine == "docker":
		registration.Detail = "Docker 还没登记 runsc：执行 sudo runsc install，再 sudo systemctl reload docker。"
	default:
		registration.Detail = "Podman 找不到 runsc：把 runsc 放进 " + gvisorDir + "，或在 containers.conf 的 [engine.runtimes] 里登记它。"
	}
	return append(checks, runsc, registration)
}

func kernelRelease() string {
	release, err := os.ReadFile("/proc/sys/kernel/osrelease")
	if err != nil {
		panic(err)
	}
	return strings.TrimSpace(string(release))
}

func kernelAtLeast(release string) bool {
	version, _, _ := strings.Cut(release, "-")
	parts := strings.SplitN(version, ".", 3)
	major, _ := strconv.Atoi(parts[0])
	minor, _ := strconv.Atoi(parts[1])
	return major > gvisorKernelMajor || major == gvisorKernelMajor && minor >= gvisorKernelMinor
}

// installGVisor downloads the pinned release into gvisorDir and registers runsc with Docker. It runs
// the privileged steps directly as root, otherwise through sudo without a password prompt.
func installGVisor(ctx context.Context, workDir, engine string) error {
	var sudo []string
	if os.Geteuid() != 0 {
		sudo = []string{"sudo", "-n"}
		if exec.CommandContext(ctx, "sudo", "-n", "true").Run() != nil {
			return errors.New("安装 gVisor 需要 root 权限：用 root 运行 Harness，或给运行 Harness 的用户配置免密码 sudo。")
		}
	}
	dir, err := os.MkdirTemp(workDir, "gvisor-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	if err = downloadGVisor(ctx, dir); err != nil {
		return err
	}
	if err = privileged(ctx, sudo, "cp", "-R", dir+"/.", gvisorDir); err != nil {
		return err
	}
	if engine != "docker" {
		return nil
	}
	if err = privileged(ctx, sudo, filepath.Join(gvisorDir, "runsc"), "install"); err != nil {
		return err
	}
	return privileged(ctx, sudo, "systemctl", "reload", "docker")
}

func privileged(ctx context.Context, sudo []string, argv ...string) error {
	argv = append(sudo, argv...)
	out, err := exec.CommandContext(ctx, argv[0], argv[1:]...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s: %s: %w", strings.Join(argv, " "), strings.TrimSpace(string(out)), err)
	}
	return nil
}

// downloadGVisor unpacks the release tarball for this architecture into dir.
func downloadGVisor(ctx context.Context, dir string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf(gvisorURL, gvisorRelease, gvisorArch[runtime.GOARCH]), nil)
	if err != nil {
		return err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("下载 gVisor %s：%s", gvisorRelease, resp.Status)
	}
	archive := tar.NewReader(bzip2.NewReader(resp.Body))
	for {
		h, err := archive.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		target := filepath.Join(dir, h.Name)
		switch h.Typeflag {
		case tar.TypeDir:
			err = os.MkdirAll(target, 0755)
		case tar.TypeReg:
			err = writeExecutable(target, archive)
		default:
			err = fmt.Errorf("gVisor 安装包里有不支持的条目 %s", h.Name)
		}
		if err != nil {
			return err
		}
	}
}

func writeExecutable(path string, r io.Reader) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0755)
	if err != nil {
		return err
	}
	_, err = io.Copy(f, r)
	return errors.Join(err, f.Close())
}
