package studio

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/MoYoez/openGameBox/internal/settings"
	"github.com/bytedance/sonic"
	"github.com/gin-gonic/gin"
)

// The socket authenticates with the registered runner key. Its transfers have
// their own short-lived credentials; public browser requests still need a login.
func (s *setup) publicMachineRoutes(c *gin.Context) {
	path := c.Request.URL.Path
	if !strings.HasPrefix(path, "/git/") && !strings.HasPrefix(path, "/harness/") {
		return
	}
	if c.FullPath() == "/harness/v1/connect" {
		return
	}
	if token, ok := strings.CutPrefix(c.GetHeader("Authorization"), "Bearer "); ok {
		s.rooms.AuthorizeTransfer(c, token)
		return
	}
	s.mu.Lock()
	share := s.cfg.ShareURL
	s.mu.Unlock()
	public := s.tunnel.public.Load()
	fixed, err := url.Parse(share)
	matches := func(host string) bool {
		u := url.URL{Host: strings.TrimSpace(host)}
		return public != nil && strings.EqualFold(u.Hostname(), public.Hostname()) ||
			err == nil && fixed.Hostname() != "" && strings.EqualFold(u.Hostname(), fixed.Hostname())
	}
	forwarded, _, _ := strings.Cut(c.GetHeader("X-Forwarded-Host"), ",")
	if matches(c.Request.Host) || matches(forwarded) {
		s.auth.Require(c)
	}
}

var quickURL = regexp.MustCompile(`https://[a-z0-9-]+\.trycloudflare\.com\b`)

// quickRegistered is what cloudflared logs once a tunnel connection to Cloudflare is up.
const quickRegistered = "Registered tunnel connection"

// cloudflaredProtocol carries tunnels over HTTP/2 on TCP: QUIC needs outbound UDP, which many networks and proxies drop.
const cloudflaredProtocol = "http2"

const ngrokInspector = "http://127.0.0.1:4040/api/tunnels"
const ngrokPollInterval = time.Second

func startTunnel(ctx context.Context, cfg *settings.TunnelConfig, port int, publicURL *atomic.Pointer[url.URL]) (<-chan error, error) {
	args := cfg.Command
	if len(args) == 0 {
		switch cfg.Provider {
		case "quick":
			args = []string{"cloudflared", "tunnel", "--no-autoupdate", "--protocol", cloudflaredProtocol, "--url", "http://" + net.JoinHostPort("127.0.0.1", strconv.Itoa(port))}
		case "cloudflared":
			args = []string{"cloudflared", "tunnel", "--no-autoupdate", "--protocol", cloudflaredProtocol, "run", "--token", cfg.Token}
		case "ngrok":
			args = []string{"ngrok", "http", strconv.Itoa(port), "--authtoken", cfg.Token}
			if cfg.Domain != "" {
				args = append(args, "--url="+cfg.Domain)
			}
		}
	}
	cmd := exec.CommandContext(ctx, args[0], args[1:]...)
	cmd.Stdout = os.Stdout
	var stderr io.ReadCloser
	if cfg.Provider == "quick" {
		var err error
		stderr, err = cmd.StderrPipe()
		if err != nil {
			return nil, err
		}
	} else {
		cmd.Stderr = os.Stderr
	}
	if err := cmd.Start(); errors.Is(err, exec.ErrNotFound) {
		return nil, fmt.Errorf("这台机器上找不到 %s，先安装它并加入 PATH", args[0])
	} else if err != nil {
		return nil, fmt.Errorf("start %s tunnel: %w", cfg.Provider, err)
	}
	done := make(chan error, 1)
	go func() {
		if stderr != nil {
			// The address is announced before the tunnel reaches Cloudflare; it is the public link once a connection registers.
			lines := bufio.NewScanner(io.TeeReader(stderr, os.Stderr))
			var announced *url.URL
			for lines.Scan() {
				if addr := quickURL.FindString(lines.Text()); addr != "" {
					u, err := url.Parse(addr)
					if err != nil {
						done <- errors.Join(err, cmd.Process.Kill(), cmd.Wait())
						return
					}
					announced = u
				}
				if announced != nil && strings.Contains(lines.Text(), quickRegistered) {
					publicURL.Store(announced)
					break
				}
			}
			if err := lines.Err(); err != nil {
				done <- errors.Join(err, cmd.Process.Kill(), cmd.Wait())
				return
			}
			if _, err := io.Copy(os.Stderr, stderr); err != nil {
				done <- errors.Join(err, cmd.Process.Kill(), cmd.Wait())
				return
			}
		}
		done <- cmd.Wait()
	}()
	return done, nil
}

func discoverNgrok(ctx context.Context, publicURL *atomic.Pointer[url.URL]) error {
	ticker := time.NewTicker(ngrokPollInterval)
	defer ticker.Stop()
	for {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, ngrokInspector, nil)
		if err != nil {
			return err
		}
		response, err := http.DefaultClient.Do(req)
		if err == nil {
			body, readErr := io.ReadAll(response.Body)
			response.Body.Close()
			if readErr != nil {
				return readErr
			}
			if response.StatusCode != http.StatusOK {
				return fmt.Errorf("ngrok inspector returned HTTP %d", response.StatusCode)
			}
			var view struct {
				Tunnels []struct {
					URL string `json:"public_url"`
				} `json:"tunnels"`
			}
			if err = sonic.Unmarshal(body, &view); err != nil {
				return err
			}
			if len(view.Tunnels) > 0 {
				u, err := url.Parse(view.Tunnels[0].URL)
				if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
					return errors.New("ngrok returned an invalid public URL")
				}
				publicURL.Store(u)
				return nil
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
	}
}

// tunnel runs the instance's public link. Saving another tunnel setting replaces the running one
// at once. A tunnel that does not start or ends on its own keeps the studio running and reports why
// until the next apply.
type tunnel struct {
	public atomic.Pointer[url.URL]
	// broken is why the configured tunnel is not running.
	broken atomic.Pointer[string]
	// ctx and port are the listener's, set before the first apply.
	ctx  context.Context
	port int

	mu  sync.Mutex
	cfg *settings.TunnelConfig
	// stop ends the running tunnel; finished closes once it has ended.
	stop     context.CancelFunc
	finished chan struct{}
}

func newTunnel() *tunnel { return &tunnel{} }

// configured reports whether the instance has a public link.
func (t *tunnel) configured() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.cfg != nil
}

// apply stops the running tunnel and starts cfg, or none when cfg is nil. A tunnel that does not
// start stays configured and broken.
func (t *tunnel) apply(cfg *settings.TunnelConfig) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.end()
	t.cfg = cfg
	t.public.Store(nil)
	t.broken.Store(nil)
	if cfg == nil {
		return nil
	}
	fixed := cfg.PublicURL
	if cfg.Domain != "" {
		fixed = "https://" + cfg.Domain
	}
	if fixed != "" {
		address, err := url.Parse(fixed)
		if err != nil {
			return err
		}
		t.public.Store(address)
	}
	ctx, stop := context.WithCancel(t.ctx)
	done, err := startTunnel(ctx, cfg, t.port, &t.public)
	if err != nil {
		stop()
		t.fail(err)
		return err
	}
	finished := make(chan struct{})
	t.stop, t.finished = stop, finished
	if cfg.Provider == "ngrok" && t.public.Load() == nil {
		go func() {
			if err := discoverNgrok(ctx, &t.public); err != nil && ctx.Err() == nil {
				t.fail(err)
			}
		}()
	}
	go func() {
		defer close(finished)
		err := <-done
		if ctx.Err() != nil {
			return
		}
		if err == nil {
			t.fail(errors.New("隧道程序退出了"))
			return
		}
		t.fail(fmt.Errorf("隧道程序退出了：%w", err))
	}()
	return nil
}

// end stops the running tunnel and waits for it; the caller holds mu.
func (t *tunnel) end() {
	if t.stop == nil {
		return
	}
	t.stop()
	<-t.finished
	t.stop, t.finished = nil, nil
}

func (t *tunnel) fail(err error) {
	reason := err.Error()
	t.public.Store(nil)
	t.broken.Store(&reason)
}

// The HTTP listener and the tunnel have the same lifetime.
func serve(ctx context.Context, cfg settings.Config, handler http.Handler, t *tunnel, listening func(addr string), runner <-chan error) error {
	listener, err := net.Listen("tcp", cfg.Listen)
	if err != nil {
		return err
	}
	defer listener.Close()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	t.ctx, t.port = ctx, listener.Addr().(*net.TCPAddr).Port
	// A public link that does not start leaves the studio running; the admin page says why.
	if err = t.apply(cfg.Tunnel); err != nil {
		log.Printf("public link: %v", err)
	}
	server := &http.Server{Handler: handler}
	httpDone := make(chan error, 1)
	go func() { httpDone <- server.Serve(listener) }()
	listening(listener.Addr().String())
	select {
	case <-ctx.Done():
	case err = <-httpDone:
	case err = <-runner:
	}
	cancel()
	closeErr := server.Close()
	t.mu.Lock()
	t.end()
	t.mu.Unlock()
	return errors.Join(err, closeErr)
}
