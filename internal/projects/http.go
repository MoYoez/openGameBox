package projects

import (
	"errors"
	"fmt"
	"github.com/MoYoez/openGameBox/internal/auth"
	"net/http"
	"strconv"
	"strings"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/attach"
	"github.com/MoYoez/openGameBox/internal/repo"
	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type handler struct {
	db      *gorm.DB
	repos   *repo.Store
	updated func(Detail)
}

var (
	missingName      = api.Problem{Status: http.StatusBadRequest, Message: "游戏名称不能为空。"}
	nothingToChange  = api.Problem{Status: http.StatusBadRequest, Message: "请求里没有要修改的内容。"}
	invalidID        = api.Problem{Status: http.StatusBadRequest, Message: "游戏编号必须是正整数。"}
	notFound         = api.Problem{Status: http.StatusNotFound, Message: "未找到该游戏。"}
	templateNotFound = api.Problem{Status: http.StatusNotFound, Message: "没有这个模板。"}
)

func RegisterRoutes(routes, templates, shares, orgs, play, published *gin.RouterGroup, db *gorm.DB, repos *repo.Store, updated func(Detail)) *gin.RouterGroup {
	h := handler{db: db, repos: repos, updated: updated}
	routes.GET("", h.list)
	templates.GET("", func(c *gin.Context) { api.Success(c, http.StatusOK, repos.Templates) })
	templates.GET("/:id/preview", func(c *gin.Context) {
		preview, ok := repos.TemplatePreview(c.Param("id"))
		if !ok {
			api.Abort(c, templateNotFound)
			return
		}
		c.File(preview)
	})
	routes.POST("", h.create)
	project := routes.Group("/:id", h.load)
	project.GET("", h.get)
	project.PATCH("", h.rename)
	project.GET("/access", h.access)
	project.PUT("/members/:authorId", h.setMember)
	project.DELETE("/members/:authorId", h.removeMember)
	project.POST("/shares", h.createLink)
	project.DELETE("/shares/:token", h.removeLink)
	shares.POST("/:token", h.openLink)
	project.GET("/publications", h.listPublications)
	project.POST("/publications", h.createPublication)
	project.PUT("/publications/:token", h.updatePublication)
	project.DELETE("/publications/:token", h.removePublication)
	play.GET("/:id/:version/*file", h.load, h.play)
	published.GET("/:token/*file", h.published)
	project.PUT("/org", h.setProjectOrg)
	h.registerOrgs(orgs)
	return project
}

func (h handler) list(c *gin.Context) {
	author, signedIn := auth.SignedIn(c)
	if !signedIn {
		api.Abort(c, signInRequired)
		return
	}
	var projects []Project
	q := h.db.WithContext(c.Request.Context()).Order("updated_at DESC, id DESC")
	if !author.Admin {
		q = q.Where("id IN (?) OR org_id IN (?)", h.db.Model(&Member{}).Select("project_id").Where("author_id = ?", author.ID),
			h.db.Model(&OrgMember{}).Select("org_id").Where("author_id = ?", author.ID))
	}
	if err := q.Find(&projects).Error; err != nil {
		api.InternalError(c, err)
		return
	}
	api.Success(c, http.StatusOK, projects)
}

func (h handler) create(c *gin.Context) {
	var input struct {
		Name        string         `json:"name"`
		Description string         `json:"description"`
		Template    string         `json:"template"`
		Attachments []attach.Input `json:"attachments"`
	}
	author, signedIn := auth.SignedIn(c)
	if !signedIn {
		api.Abort(c, signInRequired)
		return
	}
	if !api.ReadJSON(c, &input) {
		return
	}
	project := Project{Name: strings.TrimSpace(input.Name), Description: strings.TrimSpace(input.Description), Attachments: []wire.Attachment{}}
	if project.Name == "" {
		missingName.Send(c)
		return
	}
	ctx := c.Request.Context()
	var created bool
	var sha string
	var files []string
	err := h.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if e := tx.Create(&project).Error; e != nil {
			return e
		}
		if e := addOwner(tx, project.ID, author.ID); e != nil {
			return e
		}
		for i, in := range input.Attachments {
			a, e := storeAttachment(h.repos.Dir, project.ID, i+1, in, &files)
			if e != nil {
				return e
			}
			project.Attachments = append(project.Attachments, a)
		}
		if e := tx.Save(&project).Error; e != nil {
			return e
		}
		if e := tx.Create(&Conversation{ProjectID: project.ID}).Error; e != nil {
			return e
		}
		if e := h.repos.Create(ctx, project.ID, input.Template); e != nil {
			return e
		}
		created = true
		var e error
		sha, e = h.repos.Main(ctx, project.ID)
		return e
	})
	if err != nil {
		attach.Remove(files)
		if created {
			err = errors.Join(err, h.repos.Remove(project.ID))
		}
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusCreated, Detail{project, sha})
}

// A project starts with images, uploads and links. Skills and project files need a conversation.
func storeAttachment(dataDir string, project uint64, seq int, in attach.Input, files *[]string) (wire.Attachment, error) {
	switch in.Kind {
	case "image", "upload":
		return attach.File(dataDir, fmt.Sprintf("project-%d-%d", project, seq), fmt.Sprintf("%s/projects/%d/attachments", api.Prefix, project), in, files)
	case "link":
		return attach.Link(in)
	}
	return wire.Attachment{}, attach.Invalid
}

func (h handler) load(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 64)
	if err != nil || id == 0 {
		api.Abort(c, invalidID)
		return
	}
	var project Project
	err = h.db.WithContext(c.Request.Context()).First(&project, "id = ?", id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		api.Abort(c, notFound)
		return
	}
	if err != nil {
		api.Abort(c, err)
		return
	}
	role, err := h.role(c, project)
	if err != nil {
		api.Abort(c, err)
		return
	}
	c.Set("projectID", project.ID)
	c.Set("project", project)
	c.Set("role", role)
	// Reading takes any role; every change needs at least an editor.
	if c.Request.Method != http.MethodGet && !RequireRole(c, RoleEditor) {
		return
	}
	c.Next()
}

type Detail struct {
	Project
	CurrentVersionID string `json:"currentVersionId"`
}

func (h handler) get(c *gin.Context) {
	p := c.MustGet("project").(Project)
	sha, e := h.repos.Main(c.Request.Context(), p.ID)
	if e != nil {
		api.Abort(c, e)
		return
	}
	api.Success(c, http.StatusOK, Detail{p, sha})
}

// rename changes the fields the request carries: the project's name, or the folder its Harness works in.
func (h handler) rename(c *gin.Context) {
	var input struct {
		Name    *string `json:"name"`
		WorkDir *string `json:"workDir"`
	}
	if !api.ReadJSON(c, &input) {
		return
	}
	changes := map[string]any{}
	if input.Name != nil {
		name := strings.TrimSpace(*input.Name)
		if name == "" {
			api.Abort(c, missingName)
			return
		}
		changes["name"] = name
	}
	if input.WorkDir != nil {
		changes["work_dir"] = strings.TrimSpace(*input.WorkDir)
	}
	if len(changes) == 0 {
		api.Abort(c, nothingToChange)
		return
	}
	ctx := c.Request.Context()
	p := c.MustGet("project").(Project)
	sha, err := h.repos.Main(ctx, p.ID)
	if err != nil {
		api.Abort(c, err)
		return
	}
	db := h.db.WithContext(ctx)
	if err = db.Model(&p).Updates(changes).Error; err != nil {
		api.Abort(c, err)
		return
	}
	if err = db.Take(&p, p.ID).Error; err != nil {
		api.Abort(c, err)
		return
	}
	result := Detail{p, sha}
	h.updated(result)
	api.Success(c, http.StatusOK, result)
}
