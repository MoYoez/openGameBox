package studio

import (
	"errors"
	"net/http"
	"reflect"
	"strconv"
	"strings"
	"sync"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/auth"
	"github.com/MoYoez/openGameBox/internal/buildinfo"
	"github.com/MoYoez/openGameBox/internal/collab"
	"github.com/MoYoez/openGameBox/internal/deploykey"
	"github.com/MoYoez/openGameBox/internal/plugin"
	"github.com/MoYoez/openGameBox/internal/runnerkey"
	"github.com/MoYoez/openGameBox/internal/secret"
	"github.com/MoYoez/openGameBox/internal/settings"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const setupKey = "setup"
const setupPending = "pending"
const setupAdminCreated = "admin-created"
const setupComplete = "completed"

var adminExists = api.Problem{Status: http.StatusConflict, Message: "实例管理员已经创建。"}
var adminRequired = api.Problem{Status: http.StatusForbidden, Message: "只有管理员可以修改实例设置。"}
var adminFieldsMissing = api.Problem{Status: http.StatusBadRequest, Message: "请填写管理员名称、邮箱和密码。"}

type setup struct {
	auth    *auth.Service
	plugins *plugin.Host
	rooms   *collab.Service
	tunnel  *tunnel
	master  []byte
	// box seals the SSH passwords of remote Agents before the settings are saved.
	box *secret.Box
	mu  sync.Mutex
	cfg settings.Config
}

func registerSetup(v1 *gin.RouterGroup, identity *auth.Service, plugins *plugin.Host, rooms *collab.Service, public *tunnel, cfg settings.Config, master []byte, box *secret.Box) (*setup, error) {
	s := &setup{auth: identity, plugins: plugins, rooms: rooms, tunnel: public, cfg: cfg, master: master, box: box}
	err := identity.DB.Transaction(func(tx *gorm.DB) error {
		state := settings.Setting{Name: setupKey, YAML: setupPending}
		insert := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&state)
		if insert.Error != nil || insert.RowsAffected == 0 {
			return insert.Error
		}
		var first auth.Author
		r := tx.Order("id").Limit(1).Find(&first)
		if r.Error != nil || r.RowsAffected == 0 {
			return r.Error
		}
		if err := tx.Model(&first).Update("admin", true).Error; err != nil {
			return err
		}
		return tx.Model(&state).Update("yaml", setupComplete).Error
	})
	if err != nil {
		return nil, err
	}
	var row settings.Setting
	if err := identity.DB.Take(&row, "name = ?", setupKey).Error; err != nil {
		return nil, err
	}
	identity.SetupDone.Store(row.YAML == setupComplete)
	v1.GET("/setup", s.read)
	v1.POST("/setup/admin", s.createAdmin)
	v1.POST("/harness-registrations", s.register)
	admin := v1.Group("/setup", identity.Require, func(c *gin.Context) {
		if !auth.Current(c).Admin {
			api.Abort(c, adminRequired)
			return
		}
		c.Next()
	})
	admin.PUT("", s.save)
	admin.POST("/tunnel", s.reconnect)
	admin.POST("/complete", s.complete)
	admin.POST("/deploy-key", s.deployKey)
	// Authors setting up a game's server read the public key the deploy key logs in with.
	v1.GET("/deploy-key", identity.Require, s.deployKey)
	admin.POST("/harness-tokens", s.newHarnessToken)
	admin.POST("/harnesses/:harnessId/gvisor", func(c *gin.Context) {
		if err := s.rooms.InstallGVisor(c.Param("harnessId")); err != nil {
			api.Abort(c, err)
			return
		}
		api.Success(c, http.StatusAccepted, nil)
	})
	return s, nil
}

func (s *setup) state(c *gin.Context, admin bool) {
	var row settings.Setting
	if err := s.auth.DB.WithContext(c.Request.Context()).Take(&row, "name = ?", setupKey).Error; err != nil {
		api.Abort(c, err)
		return
	}
	state := gin.H{
		"completed": row.YAML == setupComplete,
		"hasAdmin":  row.YAML == setupAdminCreated || row.YAML == setupComplete,
		"settings":  s.cfg.Choices(admin),
		"localCore": "http://127.0.0.1:" + strconv.Itoa(s.tunnel.port),
	}
	if admin {
		state["build"] = buildinfo.Current
	}
	api.Success(c, http.StatusOK, state)
}
func (s *setup) read(c *gin.Context) {
	a, err := s.auth.SessionAuthor(c)
	var p api.Problem
	if err != nil && !(errors.As(err, &p) && p.Status == http.StatusUnauthorized) {
		api.Abort(c, err)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state(c, a.Admin)
}
func (s *setup) createAdmin(c *gin.Context) {
	var input struct{ Name, Email, Password string }
	if !api.ReadJSON(c, &input) {
		return
	}
	input.Name = strings.TrimSpace(input.Name)
	email, valid := auth.NormalizeEmail(input.Email)
	s.mu.Lock()
	defer s.mu.Unlock()
	db := s.auth.DB.WithContext(c.Request.Context())
	var row settings.Setting
	if err := db.Take(&row, "name = ?", setupKey).Error; err != nil {
		api.Abort(c, err)
		return
	}
	if row.YAML != setupPending {
		api.Abort(c, adminExists)
		return
	}
	if input.Name == "" || input.Password == "" {
		api.Abort(c, adminFieldsMissing)
		return
	}
	if !valid {
		api.Abort(c, auth.EmailInvalid)
		return
	}
	credential, err := s.plugins.LocalCredential(c.Request.Context(), email, input.Password)
	if err != nil {
		api.Abort(c, err)
		return
	}
	var author auth.Author
	var token string
	err = db.Transaction(func(tx *gorm.DB) error {
		r := tx.Model(&row).Where("yaml = ?", setupPending).Update("yaml", setupAdminCreated)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return adminExists
		}
		r = tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&credential)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return auth.EmailTaken
		}
		var err error
		author, err = auth.CreateAuthor(tx, "local", email, input.Name, email, true)
		if err != nil {
			return err
		}
		token, err = auth.NewSession(tx, author.ID)
		return err
	})
	if err != nil {
		api.Abort(c, err)
		return
	}
	auth.SetSession(c, token)
	api.Success(c, http.StatusCreated, auth.ProfileOf(author, []auth.IdentityRef{{Provider: "local", Subject: email}}))
}

// reconnect starts the configured public link again after it stopped running.
func (s *setup) reconnect(c *gin.Context) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cfg.Tunnel == nil {
		api.Abort(c, tunnelMissing)
		return
	}
	if err := s.tunnel.apply(s.cfg.Tunnel); err != nil {
		api.Abort(c, api.Problem{Status: http.StatusBadGateway, Message: "公开链接没能启动：" + err.Error()})
		return
	}
	api.Success(c, http.StatusAccepted, nil)
}
func (s *setup) save(c *gin.Context) {
	var input settings.Choices
	if !api.ReadJSON(c, &input) {
		return
	}
	for _, h := range input.Harnesses {
		for _, a := range h.Agents {
			s.box.SealRemote(a.Remote)
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	previous := s.cfg.Tunnel
	var cfg settings.Config
	// A changed public link takes effect at once. One that does not start leaves the settings as they
	// were, and the previous link running.
	err := s.auth.DB.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		var err error
		if cfg, err = settings.SaveChoices(tx, s.cfg, input); err != nil {
			return err
		}
		ids := make([]string, len(cfg.Harnesses))
		for i, h := range cfg.Harnesses {
			ids[i] = h.ID
		}
		// A Harness taken out of the settings has to register again to come back.
		if err = runnerkey.Prune(tx, ids); err != nil {
			return err
		}
		if reflect.DeepEqual(previous, cfg.Tunnel) {
			return nil
		}
		if err = s.tunnel.apply(cfg.Tunnel); err != nil {
			return errors.Join(api.Problem{Status: http.StatusBadGateway, Message: "公开链接没能启动，设置没有保存：" + err.Error()}, s.tunnel.apply(previous))
		}
		return nil
	})
	if err != nil {
		api.Abort(c, err)
		return
	}
	s.cfg = cfg
	s.rooms.SetHarnesses(cfg.Harnesses, c.Query("probe") == "1")
	s.state(c, true)
}

// The private key stays on the core and reaches only Harnesses with remote Agents.
func (s *setup) deployKey(c *gin.Context) {
	s.mu.Lock()
	defer s.mu.Unlock()
	public, created, err := deploykey.Public(s.auth.DataDir)
	if err != nil {
		api.Abort(c, err)
		return
	}
	if created {
		s.rooms.DeployKeyCreated()
	}
	api.Success(c, http.StatusOK, gin.H{"publicKey": public})
}
func (s *setup) complete(c *gin.Context) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.auth.DB.WithContext(c.Request.Context()).Model(&settings.Setting{}).Where("name = ?", setupKey).Update("yaml", setupComplete).Error; err != nil {
		api.Abort(c, err)
		return
	}
	s.auth.SetupDone.Store(true)
	s.state(c, true)
}
