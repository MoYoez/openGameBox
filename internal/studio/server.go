package studio

import (
	"context"
	"fmt"
	"path/filepath"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/assets"
	"github.com/MoYoez/openGameBox/internal/auth"
	"github.com/MoYoez/openGameBox/internal/buildinfo"
	"github.com/MoYoez/openGameBox/internal/collab"
	"github.com/MoYoez/openGameBox/internal/database"
	"github.com/MoYoez/openGameBox/internal/plugin"
	"github.com/MoYoez/openGameBox/internal/projects"
	"github.com/MoYoez/openGameBox/internal/repo"
	"github.com/MoYoez/openGameBox/internal/runnerkey"
	"github.com/MoYoez/openGameBox/internal/secret"
	"github.com/MoYoez/openGameBox/internal/settings"
	"github.com/MoYoez/openGameBox/internal/skills"
	"github.com/MoYoez/openGameBox/web"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

var tunnelMissing = api.Problem{Status: 404, Message: "未配置试玩隧道。"}
var tunnelStarting = api.Problem{Status: 503, Message: "公开链接正在建立。"}

// Options start a studio. A server keeps its address and directories in the studio settings. The
// desktop app sets Local to the port the user chose and its user data and install directories,
// which replace them at every start.
type Options struct {
	DatabaseURL string
	Seed        string
	Local       *Local
	// Listening is called with the address once the studio accepts connections.
	Listening func(addr string)
	// RunnerWorkDir is where the studio's own runner works; empty means {dataDir}/runner.
	RunnerWorkDir string
}

type Local struct {
	Listen, Data, Plugins, Templates string
}

func Run(ctx context.Context, opts Options) error {
	buildinfo.Print("Studio")
	db, err := database.Open(opts.DatabaseURL)
	if err != nil {
		return err
	}
	if err := db.AutoMigrate(&projects.Project{}, &projects.Conversation{}, &settings.Setting{}, &auth.Author{}, &auth.Identity{}, &auth.Session{}, &plugin.PluginData{}, &collab.Message{}, &collab.Task{}, &collab.Terminal{}, &skills.Skill{}, &projects.Member{}, &projects.ShareLink{}, &projects.Publication{}, &projects.Org{}, &projects.OrgMember{}, &HarnessToken{}, &runnerkey.Key{}, &assets.Asset{}, &collab.ConversationShare{}); err != nil {
		return err
	}
	if err := projects.AdoptExisting(db); err != nil {
		return err
	}
	if err = db.Model(&projects.Project{}).Where("updated_at IS NULL").UpdateColumn("updated_at", gorm.Expr("created_at")).Error; err != nil {
		return err
	}
	if err = db.Model(&collab.Message{}).Where("mode IS NULL AND reply_to_id IS NULL AND event IS NULL").UpdateColumn("mode", gorm.Expr("CASE WHEN target IS NULL OR target = 'null' THEN 'plan' ELSE 'execute' END")).Error; err != nil {
		return err
	}
	if err = auth.MigrateUUID(db); err != nil {
		return err
	}
	if err = auth.MigrateLocal(db); err != nil {
		return err
	}
	cfg, err := settings.Load(db, opts.Seed)
	if err != nil {
		return err
	}
	if l := opts.Local; l != nil {
		cfg.Listen, cfg.DataDir, cfg.PluginDir, cfg.ProjectTemplate = l.Listen, l.Data, l.Plugins, l.Templates
	}

	router := gin.New()
	v1 := api.Register(router)
	repos, err := repo.New(cfg.DataDir, cfg.ProjectTemplate)
	if err != nil {
		return err
	}
	var ids []uint64
	if err = db.Model(&projects.Project{}).Pluck("id", &ids).Error; err != nil {
		return err
	}
	for _, id := range ids {
		if err = repos.Ensure(ctx, id); err != nil {
			return err
		}
	}
	identity := &auth.Service{DB: db, DataDir: repos.Dir, Entries: []auth.Entry{}}
	public := newTunnel()
	plugins, err := plugin.Load(ctx, cfg, identity, v1)
	if err != nil {
		return err
	}
	defer plugins.Close()
	identity.Register(v1)
	session := v1.Group("", identity.Require)
	session.GET("/tunnel", func(c *gin.Context) {
		if !public.configured() {
			api.Abort(c, tunnelMissing)
			return
		}
		if reason := public.broken.Load(); reason != nil {
			api.Abort(c, api.Problem{Status: 502, Message: "公开链接没有运行：" + *reason})
			return
		}
		address := public.public.Load()
		if address == nil {
			api.Abort(c, tunnelStarting)
			return
		}
		api.Success(c, 200, gin.H{"publicUrl": address.String()})
	})
	master, err := runnerkey.Master(repos.Dir)
	if err != nil {
		return err
	}
	box, err := secret.Load(repos.Dir)
	if err != nil {
		return err
	}
	rooms := collab.New(db, repos, cfg.Harnesses, cfg.CompactAfter, master, box)
	setupState, err := registerSetup(v1, identity, plugins, rooms, public, cfg, master, box)
	if err != nil {
		return err
	}
	router.Use(setupState.publicMachineRoutes)
	if err = rooms.Recover(); err != nil {
		return err
	}
	project := projects.RegisterRoutes(v1.Group("/projects", identity.Optional), session.Group("/templates"), v1.Group("/shares", identity.Optional), session.Group("/orgs"), router.Group("/play", identity.Optional), router.Group("/p"), db, repos, box, rooms.ProjectUpdated)
	rooms.Register(router, session, project)
	skills.Register(project, db)
	if err = assets.Register(v1, project, db, repos); err != nil {
		return err
	}
	session.POST("/me/harness-tokens", setupState.scopedToken(settings.ScopePersonal))
	session.POST("/orgs/:orgId/harness-tokens", setupState.scopedToken(settings.ScopeOrg))
	project.POST("/harness-tokens", setupState.scopedToken(settings.ScopeProject))
	if err = repos.Register(router); err != nil {
		return err
	}
	if err := web.RegisterRoutes(router); err != nil {
		return err
	}
	workDir := opts.RunnerWorkDir
	if workDir == "" {
		workDir = filepath.Join(repos.Dir, "runner")
	}
	runner := make(chan error, 1)
	listening := func(addr string) {
		opts.Listening(addr)
		if cfg.LocalRunner != "" {
			go func() {
				runner <- fmt.Errorf("服务器自带的 runner 停止了：%w", runLocal(ctx, db, cfg, repos.Dir, workDir, addr))
			}()
		}
	}
	return serve(ctx, cfg, router, public, listening, runner)
}
