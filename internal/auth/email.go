package auth

import (
	"strings"
	"unicode"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const gravatarURL = "https://www.gravatar.com/avatar/%x?s=160&d=identicon"

// The auth-local plugin stores each password under user:<subject>.
const localProvider = "local"
const localPlugin = "auth-local"
const localKeyPrefix = "user:"

// NormalizeEmail trims and lowercases an address with one @ and a dotted domain.
// auth-local applies the same rule.
func NormalizeEmail(input string) (string, bool) {
	email := strings.ToLower(strings.TrimSpace(input))
	local, domain, _ := strings.Cut(email, "@")
	trimmed := strings.Trim(domain, ".")
	valid := local != "" && trimmed == domain && strings.Contains(domain, ".") &&
		!strings.Contains(domain, "@") && !strings.ContainsFunc(email, unicode.IsSpace)
	return email, valid
}

func optional(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}

func (s *Service) updateMe(c *gin.Context) {
	var in struct {
		Name  string `json:"name"`
		Email string `json:"email"`
	}
	if !api.ReadJSON(c, &in) {
		return
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		api.Abort(c, nameRequired)
		return
	}
	email, valid := NormalizeEmail(in.Email)
	if !valid {
		api.Abort(c, EmailInvalid)
		return
	}
	author := Current(c)
	err := s.DB.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		var taken int64
		err := tx.Model(&Author{}).Where("email = ? AND id <> ?", email, author.ID).Count(&taken).Error
		if err != nil {
			return err
		}
		var claimed int64
		err = tx.Model(&Identity{}).Where("provider = ? AND subject = ? AND author_id <> ?", localProvider, email, author.ID).Count(&claimed).Error
		if err != nil {
			return err
		}
		if taken+claimed > 0 {
			return EmailTaken
		}
		var local Identity
		found := tx.Where("author_id = ? AND provider = ?", author.ID, localProvider).Limit(1).Find(&local)
		if found.Error != nil {
			return found.Error
		}
		if found.RowsAffected == 1 && local.Subject != email {
			if err = moveLocalAccount(tx, local, email); err != nil {
				return err
			}
		}
		if err = tx.Model(&author).Updates(map[string]any{"name": name, "email": email}).Error; err != nil {
			return err
		}
		return tx.Take(&author, "id = ?", author.ID).Error
	})
	if err != nil {
		api.Abort(c, err)
		return
	}
	s.profile(c, author)
}

// The local identity and its stored password follow the author's email.
func moveLocalAccount(tx *gorm.DB, local Identity, email string) error {
	data := tx.Table("plugin_data").Where("plugin = ?", localPlugin)
	var stored int64
	if err := data.Session(&gorm.Session{}).Where("key = ?", localKeyPrefix+email).Count(&stored).Error; err != nil {
		return err
	}
	if stored > 0 {
		return EmailTaken
	}
	if err := data.Session(&gorm.Session{}).Where("key = ?", localKeyPrefix+local.Subject).Update("key", localKeyPrefix+email).Error; err != nil {
		return err
	}
	return tx.Model(&local).Update("subject", email).Error
}

// Local accounts made before email sign-in used a username as subject. A username in
// email form becomes the normalized email. Any other username stays the subject and
// can still sign in; its author has no email.
func MigrateLocal(db *gorm.DB) error {
	var locals []Identity
	if err := db.Where("provider = ?", localProvider).Find(&locals).Error; err != nil {
		return err
	}
	for _, local := range locals {
		email, valid := NormalizeEmail(local.Subject)
		if !valid {
			continue
		}
		err := db.Transaction(func(tx *gorm.DB) error {
			if email != local.Subject {
				if err := moveLocalAccount(tx, local, email); err != nil {
					return err
				}
			}
			return tx.Model(&Author{}).Where("id = ? AND email IS NULL", local.AuthorID).Update("email", email).Error
		})
		if err != nil {
			return err
		}
	}
	return nil
}
