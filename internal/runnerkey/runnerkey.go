// Package runnerkey holds the long-term AES-256 keys runners prove themselves with. The studio keeps
// each runner's key sealed under a master key in its data directory. When a runner connects, the
// studio sends a random challenge and the runner answers by sealing it with its key.
package runnerkey

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/subtle"
	"errors"
	"os"
	"path/filepath"
	"time"

	"gorm.io/gorm"
)

// Size is the length of a key in bytes, for AES-256.
const Size = 32

const masterFile = "runner_master"

// Key is a runner's key as the studio stores it, sealed under the master key.
type Key struct {
	HarnessID string `gorm:"primaryKey"`
	Sealed    []byte `gorm:"not null"`
	CreatedAt time.Time
}

func (Key) TableName() string { return "runner_keys" }

// New returns a random key, also used as a challenge.
func New() []byte {
	key := make([]byte, Size)
	rand.Read(key)
	return key
}

// Master is {dataDir}/keys/runner_master, generated on first use.
func Master(dataDir string) ([]byte, error) {
	path := filepath.Join(dataDir, "keys", masterFile)
	key, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		key = New()
		err = os.WriteFile(path, key, 0600)
	}
	if err == nil && len(key) != Size {
		err = errors.New("the runner master key must be 32 bytes")
	}
	return key, err
}

// Seal keeps the key of the runner registered as harness under the master key.
func Seal(master, key []byte, harness string) ([]byte, error) {
	return seal(master, key, []byte("key:"+harness))
}

// Open recovers the key Seal kept.
func Open(master, sealed []byte, harness string) ([]byte, error) {
	return open(master, sealed, []byte("key:"+harness))
}

// Answer seals the studio's challenge with the runner's key, bound to its Harness ID.
func Answer(key, challenge []byte, harness string) ([]byte, error) {
	return seal(key, challenge, []byte("challenge:"+harness))
}

// Verify reports whether answer is challenge sealed with key for harness.
func Verify(key, challenge, answer []byte, harness string) bool {
	plain, err := open(key, answer, []byte("challenge:"+harness))
	return err == nil && subtle.ConstantTimeCompare(plain, challenge) == 1
}

func seal(key, plain, aad []byte) ([]byte, error) {
	gcm, err := newGCM(key)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	rand.Read(nonce)
	return gcm.Seal(nonce, nonce, plain, aad), nil
}

func open(key, sealed, aad []byte) ([]byte, error) {
	gcm, err := newGCM(key)
	if err != nil {
		return nil, err
	}
	if len(sealed) < gcm.NonceSize() {
		return nil, errors.New("sealed data is shorter than its nonce")
	}
	return gcm.Open(nil, sealed[:gcm.NonceSize()], sealed[gcm.NonceSize():], aad)
}

func newGCM(key []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// Prune drops the keys of runners no longer registered as one of harnesses.
func Prune(tx *gorm.DB, harnesses []string) error {
	scope := tx.Where("1 = 1")
	if len(harnesses) > 0 {
		scope = tx.Where("harness_id NOT IN ?", harnesses)
	}
	return scope.Delete(&Key{}).Error
}
