// Package skills stores the slash commands authors write for themselves or for a project.
package skills

import (
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/auth"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// Skill is a reusable prompt. A project skill is shared by everyone in the project; an
// account skill follows its author into every project. A project skill wins over an
// account skill of the same name, and both win over built-in commands and Agent skills.
type Skill struct {
	ID          uint64    `json:"id" gorm:"primaryKey"`
	Scope       string    `json:"scope" gorm:"not null"`
	ProjectID   *uint64   `json:"-" gorm:"index"`
	AuthorID    uint64    `json:"-" gorm:"not null;index"`
	Name        string    `json:"name" gorm:"not null"`
	Description string    `json:"description" gorm:"not null"`
	Prompt      string    `json:"prompt" gorm:"not null"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

var namePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,31}$`)

var (
	badName      = api.Problem{Status: http.StatusBadRequest, Message: "Skill 名称只能用小写字母、数字和连字符，最长 32 个字符。"}
	badScope     = api.Problem{Status: http.StatusBadRequest, Message: "请选择「本项目」或「我的账号」。"}
	needPrompt   = api.Problem{Status: http.StatusBadRequest, Message: "Skill 的提示词不能为空。"}
	duplicate    = api.Problem{Status: http.StatusConflict, Message: "这个范围里已经有同名的 Skill。"}
	missingSkill = api.Problem{Status: http.StatusNotFound, Message: "未找到该 Skill。"}
)

type input struct {
	Scope       string `json:"scope"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Prompt      string `json:"prompt"`
}

type service struct{ db *gorm.DB }

// Register mounts the skill API on a project route group that has already resolved the project.
func Register(project *gin.RouterGroup, db *gorm.DB) {
	s := service{db}
	project.GET("/skills", s.list)
	project.POST("/skills", s.create)
	project.PUT("/skills/:skillId", s.update)
	project.DELETE("/skills/:skillId", s.remove)
}

func projectID(c *gin.Context) uint64 { return c.MustGet("projectID").(uint64) }

// visible selects the project's skills and the current author's account skills.
func (s service) visible(c *gin.Context) *gorm.DB {
	return s.db.WithContext(c.Request.Context()).Where("(scope = 'project' AND project_id = ?) OR (scope = 'account' AND author_id = ?)", projectID(c), auth.Current(c).ID)
}

func (s service) list(c *gin.Context) {
	out := []Skill{}
	if err := s.visible(c).Order("name").Find(&out).Error; err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusOK, out)
}

func (s service) read(c *gin.Context, skill *Skill) bool {
	var in input
	if !api.ReadJSON(c, &in) {
		return false
	}
	in.Name, in.Description, in.Prompt = strings.TrimSpace(in.Name), strings.TrimSpace(in.Description), strings.TrimSpace(in.Prompt)
	switch {
	case !namePattern.MatchString(in.Name):
		api.Abort(c, badName)
	case in.Scope != "project" && in.Scope != "account":
		api.Abort(c, badScope)
	case in.Prompt == "":
		api.Abort(c, needPrompt)
	default:
		skill.Scope, skill.Name, skill.Description, skill.Prompt = in.Scope, in.Name, in.Description, in.Prompt
		skill.ProjectID = nil
		if in.Scope == "project" {
			id := projectID(c)
			skill.ProjectID = &id
		} else {
			skill.AuthorID = auth.Current(c).ID
		}
		return true
	}
	return false
}

func (s service) save(c *gin.Context, skill *Skill, status int) {
	var count int64
	q := s.db.WithContext(c.Request.Context()).Model(&Skill{}).Where("name = ? AND scope = ? AND id <> ?", skill.Name, skill.Scope, skill.ID)
	if skill.Scope == "project" {
		q = q.Where("project_id = ?", *skill.ProjectID)
	} else {
		q = q.Where("author_id = ?", skill.AuthorID)
	}
	if err := q.Count(&count).Error; err != nil {
		api.Abort(c, err)
		return
	}
	if count > 0 {
		api.Abort(c, duplicate)
		return
	}
	if err := s.db.WithContext(c.Request.Context()).Save(skill).Error; err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, status, skill)
}

func (s service) create(c *gin.Context) {
	skill := Skill{AuthorID: auth.Current(c).ID}
	if s.read(c, &skill) {
		s.save(c, &skill, http.StatusCreated)
	}
}

// find loads a skill the author may change: one of this project's, or one of their own.
func (s service) find(c *gin.Context, skill *Skill) bool {
	id, err := strconv.ParseUint(c.Param("skillId"), 10, 64)
	if err != nil {
		api.Abort(c, missingSkill)
		return false
	}
	err = s.visible(c).Take(skill, "id = ?", id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		api.Abort(c, missingSkill)
		return false
	}
	if err != nil {
		api.Abort(c, err)
		return false
	}
	return true
}

func (s service) update(c *gin.Context) {
	var skill Skill
	if s.find(c, &skill) && s.read(c, &skill) {
		s.save(c, &skill, http.StatusOK)
	}
}

func (s service) remove(c *gin.Context) {
	var skill Skill
	if !s.find(c, &skill) {
		return
	}
	if err := s.db.WithContext(c.Request.Context()).Delete(&skill).Error; err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusOK, skill)
}
