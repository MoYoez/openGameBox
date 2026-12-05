package projects

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/auth"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Roles rank what someone may do in a project: read, change, or also manage members and links.
const (
	RoleViewer = "viewer"
	RoleEditor = "editor"
	RoleAdmin  = "admin"
)

var roleRank = map[string]int{RoleViewer: 1, RoleEditor: 2, RoleAdmin: 3}

// Member is an author's role in a project.
type Member struct {
	ProjectID uint64    `json:"-" gorm:"primaryKey"`
	AuthorID  uint64    `json:"-" gorm:"primaryKey"`
	Role      string    `json:"role" gorm:"not null"`
	CreatedAt time.Time `json:"createdAt"`
}

// ShareLink opens a project to whoever has it. A viewer link lets anyone read the project, even
// without an account; an editor link makes a signed-in author an editor when they open it.
type ShareLink struct {
	Token     string    `json:"token" gorm:"primaryKey"`
	ProjectID uint64    `json:"-" gorm:"not null;index"`
	Role      string    `json:"role" gorm:"not null"`
	CreatedBy uint64    `json:"-" gorm:"not null"`
	CreatedAt time.Time `json:"createdAt"`
}

var (
	signInRequired = api.Problem{Status: http.StatusUnauthorized, Message: "请先登录创作室，或使用分享链接打开。"}
	noAccess       = api.Problem{Status: http.StatusForbidden, Message: "你不是这个项目的成员。"}
	readOnly       = api.Problem{Status: http.StatusForbidden, Message: "你在这个项目里只能查看。"}
	adminOnly      = api.Problem{Status: http.StatusForbidden, Message: "只有项目管理员能管理成员和分享链接。"}
	badRole        = api.Problem{Status: http.StatusBadRequest, Message: "角色只能是只读、编辑或管理员。"}
	lastAdmin      = api.Problem{Status: http.StatusConflict, Message: "项目至少要有一位管理员。"}
	missingLink    = api.Problem{Status: http.StatusNotFound, Message: "这个分享链接不存在或已经作废。"}
	missingMember  = api.Problem{Status: http.StatusNotFound, Message: "这个人不是项目成员。"}
)

// shareToken is how a visitor shows their link: a header on requests, a query parameter on WebSockets
// and on the first page of a build, and the cookie that page leaves for the build's other files.
func shareToken(c *gin.Context) string {
	if token := c.GetHeader("X-Share-Token"); token != "" {
		return token
	}
	if token := c.Query("share"); token != "" {
		return token
	}
	token, _ := c.Cookie(shareCookie)
	return token
}

// role finds what the current visitor may do in the project. Instance admins administer every project.
func (h handler) role(c *gin.Context, p Project) (string, error) {
	project := p.ID
	db := h.db.WithContext(c.Request.Context())
	author, signedIn := auth.SignedIn(c)
	if signedIn && author.Admin {
		return RoleAdmin, nil
	}
	if signedIn {
		// The higher of the author's project role and their role in the project's org.
		role := ""
		var m Member
		err := db.Take(&m, "project_id = ? AND author_id = ?", project, author.ID).Error
		if err == nil {
			role = m.Role
		} else if !errors.Is(err, gorm.ErrRecordNotFound) {
			return "", err
		}
		if p.OrgID != nil {
			var o OrgMember
			err := db.Take(&o, "org_id = ? AND author_id = ?", *p.OrgID, author.ID).Error
			if err == nil && roleRank[o.Role] > roleRank[role] {
				role = o.Role
			} else if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
				return "", err
			}
		}
		if role != "" {
			return role, nil
		}
	}
	if token := shareToken(c); token != "" {
		var link ShareLink
		err := db.Take(&link, "token = ? AND project_id = ?", token, project).Error
		if err == nil {
			if !signedIn {
				auth.SetCurrent(c, auth.Guest)
			}
			return RoleViewer, nil
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return "", err
		}
	}
	if !signedIn {
		return "", signInRequired
	}
	return "", noAccess
}

// Role is the visitor's role, set by the project loader.
func Role(c *gin.Context) string { return c.MustGet("role").(string) }

// RequireRole stops a request unless the visitor's role reaches at least role.
func RequireRole(c *gin.Context, role string) bool {
	if roleRank[Role(c)] >= roleRank[role] {
		return true
	}
	api.Abort(c, map[string]api.Problem{RoleEditor: readOnly, RoleAdmin: adminOnly}[role])
	return false
}

type memberView struct {
	ID   uint64 `json:"id"`
	Name string `json:"name"`
	UUID string `json:"uuid"`
	Role string `json:"role"`
}

func (h handler) access(c *gin.Context) {
	db := h.db.WithContext(c.Request.Context())
	project := c.GetUint64("projectID")
	members := []memberView{}
	if err := db.Table("members").Select("authors.id, authors.name, authors.uuid, members.role").
		Joins("JOIN authors ON authors.id = members.author_id").Where("members.project_id = ?", project).Order("members.created_at").Scan(&members).Error; err != nil {
		api.Abort(c, err)
		return
	}
	links := []ShareLink{}
	if Role(c) == RoleAdmin {
		if err := db.Where("project_id = ?", project).Order("created_at").Find(&links).Error; err != nil {
			api.Abort(c, err)
			return
		}
	}
	api.Success(c, http.StatusOK, gin.H{"role": Role(c), "members": members, "links": links})
}

func (h handler) setMember(c *gin.Context) {
	if !RequireRole(c, RoleAdmin) {
		return
	}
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
	project := c.GetUint64("projectID")
	err = h.db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		var m Member
		if err := tx.Take(&m, "project_id = ? AND author_id = ?", project, author).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return missingMember
			}
			return err
		}
		if err := keepAdmin(tx, project, m, in.Role); err != nil {
			return err
		}
		return tx.Model(&m).Update("role", in.Role).Error
	})
	if err != nil {
		api.Abort(c, err)
		return
	}
	h.access(c)
}

func (h handler) removeMember(c *gin.Context) {
	if !RequireRole(c, RoleAdmin) {
		return
	}
	author, err := strconv.ParseUint(c.Param("authorId"), 10, 64)
	if err != nil {
		api.Abort(c, missingMember)
		return
	}
	project := c.GetUint64("projectID")
	err = h.db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		var m Member
		if err := tx.Take(&m, "project_id = ? AND author_id = ?", project, author).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return missingMember
			}
			return err
		}
		if err := keepAdmin(tx, project, m, ""); err != nil {
			return err
		}
		return tx.Delete(&m).Error
	})
	if err != nil {
		api.Abort(c, err)
		return
	}
	h.access(c)
}

// keepAdmin refuses a change that would leave the project without an admin.
func keepAdmin(tx *gorm.DB, project uint64, m Member, next string) error {
	if m.Role != RoleAdmin || next == RoleAdmin {
		return nil
	}
	var admins int64
	if err := tx.Model(&Member{}).Where("project_id = ? AND role = ?", project, RoleAdmin).Count(&admins).Error; err != nil {
		return err
	}
	if admins == 1 {
		return lastAdmin
	}
	return nil
}

func (h handler) createLink(c *gin.Context) {
	if !RequireRole(c, RoleAdmin) {
		return
	}
	var in struct {
		Role string `json:"role"`
	}
	if !api.ReadJSON(c, &in) {
		return
	}
	if in.Role != RoleViewer && in.Role != RoleEditor {
		api.Abort(c, badRole)
		return
	}
	var buf [16]byte
	rand.Read(buf[:])
	link := ShareLink{Token: hex.EncodeToString(buf[:]), ProjectID: c.GetUint64("projectID"), Role: in.Role, CreatedBy: auth.Current(c).ID}
	if err := h.db.WithContext(c.Request.Context()).Create(&link).Error; err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusCreated, link)
}

func (h handler) removeLink(c *gin.Context) {
	if !RequireRole(c, RoleAdmin) {
		return
	}
	result := h.db.WithContext(c.Request.Context()).Delete(&ShareLink{}, "token = ? AND project_id = ?", c.Param("token"), c.GetUint64("projectID"))
	if result.Error != nil {
		api.Abort(c, result.Error)
		return
	}
	if result.RowsAffected == 0 {
		api.Abort(c, missingLink)
		return
	}
	api.Success(c, http.StatusOK, nil)
}

// openLink tells the page which project a link opens. A signed-in author opening an editor link
// becomes an editor; with a viewer link they join as a viewer. A role they already have is kept.
func (h handler) openLink(c *gin.Context) {
	db := h.db.WithContext(c.Request.Context())
	var link ShareLink
	err := db.Take(&link, "token = ?", c.Param("token")).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		api.Abort(c, missingLink)
		return
	}
	if err != nil {
		api.Abort(c, err)
		return
	}
	author, signedIn := auth.SignedIn(c)
	if signedIn {
		var m Member
		err := db.Take(&m, "project_id = ? AND author_id = ?", link.ProjectID, author.ID).Error
		switch {
		case errors.Is(err, gorm.ErrRecordNotFound):
			err = db.Create(&Member{ProjectID: link.ProjectID, AuthorID: author.ID, Role: link.Role}).Error
		case err == nil && roleRank[link.Role] > roleRank[m.Role]:
			err = db.Model(&m).Update("role", link.Role).Error
		}
		if err != nil {
			api.Abort(c, err)
			return
		}
	}
	api.Success(c, http.StatusOK, gin.H{"projectId": link.ProjectID, "role": link.Role, "signedIn": signedIn})
}

// AdoptExisting gives projects made before membership their members: instance admins administer
// them and every other author keeps editing them, as everyone could before.
func AdoptExisting(db *gorm.DB) error {
	return db.Exec(`INSERT INTO members (project_id, author_id, role, created_at)
		SELECT projects.id, authors.id, CASE WHEN authors.admin THEN ? ELSE ? END, CURRENT_TIMESTAMP FROM projects CROSS JOIN authors
		WHERE NOT EXISTS (SELECT 1 FROM members WHERE members.project_id = projects.id)`, RoleAdmin, RoleEditor).Error
}

func addOwner(tx *gorm.DB, project, author uint64) error {
	return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&Member{ProjectID: project, AuthorID: author, Role: RoleAdmin}).Error
}
