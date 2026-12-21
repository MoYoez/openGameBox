package auth

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

var (
	instanceAdminOnly = api.Problem{Status: http.StatusForbidden, Message: "只有实例管理员能管理账号。"}
	missingAuthor     = api.Problem{Status: http.StatusNotFound, Message: "没有这个账号。"}
	keepOneAdmin      = api.Problem{Status: http.StatusConflict, Message: "实例至少要有一位管理员。"}
	keepOrgAdmin      = api.Problem{Status: http.StatusConflict, Message: "这个账号是组织的唯一管理员。请先为该组织指定另一位管理员。"}
	notYourself       = api.Problem{Status: http.StatusConflict, Message: "不能删除自己的账号。"}
)

// Tables that refer to an author and go with the account. Messages keep the author's name as written.
var authorRows = []string{"sessions", "identities", "members", "org_members"}

func (s *Service) registerAdmin(v1 *gin.RouterGroup) {
	v1.PUT("/authors/:authorId/admin", s.Require, RequireAccountAdmin, s.setAdmin)
	v1.DELETE("/authors/:authorId", s.Require, RequireAccountAdmin, s.deleteAuthor)
}

// RequireAccountAdmin applies the same rule to the local plugin and instance account management.
func RequireAccountAdmin(c *gin.Context) {
	if !Current(c).Admin {
		api.Abort(c, instanceAdminOnly)
		return
	}
	c.Next()
}

// targetAuthor loads the account an instance admin acts on.
func (s *Service) targetAuthor(c *gin.Context, tx *gorm.DB) (Author, error) {
	var a Author
	id, err := strconv.ParseUint(c.Param("authorId"), 10, 64)
	if err != nil {
		return a, missingAuthor
	}
	err = tx.Take(&a, "id = ?", id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return a, missingAuthor
	}
	return a, err
}

// keepAdmin refuses to take away the last instance admin.
func keepAdmin(tx *gorm.DB, a Author) error {
	if !a.Admin {
		return nil
	}
	var admins int64
	if err := tx.Model(&Author{}).Where("admin = ?", true).Count(&admins).Error; err != nil {
		return err
	}
	if admins == 1 {
		return keepOneAdmin
	}
	return nil
}

func (s *Service) setAdmin(c *gin.Context) {
	var in struct {
		Admin bool `json:"admin"`
	}
	if !api.ReadJSON(c, &in) {
		return
	}
	err := s.DB.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		a, err := s.targetAuthor(c, tx)
		if err != nil {
			return err
		}
		if !in.Admin {
			if err := keepAdmin(tx, a); err != nil {
				return err
			}
		}
		return tx.Model(&a).UpdateColumn("admin", in.Admin).Error
	})
	if err != nil {
		api.Abort(c, err)
		return
	}
	s.listAuthors(c)
}

func (s *Service) deleteAuthor(c *gin.Context) {
	err := s.DB.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		a, err := s.targetAuthor(c, tx)
		if err != nil {
			return err
		}
		if a.ID == Current(c).ID {
			return notYourself
		}
		if err := keepAdmin(tx, a); err != nil {
			return err
		}
		var soleAdmin int64
		otherAdmins := tx.Table("org_members").Select("org_id").Where("role = ? AND author_id <> ?", "admin", a.ID)
		if err := tx.Table("org_members").Where("role = ? AND author_id = ? AND org_id NOT IN (?)", "admin", a.ID, otherAdmins).Count(&soleAdmin).Error; err != nil {
			return err
		}
		if soleAdmin != 0 {
			return keepOrgAdmin
		}
		for _, table := range authorRows {
			if err := tx.Exec("DELETE FROM "+table+" WHERE author_id = ?", a.ID).Error; err != nil {
				return err
			}
		}
		return tx.Delete(&a).Error
	})
	if err != nil {
		api.Abort(c, err)
		return
	}
	s.listAuthors(c)
}
