package plugin

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net/url"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/auth"
	"github.com/MoYoez/openGameBox/internal/settings"
	"github.com/bytedance/sonic"
	extism "github.com/extism/go-sdk"
	"github.com/gin-gonic/gin"
	"github.com/tetratelabs/wazero"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type PluginData struct {
	Plugin string `gorm:"primaryKey"`
	Key    string `gorm:"primaryKey"`
	Value  []byte `gorm:"not null"`
}

func (PluginData) TableName() string { return "plugin_data" }

type route struct {
	Method        string `json:"method"`
	Path          string `json:"path"`
	Export        string `json:"export"`
	Authenticated bool   `json:"authenticated"`
}
type instance struct {
	name     string
	module   *extism.Plugin
	auth     *auth.Service
	routes   []route
	deps     []string
	entries  []auth.Entry
	applying bool
	mu       sync.Mutex
}
type routeKey struct{}
type dbKey struct{}
type Host struct {
	Close func()
	local *instance
}

func Load(ctx context.Context, cfg settings.Config, svc *auth.Service, v1 *gin.RouterGroup) (*Host, error) {
	var loaded []*instance
	closeAll := func() {
		for _, p := range loaded {
			p.module.Close(context.Background())
		}
	}
	host := &Host{Close: closeAll}
	names := make([]string, 0, len(cfg.Plugins))
	for n := range cfg.Plugins {
		if !strings.HasPrefix(n, "~") {
			names = append(names, n)
		}
	}
	slices.Sort(names)
	for _, n := range names {
		opts := cfg.Plugins[n]
		if n == "auth-oidc" {
			issuer, _ := opts.Config["issuer"].(string)
			u, err := url.Parse(issuer)
			if err != nil || u.Hostname() == "" {
				closeAll()
				return nil, errors.New("auth-oidc requires an issuer URL")
			}
			opts.AllowedHosts = append(slices.Clone(opts.AllowedHosts), u.Hostname())
		}
		config, e := sonic.MarshalString(opts.Config)
		if e != nil {
			closeAll()
			return nil, e
		}
		p := &instance{name: n, auth: svc, applying: true}
		manifest := extism.Manifest{Wasm: []extism.Wasm{extism.WasmFile{Path: filepath.Join(cfg.PluginDir, n+".wasm")}}, Config: map[string]string{"config": config}, AllowedHosts: opts.AllowedHosts}
		p.module, e = extism.NewPlugin(ctx, manifest, extism.PluginConfig{EnableWasi: true, ModuleConfig: wazero.NewModuleConfig().WithRandSource(rand.Reader).WithSysWalltime()}, p.functions())
		if e != nil {
			closeAll()
			return nil, fmt.Errorf("load %s: %w", n, e)
		}
		loaded = append(loaded, p)
		if n == "auth-local" {
			host.local = p
		}
		_, e = p.call(ctx, "apply", nil)
		p.applying = false
		if e != nil {
			closeAll()
			return nil, e
		}
	}
	for _, p := range loaded {
		for _, dep := range p.deps {
			if dep != "store" && dep != "auth" {
				closeAll()
				return nil, fmt.Errorf("plugin %s requires unknown service %q", p.name, dep)
			}
		}
		register := map[string]bool{}
		for _, e := range p.entries {
			register[e.RegisterURL] = e.RegisterURL != ""
		}
		for _, r := range p.routes {
			path := "/plugins/" + p.name + r.Path
			if register[api.Prefix+path] {
				v1.Handle(r.Method, path, svc.RequireSetupDone, p.handler(r))
			} else if p.name == "auth-local" && r.Export == "create_user" {
				v1.Handle(r.Method, path, svc.Require, auth.RequireAccountAdmin, p.handler(r))
			} else if r.Authenticated {
				v1.Handle(r.Method, path, svc.Require, p.handler(r))
			} else {
				v1.Handle(r.Method, path, p.handler(r))
			}
		}
		svc.Entries = append(svc.Entries, p.entries...)
	}
	return host, nil
}

// Prepare the same credential the local plugin uses for its login route.
func (h *Host) LocalCredential(ctx context.Context, email, password string) (PluginData, error) {
	if h.local == nil {
		return PluginData{}, errors.New("auth-local is required to create the administrator")
	}
	hash, err := h.local.call(ctx, "hash_password", []byte(password))
	return PluginData{Plugin: "auth-local", Key: "user:" + email, Value: hash}, err
}
func (p *instance) call(ctx context.Context, name string, input []byte) ([]byte, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.name == "auth-local" && name == "create_user" {
		var out []byte
		err := p.auth.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			var err error
			out, err = p.callModule(context.WithValue(ctx, dbKey{}, tx), name, input)
			return err
		})
		return out, err
	}
	return p.callModule(ctx, name, input)
}
func (p *instance) callModule(ctx context.Context, name string, input []byte) ([]byte, error) {
	rc, out, e := p.module.CallWithContext(ctx, name, input)
	if e != nil {
		return nil, fmt.Errorf("plugin %s.%s: %w", p.name, name, e)
	}
	if rc != 0 {
		return nil, fmt.Errorf("plugin %s.%s returned %d", p.name, name, rc)
	}
	return slices.Clone(out), nil
}
func (p *instance) handler(r route) gin.HandlerFunc {
	return func(c *gin.Context) {
		b, e := io.ReadAll(c.Request.Body)
		if e != nil {
			api.Abort(c, e)
			return
		}
		headers := map[string]string{}
		for k := range c.Request.Header {
			headers[strings.ToLower(k)] = c.GetHeader(k)
		}
		headers["host"] = c.Request.Host
		if headers["x-forwarded-proto"] == "" {
			if c.Request.TLS != nil {
				headers["x-forwarded-proto"] = "https"
			} else {
				headers["x-forwarded-proto"] = "http"
			}
		}
		query := map[string]string{}
		for k := range c.Request.URL.Query() {
			query[k] = c.Query(k)
		}
		input, e := sonic.Marshal(gin.H{"method": c.Request.Method, "path": r.Path, "query": query, "headers": headers, "body": b})
		if e != nil {
			api.Abort(c, e)
			return
		}
		ctx := context.WithValue(c.Request.Context(), routeKey{}, c)
		out, e := p.call(ctx, r.Export, input)
		if e != nil {
			api.Abort(c, e)
			return
		}
		var resp struct {
			Status  int
			Headers map[string]string
			Body    []byte
		}
		if e = sonic.Unmarshal(out, &resp); e != nil {
			api.Abort(c, e)
			return
		}
		if resp.Status < 200 || resp.Status > 599 {
			api.Abort(c, errors.New("invalid plugin response status"))
			return
		}
		for k, v := range resp.Headers {
			c.Writer.Header().Add(k, v)
		}
		c.Status(resp.Status)
		_, _ = c.Writer.Write(resp.Body)
	}
}
func (p *instance) functions() []extism.HostFunction {
	var fs []extism.HostFunction
	for _, name := range []string{"ctx_inject", "ctx_route", "ctx_login_entry", "store_get", "store_put", "store_delete", "auth_sign_in", "auth_current", "auth_create_author"} {
		var results []extism.ValueType
		if name == "store_get" || name == "auth_sign_in" || name == "auth_current" {
			results = []extism.ValueType{extism.ValueTypePTR}
		}
		fn := func(ctx context.Context, vm *extism.CurrentPlugin, stack []uint64) {
			in, e := vm.ReadBytes(stack[0])
			if e != nil {
				panic(e)
			}
			out, e := p.invoke(ctx, name, in)
			if e != nil {
				panic(e)
			} // A host error traps this Wasm call and reaches the HTTP or startup caller.
			if len(results) > 0 {
				b, e := sonic.Marshal(out)
				if e != nil {
					panic(e)
				}
				stack[0], e = vm.WriteBytes(b)
				if e != nil {
					panic(e)
				}
			}
		}
		fs = append(fs, extism.NewHostFunctionWithStack(name, fn, []extism.ValueType{extism.ValueTypePTR}, results))
	}
	return fs
}
func (p *instance) invoke(ctx context.Context, name string, in []byte) (any, error) {
	if strings.HasPrefix(name, "ctx_") && !p.applying {
		return nil, errors.New("plugin registration outside apply")
	}
	db, transactional := ctx.Value(dbKey{}).(*gorm.DB)
	if !transactional {
		db = p.auth.DB.WithContext(ctx)
	}
	switch name {
	case "ctx_inject":
		return nil, sonic.Unmarshal(in, &p.deps)
	case "ctx_route":
		var r route
		if e := sonic.Unmarshal(in, &r); e != nil {
			return nil, e
		}
		if !strings.HasPrefix(r.Path, "/") || r.Method == "" || !p.module.FunctionExists(r.Export) {
			return nil, errors.New("invalid plugin route or export")
		}
		for _, old := range p.routes {
			if old.Method == r.Method && old.Path == r.Path {
				return nil, errors.New("duplicate plugin route")
			}
		}
		p.routes = append(p.routes, r)
		return nil, nil
	case "ctx_login_entry":
		var entry struct{ ID, Label, Kind, Path, RegisterPath, PasswordPath, CreatePath string }
		if e := sonic.Unmarshal(in, &entry); e != nil {
			return nil, e
		}
		if entry.ID == "" || entry.Label == "" || !strings.HasPrefix(entry.Path, "/") || (entry.Kind != "password" && entry.Kind != "redirect") {
			return nil, errors.New("invalid login entry")
		}
		base := api.Prefix + "/plugins/" + p.name
		login := auth.Entry{Plugin: p.name, ID: entry.ID, Label: entry.Label, Kind: entry.Kind, URL: base + entry.Path}
		for _, item := range []struct {
			path string
			url  *string
		}{{entry.RegisterPath, &login.RegisterURL}, {entry.PasswordPath, &login.PasswordURL}, {entry.CreatePath, &login.CreateURL}} {
			if item.path == "" {
				continue
			}
			if !strings.HasPrefix(item.path, "/") {
				return nil, errors.New("invalid login entry path")
			}
			*item.url = base + item.path
		}
		p.entries = append(p.entries, login)
		return nil, nil
	case "auth_current":
		c, ok := ctx.Value(routeKey{}).(*gin.Context)
		if !ok {
			return nil, errors.New("auth_current requires a request")
		}
		author := auth.Current(c)
		identities, err := p.auth.Identities(ctx, author.ID)
		return gin.H{"authorId": author.ID, "identities": identities}, err
	case "auth_sign_in":
		c, ok := ctx.Value(routeKey{}).(*gin.Context)
		if !ok {
			return nil, errors.New("auth_sign_in requires a request")
		}
		var v struct{ Provider, Subject, Name, Email string }
		if e := sonic.Unmarshal(in, &v); e != nil {
			return nil, e
		}
		id, e := p.auth.SignIn(ctx, c, v.Provider, v.Subject, v.Name, v.Email)
		return map[string]uint64{"authorId": id}, e
	case "auth_create_author":
		var v struct{ Provider, Subject, Name, Email string }
		if err := sonic.Unmarshal(in, &v); err != nil {
			return nil, err
		}
		if !transactional {
			return nil, errors.New("auth_create_author requires an account transaction")
		}
		_, err := auth.CreateAuthor(db, v.Provider, v.Subject, v.Name, v.Email, false)
		return nil, err
	}
	var item struct {
		Key   string
		Value []byte
	}
	if e := sonic.Unmarshal(in, &item); e != nil {
		return nil, e
	}
	q := db.Where("plugin = ? AND key = ?", p.name, item.Key)
	switch name {
	case "store_get":
		var row PluginData
		result := q.Limit(1).Find(&row)
		return map[string][]byte{"value": row.Value}, result.Error
	case "store_put":
		return nil, db.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "plugin"}, {Name: "key"}}, DoUpdates: clause.AssignmentColumns([]string{"value"})}).Create(&PluginData{p.name, item.Key, item.Value}).Error
	case "store_delete":
		return nil, q.Delete(&PluginData{}).Error
	}
	return nil, errors.New("unknown host function")
}
