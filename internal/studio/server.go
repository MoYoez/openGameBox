package studio

import (
	"context"
	"log"
	"net/url"
	"sync/atomic"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/auth"
	"github.com/MoYoez/openGameBox/internal/collab"
	"github.com/MoYoez/openGameBox/internal/database"
	"github.com/MoYoez/openGameBox/internal/plugin"
	"github.com/MoYoez/openGameBox/internal/projects"
	"github.com/MoYoez/openGameBox/internal/repo"
	"github.com/MoYoez/openGameBox/internal/settings"
	"github.com/MoYoez/openGameBox/internal/skills"
	"github.com/MoYoez/openGameBox/web"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

var tunnelMissing = api.Problem{Status: 404, Message: "未配置试玩隧道。"}
var tunnelStarting = api.Problem{Status: 503, Message: "公开链接正在建立。"}

func Run(ctx context.Context, databaseURL string) error {
	db, err := database.Open(databaseURL)
	if err != nil {
		return err
	}
	if err := db.AutoMigrate(&projects.Project{}, &projects.Conversation{}, &settings.Setting{}, &auth.Author{}, &auth.Identity{}, &auth.Session{}, &plugin.PluginData{}, &collab.Message{}, &collab.Task{}, &collab.Terminal{}, &skills.Skill{}, &projects.Member{}, &projects.ShareLink{}, &projects.Publication{}, &projects.Org{}, &projects.OrgMember{}); err != nil {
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
	cfg, err := settings.Load(db)
	if err != nil {
		return err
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
	var publicURL atomic.Pointer[url.URL]
	if cfg.Tunnel != nil {
		fixed := cfg.Tunnel.PublicURL
		if cfg.Tunnel.Domain != "" {
			fixed = "https://" + cfg.Tunnel.Domain
		}
		if fixed != "" {
			address, err := url.Parse(fixed)
			if err != nil {
				return err
			}
			publicURL.Store(address)
		}
		router.Use(publicMachineRoutes(&publicURL, identity))
	}
	plugins, err := plugin.Load(ctx, cfg, identity, v1)
	if err != nil {
		return err
	}
	defer plugins.Close()
	identity.Register(v1)
	session := v1.Group("", identity.Require)
	session.GET("/tunnel", func(c *gin.Context) {
		if cfg.Tunnel == nil {
			api.Abort(c, tunnelMissing)
			return
		}
		address := publicURL.Load()
		if address == nil {
			api.Abort(c, tunnelStarting)
			return
		}
		api.Success(c, 200, gin.H{"publicUrl": address.String()})
	})
	rooms := collab.New(db, repos, cfg.Harnesses, cfg.CompactAfter)
	if err = registerSetup(v1, identity, plugins, rooms, cfg); err != nil {
		return err
	}
	if err = rooms.Recover(); err != nil {
		return err
	}
	project := projects.RegisterRoutes(v1.Group("/projects", identity.Optional), session.Group("/templates"), v1.Group("/shares", identity.Optional), session.Group("/orgs"), router.Group("/play", identity.Optional), router.Group("/p"), db, repos, rooms.ProjectUpdated)
	rooms.Register(router, session, project)
	skills.Register(project, db)
	if err = repos.Register(router); err != nil {
		return err
	}
	if err := web.RegisterRoutes(router); err != nil {
		return err
	}
	log.Printf("openGameBox listening on %s (%s)", cfg.Listen, db.Dialector.Name())
	return serve(ctx, cfg, router, &publicURL)
}
