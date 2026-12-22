package auth

import (
	"strings"
	"unicode"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const gravatarURL = "https://www.gravatar.com/avatar/%x?s=160&d=identicon"

// NormalizeEmail trims and lowercases an address with one @ and a dotted domain.
func NormalizeEmail(input string) (string, bool) {
	email := strings.ToLower(strings.TrimSpace(input))
	local, domain, _ := strings.Cut(email, "@")
	trimmed := strings.Trim(domain, ".")
	valid := local != "" && trimmed == domain && strings.Contains(domain, ".") &&
		!strings.Contains(domain, "@") && !strings.ContainsFunc(email, unicode.IsSpace)
	return email, valid
}

// localSubject returns what a local account signs in with, and its email. The subject is
// the email, or the display name when there is none. Signing in reads a value in email
// form as an email, so a display name in that form becomes the email.
func localSubject(name, input string) (subject, email string, valid bool) {
	if strings.TrimSpace(input) != "" {
		email, valid = NormalizeEmail(input)
		return email, email, valid
	}
	if email, valid = NormalizeEmail(name); valid {
		return email, email, true
	}
	return name, "", true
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
	subject, email, valid := localSubject(name, in.Email)
	if !valid {
		api.Abort(c, emailInvalid)
		return
	}
	author := Current(c)
	err := s.DB.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		if email != "" {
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
				return emailTaken
			}
		}
		var local Identity
		found := tx.Where("author_id = ? AND provider = ?", author.ID, localProvider).Limit(1).Find(&local)
		if found.Error != nil {
			return found.Error
		}
		if found.RowsAffected == 1 && local.Subject != subject {
			if err := moveLocalAccount(tx, local, subject); err != nil {
				return err
			}
		}
		if err := tx.Model(&author).Updates(map[string]any{"name": name, "email": optional(email)}).Error; err != nil {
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

// The local identity follows the author's email, or the name when there is no email.
func moveLocalAccount(tx *gorm.DB, local Identity, subject string) error {
	if err := subjectFree(tx, subject); err != nil {
		return err
	}
	return tx.Model(&local).Update("subject", subject).Error
}

// MigrateLocal brings local accounts of earlier versions up to date.
// Accounts without an email use a name as subject. A name in
// email form becomes the normalized email. Any other name stays the subject and
// can still sign in; its author has no email.
func MigrateLocal(db *gorm.DB) error {
	if err := adoptPluginPasswords(db); err != nil {
		return err
	}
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
