package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type Author struct {
	ID         uint64    `json:"id" gorm:"primaryKey"`
	UUID       string    `json:"uuid" gorm:"column:uuid;uniqueIndex"`
	Name       string    `json:"name" gorm:"not null"`
	Admin      bool      `json:"admin" gorm:"not null;default:false"`
	Email      *string   `json:"email"`
	AvatarPath string    `json:"-"`
	UpdatedAt  time.Time `json:"-"`
	CreatedAt  time.Time `json:"-"`
}
type Identity struct {
	ID       uint64 `gorm:"primaryKey"`
	AuthorID uint64 `gorm:"not null;index"`
	Provider string `gorm:"not null;uniqueIndex:provider_subject"`
	Subject  string `gorm:"not null;uniqueIndex:provider_subject"`
	// PasswordHash is set for local accounts only, as an Argon2id PHC string.
	PasswordHash []byte
}
type Session struct {
	Token     string `gorm:"primaryKey"`
	AuthorID  uint64 `gorm:"not null;index"`
	CreatedAt time.Time
}
type Entry struct {
	Plugin      string `json:"plugin"`
	ID          string `json:"id"`
	Label       string `json:"label"`
	Kind        string `json:"kind"`
	URL         string `json:"url"`
	RegisterURL string `json:"registerUrl,omitempty"`
	PasswordURL string `json:"passwordUrl,omitempty"`
	CreateURL   string `json:"createUrl,omitempty"`
}

const cookieName = "ogb_session"

// sessionMaxAge keeps the session cookie across browser and desktop app restarts, for the 400 days
// browsers allow at most; sessions themselves do not expire.
const sessionMaxAge = 400 * 24 * 60 * 60
const authorKey = "ogb.author"

var nameRequired = api.Problem{Status: 400, Message: "显示名称不能为空。"}
var emailInvalid = api.Problem{Status: 400, Message: "请填写有效的邮箱。"}
var emailTaken = api.Problem{Status: 409, Message: "这个邮箱已经注册。"}
var nameTaken = api.Problem{Status: 409, Message: "已有账号用这个名称登录，请换一个名称或填写邮箱。"}

var noSession = api.Problem{Status: 401, Message: "请先登录创作室。"}
var registrationClosed = api.Problem{Status: 403, Message: "实例还没设置完成，暂不开放注册。"}

type Service struct {
	DB *gorm.DB
	// Entries are the login entries of the loaded plugins; the password login is always there.
	Entries []Entry
	DataDir string
	// SetupDone opens self-registration, so only the administrator gets in while the instance is being set up.
	SetupDone atomic.Bool
	// Registration is the administrator's choice whether visitors may create an account themselves.
	Registration atomic.Bool
	avatarMu     sync.Mutex
}

// RequireSetupDone guards registration routes until setup completes.
func (s *Service) RequireSetupDone(c *gin.Context) {
	if !s.SetupDone.Load() {
		api.Abort(c, registrationClosed)
	}
}

func Current(c *gin.Context) Author { return c.MustGet(authorKey).(Author) }
func (s *Service) SessionAuthor(c *gin.Context) (Author, error) {
	var a Author
	token, e := c.Cookie(cookieName)
	if errors.Is(e, http.ErrNoCookie) {
		return a, noSession
	}
	if e != nil {
		return a, e
	}
	e = s.DB.WithContext(c.Request.Context()).Model(&Author{}).Joins("JOIN sessions ON sessions.author_id = authors.id").Where("sessions.token = ?", token).Take(&a).Error
	if errors.Is(e, gorm.ErrRecordNotFound) {
		e = noSession
	}
	return a, e
}
func (s *Service) Require(c *gin.Context) {
	a, e := s.SessionAuthor(c)
	if e != nil {
		api.Abort(c, e)
		return
	}
	c.Set(authorKey, a)
	c.Next()
}
func NewSession(db *gorm.DB, id uint64) (string, error) {
	var buf [32]byte
	rand.Read(buf[:])
	token := hex.EncodeToString(buf[:])
	return token, db.Create(&Session{Token: token, AuthorID: id}).Error
}
func SetSession(c *gin.Context, token string) {
	c.SetSameSite(http.SameSiteLaxMode)
	c.SetCookie(cookieName, token, sessionMaxAge, "/", "", false, true)
}

// email is the provider's verified address, or empty when it has none.
func (s *Service) SignIn(ctx context.Context, c *gin.Context, provider, subject, name, email string) (uint64, error) {
	if provider == "" || subject == "" || name == "" {
		return 0, errors.New("auth_sign_in requires provider, subject and name")
	}
	var token string
	var a Author
	err := s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var ident Identity
		found := tx.Where("provider = ? AND subject = ?", provider, subject).Limit(1).Find(&ident)
		if found.Error != nil {
			return found.Error
		}
		if found.RowsAffected == 0 {
			a.Name, a.Email = name, optional(email)
			if e := tx.Create(&a).Error; e != nil {
				return e
			}
			ident = Identity{AuthorID: a.ID, Provider: provider, Subject: subject}
			res := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&ident)
			if res.Error != nil {
				return res.Error
			}
			if res.RowsAffected == 0 {
				if e := tx.Delete(&a).Error; e != nil {
					return e
				}
				ident = Identity{}
				if err := tx.Where("provider = ? AND subject = ?", provider, subject).Take(&ident).Error; err != nil {
					return err
				}
			}
		}
		a.ID = ident.AuthorID
		if email != "" {
			if err := tx.Model(&Author{}).Where("id = ? AND email IS NULL", a.ID).Update("email", email).Error; err != nil {
				return err
			}
		}
		var err error
		token, err = NewSession(tx, a.ID)
		return err
	})
	if err == nil {
		SetSession(c, token)
	}
	return a.ID, err
}
func (s *Service) Register(v1 *gin.RouterGroup) {
	routes := v1.Group("/auth")
	v1.GET("/authors", s.Require, s.listAuthors)
	s.registerAdmin(v1)
	s.registerLocal(routes)
	routes.PUT("/me/avatar", s.Require, s.uploadAvatar)
	v1.GET("/authors/:authorId/avatar", s.Require, s.avatar)
	routes.GET("/entries", func(c *gin.Context) {
		entries := append([]Entry{s.localEntry()}, s.Entries...)
		if !s.SetupDone.Load() {
			for i := range entries {
				entries[i].RegisterURL = ""
			}
		}
		api.Success(c, 200, entries)
	})
	routes.GET("/me", s.Require, func(c *gin.Context) { s.profile(c, Current(c)) })
	routes.PATCH("/me", s.Require, s.updateMe)
	routes.POST("/logout", s.Require, func(c *gin.Context) {
		token, _ := c.Cookie(cookieName)
		if e := s.DB.WithContext(c.Request.Context()).Delete(&Session{}, "token = ?", token).Error; e != nil {
			api.Abort(c, e)
			return
		}
		c.SetSameSite(http.SameSiteLaxMode)
		c.SetCookie(cookieName, "", -1, "/", "", false, true)
		api.Success(c, 200, nil)
	})
}

type IdentityRef struct {
	Provider string `json:"provider"`
	Subject  string `json:"subject"`
}

func (s *Service) Identities(ctx context.Context, id uint64) ([]IdentityRef, error) {
	identities := []IdentityRef{}
	err := s.DB.WithContext(ctx).Model(&Identity{}).Select("provider", "subject").Where("author_id = ?", id).Order("id").Scan(&identities).Error
	return identities, err
}
func (s *Service) profile(c *gin.Context, author Author) {
	identities, err := s.Identities(c.Request.Context(), author.ID)
	if err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusOK, ProfileOf(author, identities))
}

type Profile struct {
	Author
	AvatarURL  *string       `json:"avatarUrl"`
	Identities []IdentityRef `json:"identities"`
}

func ProfileOf(author Author, identities []IdentityRef) Profile {
	var avatarURL *string
	if author.AvatarPath != "" {
		url := fmt.Sprintf("%s/authors/%d/avatar?v=%d", api.Prefix, author.ID, author.UpdatedAt.UnixNano())
		avatarURL = &url
	} else if author.Email != nil {
		url := fmt.Sprintf(gravatarURL, sha256.Sum256([]byte(*author.Email)))
		avatarURL = &url
	}
	if identities == nil {
		identities = []IdentityRef{}
	}
	return Profile{author, avatarURL, identities}
}

type membership struct {
	AuthorID uint64 `json:"-"`
	OrgID    uint64 `json:"orgId"`
	Name     string `json:"name"`
	Role     string `json:"role"`
}

type listedAuthor struct {
	Profile
	Memberships []membership `json:"memberships,omitempty"`
}

func (s *Service) listAuthors(c *gin.Context) {
	db := s.DB.WithContext(c.Request.Context())
	var authors []Author
	var identities []Identity
	var memberships []membership
	err := db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Order("id").Find(&authors).Error; err != nil {
			return err
		}
		if err := tx.Order("id").Find(&identities).Error; err != nil {
			return err
		}
		if !Current(c).Admin {
			return nil
		}
		return tx.Table("org_members").
			Select("org_members.author_id, org_members.org_id, orgs.name, org_members.role").
			Joins("JOIN orgs ON orgs.id = org_members.org_id").
			Order("orgs.name, orgs.id").Scan(&memberships).Error
	}, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		api.Abort(c, err)
		return
	}
	byAuthor := make(map[uint64][]IdentityRef)
	for _, i := range identities {
		byAuthor[i.AuthorID] = append(byAuthor[i.AuthorID], IdentityRef{i.Provider, i.Subject})
	}
	groups := make(map[uint64][]membership)
	for _, m := range memberships {
		groups[m.AuthorID] = append(groups[m.AuthorID], m)
	}
	profiles := make([]listedAuthor, 0, len(authors))
	for _, a := range authors {
		profiles = append(profiles, listedAuthor{ProfileOf(a, byAuthor[a.ID]), groups[a.ID]})
	}
	api.Success(c, http.StatusOK, profiles)
}

// Optional sets the session's author when there is one and lets the request through either way;
// the route decides what someone without an account may do.
func (s *Service) Optional(c *gin.Context) {
	if a, e := s.SessionAuthor(c); e == nil {
		c.Set(authorKey, a)
	}
	c.Next()
}

// Guest is who a visitor without an account is while they read a shared project.
var Guest = Author{Name: "访客"}

func SignedIn(c *gin.Context) (Author, bool) {
	a, ok := c.Get(authorKey)
	if !ok {
		return Author{}, false
	}
	return a.(Author), true
}
func SetCurrent(c *gin.Context, a Author) { c.Set(authorKey, a) }
