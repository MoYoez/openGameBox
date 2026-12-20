package studio

import (
	"crypto/rand"
	"errors"
	"net/http"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/auth"
	"github.com/MoYoez/openGameBox/internal/projects"
	"github.com/MoYoez/openGameBox/internal/runnerkey"
	"github.com/MoYoez/openGameBox/internal/settings"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// HarnessToken lets one run of opengamebox-runner register add a runner without an admin session.
type HarnessToken struct {
	Token string `gorm:"primaryKey"`
	// CreatedBy is the author who asked for it, 0 for the studio's own runner.
	CreatedBy uint64 `gorm:"not null"`
	// ScopeKind and ScopeID are the scope a new runner registered with the token gets; empty serves everyone.
	ScopeKind string
	ScopeID   uint64
	CreatedAt time.Time
}

var tokenInvalid = api.Problem{Status: http.StatusUnauthorized, Message: "注册令牌无效或已经用过。"}
var registrationInvalid = api.Problem{Status: http.StatusBadRequest, Message: "Harness 需要 ID（小写字母、数字和连字符）和名称，Agent 预设必须有效且不重复。"}
var noPreset = api.Problem{Status: http.StatusBadRequest, Message: "新 runner 没有检测到 Agent。请先在这台机器上安装 Agent，并确认 runner 能从 PATH 找到它。"}
var runnerTaken = api.Problem{Status: http.StatusConflict, Message: "这个 Harness ID 已经注册了 runner。"}
var scopeMismatch = api.Problem{Status: http.StatusForbidden, Message: "这个 Harness 属于另一个范围，不能用这个令牌注册。"}
var orgAdminOnly = api.Problem{Status: http.StatusForbidden, Message: "只有组织管理员可以给组织注册 runner。"}

var harnessID = regexp.MustCompile(`^[a-z0-9-]+$`)

// newHarnessToken issues a one-time registration token; scope is nil for a runner that serves everyone.
func newHarnessToken(db *gorm.DB, author uint64, scope *settings.HarnessScope) (string, error) {
	t := HarnessToken{Token: rand.Text(), CreatedBy: author}
	if scope != nil {
		t.ScopeKind, t.ScopeID = scope.Kind, scope.ID
	}
	return t.Token, db.Create(&t).Error
}

// scopedToken issues a token for a runner limited to the scope kind: the author's own, an org the
// author administers, or a project the author administers.
func (s *setup) scopedToken(kind string) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := s.auth.DB.WithContext(c.Request.Context())
		author := auth.Current(c)
		scope := settings.HarnessScope{Kind: kind, ID: author.ID}
		switch kind {
		case settings.ScopeOrg:
			org, err := strconv.ParseUint(c.Param("orgId"), 10, 64)
			if err != nil {
				api.Abort(c, err)
				return
			}
			role, err := projects.OrgRole(c, db, org)
			if err != nil {
				api.Abort(c, err)
				return
			}
			if role != projects.RoleAdmin {
				api.Abort(c, orgAdminOnly)
				return
			}
			scope.ID = org
		case settings.ScopeProject:
			if !projects.RequireRole(c, projects.RoleAdmin) {
				return
			}
			scope.ID = c.GetUint64("projectID")
		}
		token, err := newHarnessToken(db, author.ID, &scope)
		if err != nil {
			api.Abort(c, err)
			return
		}
		api.Success(c, http.StatusCreated, gin.H{"token": token})
	}
}

func (s *setup) newHarnessToken(c *gin.Context) {
	token, err := newHarnessToken(s.auth.DB.WithContext(c.Request.Context()), auth.Current(c).ID, nil)
	if err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusCreated, gin.H{"token": token})
}

// register uses up a token to give a runner its long-term key. A new ID is added to the settings with
// the Agent presets the runner found; an ID already in the settings keeps its Agents and only gets
// its key, which is how Harnesses from before registration join.
func (s *setup) register(c *gin.Context) {
	var input struct {
		Token, ID, Name string
		Agents          []string
	}
	if !api.ReadJSON(c, &input) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	at := slices.IndexFunc(s.cfg.Harnesses, func(h settings.HarnessConfig) bool { return h.ID == input.ID })
	existing := at >= 0
	h := settings.HarnessConfig{ID: input.ID, Name: strings.TrimSpace(input.Name), Agents: []settings.AgentConfig{}}
	if !existing && len(input.Agents) == 0 {
		api.Abort(c, noPreset)
		return
	}
	valid := harnessID.MatchString(h.ID) && h.Name != ""
	for _, preset := range input.Agents {
		a, ok := settings.PresetAgent(preset)
		valid = valid && ok && !slices.ContainsFunc(h.Agents, func(added settings.AgentConfig) bool { return added.ID == a.ID })
		h.Agents = append(h.Agents, a)
	}
	if !valid {
		api.Abort(c, registrationInvalid)
		return
	}
	key := runnerkey.New()
	sealed, err := runnerkey.Seal(s.master, key, h.ID)
	if err != nil {
		api.Abort(c, err)
		return
	}
	cfg := s.cfg
	err = s.auth.DB.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		var token HarnessToken
		if err := tx.Take(&token, "token = ?", input.Token).Error; errors.Is(err, gorm.ErrRecordNotFound) {
			return tokenInvalid
		} else if err != nil {
			return err
		}
		if err := tx.Delete(&token).Error; err != nil {
			return err
		}
		if token.ScopeKind != "" {
			h.Scope = &settings.HarnessScope{Kind: token.ScopeKind, ID: token.ScopeID}
		}
		if existing && !reflect.DeepEqual(s.cfg.Harnesses[at].Scope, h.Scope) {
			return scopeMismatch
		}
		if err := tx.Take(&runnerkey.Key{}, "harness_id = ?", h.ID).Error; err == nil {
			return runnerTaken
		} else if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		if !existing {
			if cfg, err = settings.AddHarness(tx, s.cfg, h); err != nil {
				return err
			}
		}
		return tx.Create(&runnerkey.Key{HarnessID: h.ID, Sealed: sealed}).Error
	})
	if err != nil {
		api.Abort(c, err)
		return
	}
	s.cfg = cfg
	s.rooms.SetHarnesses(cfg.Harnesses, false)
	api.Success(c, http.StatusCreated, gin.H{"id": h.ID, "key": key})
}
