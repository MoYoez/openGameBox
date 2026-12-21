package projects

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/auth"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// Org groups authors and projects. An org member's role applies to every project of the org;
// a project member's own role counts when it is higher.
type Org struct {
	ID        uint64    `json:"id" gorm:"primaryKey"`
	Name      string    `json:"name" gorm:"not null"`
	CreatedAt time.Time `json:"createdAt"`
}

type OrgMember struct {
	OrgID     uint64    `json:"-" gorm:"primaryKey"`
	AuthorID  uint64    `json:"-" gorm:"primaryKey"`
	Role      string    `json:"role" gorm:"not null"`
	CreatedAt time.Time `json:"createdAt"`
}

var (
	missingOrg     = api.Problem{Status: http.StatusNotFound, Message: "没有这个组织。"}
	orgNameMissing = api.Problem{Status: http.StatusBadRequest, Message: "组织名称不能为空。"}
	orgAdminOnly   = api.Problem{Status: http.StatusForbidden, Message: "只有组织管理员能管理这个组织。"}
	orgEditorOnly  = api.Problem{Status: http.StatusForbidden, Message: "要把项目放进组织，你需要是这个组织的编辑或管理员。"}
	lastOrgAdmin   = api.Problem{Status: http.StatusConflict, Message: "组织至少要有一位管理员。"}
)

type orgView struct {
	ID      uint64 `json:"id"`
	Name    string `json:"name"`
	Role    string `json:"role"`
	Members int64  `json:"members"`
}

// OrgRole is what the current author may do in an org; instance admins administer every org.
func OrgRole(c *gin.Context, db *gorm.DB, org uint64) (string, error) {
	author := auth.Current(c)
	if author.Admin {
		return RoleAdmin, nil
	}
	var m OrgMember
	err := db.Take(&m, "org_id = ? AND author_id = ?", org, author.ID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return "", nil
	}
	return m.Role, err
}

func (h handler) registerOrgs(orgs *gin.RouterGroup) {
	orgs.GET("", h.listOrgs)
	orgs.POST("", h.createOrg)
	org := orgs.Group("/:orgId", h.loadOrg)
	org.PATCH("", h.renameOrg)
	org.DELETE("", h.deleteOrg)
	org.GET("/members", h.orgMembers)
	org.PUT("/members/:authorId", h.setOrgMember)
	org.DELETE("/members/:authorId", h.removeOrgMember)
}

func (h handler) listOrgs(c *gin.Context) {
	author := auth.Current(c)
	q := h.db.WithContext(c.Request.Context()).Table("orgs").
		Select(`orgs.id, orgs.name, CASE WHEN ? THEN ? ELSE mine.role END AS role,
			(SELECT COUNT(*) FROM org_members WHERE org_members.org_id = orgs.id) AS members`, author.Admin, RoleAdmin).
		Joins("LEFT JOIN org_members mine ON mine.org_id = orgs.id AND mine.author_id = ?", author.ID).Order("orgs.name")
	if !author.Admin {
		q = q.Where("mine.author_id IS NOT NULL")
	}
	orgs := []orgView{}
	if err := q.Scan(&orgs).Error; err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusOK, orgs)
}

func (h handler) createOrg(c *gin.Context) {
	var in struct {
		Name string `json:"name"`
	}
	if !api.ReadJSON(c, &in) {
		return
	}
	org := Org{Name: strings.TrimSpace(in.Name)}
	if org.Name == "" {
		api.Abort(c, orgNameMissing)
		return
	}
	err := h.db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&org).Error; err != nil {
			return err
		}
		return tx.Create(&OrgMember{OrgID: org.ID, AuthorID: auth.Current(c).ID, Role: RoleAdmin}).Error
	})
	if err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusCreated, org)
}

// loadOrg resolves the org and the author's role in it; every org route needs at least membership.
func (h handler) loadOrg(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("orgId"), 10, 64)
	if err != nil {
		api.Abort(c, missingOrg)
		return
	}
	db := h.db.WithContext(c.Request.Context())
	var org Org
	if err := db.Take(&org, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			err = missingOrg
		}
		api.Abort(c, err)
		return
	}
	role, err := OrgRole(c, db, id)
	if err != nil {
		api.Abort(c, err)
		return
	}
	if role == "" {
		api.Abort(c, missingOrg)
		return
	}
	if c.Request.Method != http.MethodGet && role != RoleAdmin {
		api.Abort(c, orgAdminOnly)
		return
	}
	c.Set("org", org)
	c.Next()
}

func (h handler) renameOrg(c *gin.Context) {
	var in struct {
		Name string `json:"name"`
	}
	if !api.ReadJSON(c, &in) {
		return
	}
	org := c.MustGet("org").(Org)
	org.Name = strings.TrimSpace(in.Name)
	if org.Name == "" {
		api.Abort(c, orgNameMissing)
		return
	}
	if err := h.db.WithContext(c.Request.Context()).Model(&org).Update("name", org.Name).Error; err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusOK, org)
}

// deleteOrg removes the org and its members; its projects stay, with only their own members.
func (h handler) deleteOrg(c *gin.Context) {
	org := c.MustGet("org").(Org)
	err := h.db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		if err := tx.Model(&Project{}).Where("org_id = ?", org.ID).Update("org_id", nil).Error; err != nil {
			return err
		}
		if err := tx.Where("org_id = ?", org.ID).Delete(&OrgMember{}).Error; err != nil {
			return err
		}
		return tx.Delete(&org).Error
	})
	if err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusOK, nil)
}

func (h handler) orgMembers(c *gin.Context) {
	org := c.MustGet("org").(Org)
	members := []memberView{}
	if err := h.db.WithContext(c.Request.Context()).Table("org_members").Select("authors.id, authors.name, authors.uuid, org_members.role").
		Joins("JOIN authors ON authors.id = org_members.author_id").Where("org_members.org_id = ?", org.ID).Order("org_members.created_at").Scan(&members).Error; err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusOK, members)
}

// setOrgMember adds an author to the org or changes their role.
func (h handler) setOrgMember(c *gin.Context) {
	var in struct {
		Role string `json:"role"`
	}
	if !api.ReadJSON(c, &in) {
		return
	}
	if roleRank[in.Role] == 0 {
		api.Abort(c, badRole)
		return
	}
	author, err := strconv.ParseUint(c.Param("authorId"), 10, 64)
	if err != nil {
		api.Abort(c, missingMember)
		return
	}
	org := c.MustGet("org").(Org)
	err = h.db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		var m OrgMember
		err := tx.Take(&m, "org_id = ? AND author_id = ?", org.ID, author).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			err = tx.Select("id").Take(&auth.Author{}, "id = ?", author).Error
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return api.Problem{Status: http.StatusNotFound, Message: "没有这个账号。"}
			}
			if err != nil {
				return err
			}
			return tx.Create(&OrgMember{OrgID: org.ID, AuthorID: author, Role: in.Role}).Error
		}
		if err != nil {
			return err
		}
		if err := keepOrgAdmin(tx, m, in.Role); err != nil {
			return err
		}
		return tx.Model(&m).Update("role", in.Role).Error
	})
	if err != nil {
		api.Abort(c, err)
		return
	}
	h.orgMembers(c)
}

func (h handler) removeOrgMember(c *gin.Context) {
	author, err := strconv.ParseUint(c.Param("authorId"), 10, 64)
	if err != nil {
		api.Abort(c, missingMember)
		return
	}
	org := c.MustGet("org").(Org)
	err = h.db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		var m OrgMember
		if err := tx.Take(&m, "org_id = ? AND author_id = ?", org.ID, author).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return missingMember
			}
			return err
		}
		if err := keepOrgAdmin(tx, m, ""); err != nil {
			return err
		}
		return tx.Delete(&m).Error
	})
	if err != nil {
		api.Abort(c, err)
		return
	}
	h.orgMembers(c)
}

func keepOrgAdmin(tx *gorm.DB, m OrgMember, next string) error {
	if m.Role != RoleAdmin || next == RoleAdmin {
		return nil
	}
	var admins int64
	if err := tx.Model(&OrgMember{}).Where("org_id = ? AND role = ?", m.OrgID, RoleAdmin).Count(&admins).Error; err != nil {
		return err
	}
	if admins == 1 {
		return lastOrgAdmin
	}
	return nil
}

// setProjectOrg moves a project into an org, or out of it with orgId null. It takes a project admin
// who is also at least an editor of the target org.
func (h handler) setProjectOrg(c *gin.Context) {
	if !RequireRole(c, RoleAdmin) {
		return
	}
	var in struct {
		OrgID *uint64 `json:"orgId"`
	}
	if !api.ReadJSON(c, &in) {
		return
	}
	db := h.db.WithContext(c.Request.Context())
	if in.OrgID != nil {
		var org Org
		if err := db.Take(&org, "id = ?", *in.OrgID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				err = missingOrg
			}
			api.Abort(c, err)
			return
		}
		role, err := OrgRole(c, db, org.ID)
		if err != nil {
			api.Abort(c, err)
			return
		}
		if roleRank[role] < roleRank[RoleEditor] {
			api.Abort(c, orgEditorOnly)
			return
		}
	}
	project := c.MustGet("project").(Project)
	if err := db.Model(&project).Update("org_id", in.OrgID).Error; err != nil {
		api.Abort(c, err)
		return
	}
	project.OrgID = in.OrgID
	api.Success(c, http.StatusOK, project)
}
