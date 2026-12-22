package auth

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"fmt"
	"net/http"
	"strings"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/gin-gonic/gin"
	"golang.org/x/crypto/argon2"
	"gorm.io/gorm"
)

const localProvider = "local"
const localBase = api.Prefix + "/auth/local"

// Argon2id parameters of every stored password.
const (
	argonTime    = 2
	argonMemory  = 19 * 1024
	argonThreads = 1
	argonKeyLen  = 32
	argonSaltLen = 16
)

var (
	accountFieldsMissing  = api.Problem{Status: http.StatusBadRequest, Message: "请填写名称和密码。"}
	loginFieldsMissing    = api.Problem{Status: http.StatusBadRequest, Message: "请填写邮箱或名称，以及密码。"}
	passwordFieldsMissing = api.Problem{Status: http.StatusBadRequest, Message: "请输入当前密码和新密码。"}
	loginFailed           = api.Problem{Status: http.StatusUnauthorized, Message: "登录名或密码不正确。没有填邮箱的账号请用名称登录。"}
	wrongPassword         = api.Problem{Status: http.StatusUnauthorized, Message: "当前密码不正确。"}
	noLocalAccount        = api.Problem{Status: http.StatusForbidden, Message: "当前作者没有本地账号。"}
	registrationOff       = api.Problem{Status: http.StatusForbidden, Message: "创作室没有开放注册，请联系管理员添加账号。"}
)

// LocalAccount is a checked password account that has not been saved yet.
type LocalAccount struct {
	name, subject, email string
	hash                 []byte
}

// NewLocalAccount checks the fields of a new password account. The email may be empty.
func NewLocalAccount(name, email, password string) (LocalAccount, error) {
	a := LocalAccount{name: strings.TrimSpace(name)}
	if a.name == "" || password == "" {
		return a, accountFieldsMissing
	}
	var valid bool
	if a.subject, a.email, valid = localSubject(a.name, email); !valid {
		return a, emailInvalid
	}
	a.hash = newPasswordHash(password)
	return a, nil
}

// Create saves the account with its author.
func (a LocalAccount) Create(tx *gorm.DB, admin bool) (Profile, error) {
	if err := subjectFree(tx, a.subject); err != nil {
		return Profile{}, err
	}
	author := Author{Name: a.name, Email: optional(a.email), Admin: admin}
	if err := tx.Create(&author).Error; err != nil {
		return Profile{}, err
	}
	err := tx.Create(&Identity{AuthorID: author.ID, Provider: localProvider, Subject: a.subject, PasswordHash: a.hash}).Error
	return ProfileOf(author, []IdentityRef{{localProvider, a.subject}}), err
}

// subjectFree refuses a subject another local account signs in with.
func subjectFree(tx *gorm.DB, subject string) error {
	var taken int64
	if err := tx.Model(&Identity{}).Where("provider = ? AND subject = ?", localProvider, subject).Count(&taken).Error; err != nil {
		return err
	}
	if taken == 0 {
		return nil
	}
	if _, valid := NormalizeEmail(subject); valid {
		return emailTaken
	}
	return nameTaken
}

func newPasswordHash(password string) []byte {
	salt := make([]byte, argonSaltLen)
	rand.Read(salt)
	return passwordHash(password, salt)
}

func passwordHash(password string, salt []byte) []byte {
	key := argon2.IDKey([]byte(password), salt, argonTime, argonMemory, argonThreads, argonKeyLen)
	return fmt.Appendf(nil, "$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s", argon2.Version, argonMemory, argonTime, argonThreads,
		base64.RawStdEncoding.EncodeToString(salt), base64.RawStdEncoding.EncodeToString(key))
}

// matches hashes password with the salt of i's stored hash and compares the results.
func (i Identity) matches(password string) (bool, error) {
	fields := strings.Split(string(i.PasswordHash), "$")
	if len(fields) != 6 {
		return false, fmt.Errorf("identity %d has no valid password hash", i.ID)
	}
	salt, err := base64.RawStdEncoding.DecodeString(fields[4])
	if err != nil {
		return false, fmt.Errorf("identity %d password salt: %w", i.ID, err)
	}
	return subtle.ConstantTimeCompare(passwordHash(password, salt), i.PasswordHash) == 1, nil
}

func (s *Service) registerLocal(routes *gin.RouterGroup) {
	local := routes.Group("/local")
	local.POST("/login", s.localLogin)
	local.POST("/register", s.RequireSetupDone, s.localRegister)
	local.POST("/password", s.Require, s.changePassword)
	local.POST("/users", s.Require, RequireAccountAdmin, s.createUser)
}

func (s *Service) localEntry() Entry {
	entry := Entry{Plugin: localProvider, ID: localProvider, Label: "账号密码", Kind: "password",
		URL: localBase + "/login", PasswordURL: localBase + "/password", CreateURL: localBase + "/users"}
	if s.Registration.Load() {
		entry.RegisterURL = localBase + "/register"
	}
	return entry
}

func (s *Service) localLogin(c *gin.Context) {
	name, password := strings.TrimSpace(c.PostForm("email")), c.PostForm("password")
	if name == "" || password == "" {
		api.Abort(c, loginFieldsMissing)
		return
	}
	subject, _, _ := localSubject(name, "")
	db := s.DB.WithContext(c.Request.Context())
	var local Identity
	found := db.Where("provider = ? AND subject = ?", localProvider, subject).Limit(1).Find(&local)
	if found.Error != nil {
		api.Abort(c, found.Error)
		return
	}
	if found.RowsAffected == 0 {
		api.Abort(c, loginFailed)
		return
	}
	ok, err := local.matches(password)
	if err != nil {
		api.Abort(c, err)
		return
	}
	if !ok {
		api.Abort(c, loginFailed)
		return
	}
	token, err := NewSession(db, local.AuthorID)
	if err != nil {
		api.Abort(c, err)
		return
	}
	SetSession(c, token)
	api.Success(c, http.StatusOK, nil)
}

func (s *Service) localRegister(c *gin.Context) {
	if !s.Registration.Load() {
		api.Abort(c, registrationOff)
		return
	}
	account, err := NewLocalAccount(c.PostForm("name"), c.PostForm("email"), c.PostForm("password"))
	if err != nil {
		api.Abort(c, err)
		return
	}
	var token string
	err = s.DB.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		author, err := account.Create(tx, false)
		if err != nil {
			return err
		}
		token, err = NewSession(tx, author.ID)
		return err
	})
	if err != nil {
		api.Abort(c, err)
		return
	}
	SetSession(c, token)
	api.Success(c, http.StatusCreated, nil)
}

// createUser adds an account for someone else and keeps the administrator's session.
func (s *Service) createUser(c *gin.Context) {
	account, err := NewLocalAccount(c.PostForm("name"), c.PostForm("email"), c.PostForm("password"))
	if err != nil {
		api.Abort(c, err)
		return
	}
	err = s.DB.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		_, err := account.Create(tx, false)
		return err
	})
	if err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusCreated, nil)
}

func (s *Service) changePassword(c *gin.Context) {
	current, next := c.PostForm("current"), c.PostForm("next")
	if current == "" || next == "" {
		api.Abort(c, passwordFieldsMissing)
		return
	}
	db := s.DB.WithContext(c.Request.Context())
	var local Identity
	found := db.Where("author_id = ? AND provider = ?", Current(c).ID, localProvider).Limit(1).Find(&local)
	if found.Error != nil {
		api.Abort(c, found.Error)
		return
	}
	if found.RowsAffected == 0 {
		api.Abort(c, noLocalAccount)
		return
	}
	ok, err := local.matches(current)
	if err != nil {
		api.Abort(c, err)
		return
	}
	if !ok {
		api.Abort(c, wrongPassword)
		return
	}
	if err := db.Model(&local).Update("password_hash", newPasswordHash(next)).Error; err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusOK, nil)
}

// adoptPluginPasswords moves the passwords the former auth-local plugin kept under user:<subject> to
// their identities. Passwords left over from deleted accounts go away.
func adoptPluginPasswords(db *gorm.DB) error {
	return db.Transaction(func(tx *gorm.DB) error {
		err := tx.Exec(`UPDATE identities SET password_hash = (
			SELECT value FROM plugin_data WHERE plugin = 'auth-local' AND key = 'user:' || identities.subject
		) WHERE provider = ? AND password_hash IS NULL`, localProvider).Error
		if err != nil {
			return err
		}
		return tx.Exec("DELETE FROM plugin_data WHERE plugin = 'auth-local'").Error
	})
}
