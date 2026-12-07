// Package secret keeps the SSH passwords in the settings encrypted. The studio seals a password with
// AES-256-GCM under its own key in {dataDir}/keys/secret.key when it is saved, stores and returns only
// the sealed form, and opens it just before handing it to a Harness.
package secret

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"github.com/MoYoez/openGameBox/internal/wire"
)

// keyFile is the key under {dataDir}/keys, generated on first use.
const keyFile = "secret.key"

// keySize is the key length in bytes, for AES-256.
const keySize = 32

// prefix marks a sealed value, so a value saved again unchanged is not sealed twice.
const prefix = "sealed:v1:"

// purpose binds a sealed value to what it is, as additional data.
var purpose = []byte("ssh-password")

// Box seals and opens values with the studio's secret key.
type Box struct{ aead cipher.AEAD }

// Load reads {dataDir}/keys/secret.key, creating it on first use.
func Load(dataDir string) (*Box, error) {
	path := filepath.Join(dataDir, "keys", keyFile)
	key, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		key = make([]byte, keySize)
		rand.Read(key)
		err = os.WriteFile(path, key, 0o600)
	}
	if err != nil {
		return nil, err
	}
	if len(key) != keySize {
		return nil, errors.New("the secret key must be 32 bytes")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	return &Box{aead}, err
}

// seal returns value sealed; an empty or already sealed value stays as it is.
func (b *Box) seal(value string) string {
	if value == "" || strings.HasPrefix(value, prefix) {
		return value
	}
	nonce := make([]byte, b.aead.NonceSize())
	rand.Read(nonce)
	return prefix + base64.StdEncoding.EncodeToString(b.aead.Seal(nonce, nonce, []byte(value), purpose))
}

// open recovers a sealed value; an empty one stays empty.
func (b *Box) open(value string) (string, error) {
	if value == "" {
		return "", nil
	}
	if !strings.HasPrefix(value, prefix) {
		return "", errors.New("SSH 密码没有加密保存，请在设置里重新填写一次。")
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(value, prefix))
	if err != nil {
		return "", err
	}
	n := b.aead.NonceSize()
	if len(raw) < n {
		return "", errors.New("the sealed password is too short")
	}
	plain, err := b.aead.Open(nil, raw[:n], raw[n:], purpose)
	return string(plain), err
}

// SealRemote seals the passwords of the server and its jumps in place.
func (b *Box) SealRemote(r *wire.Remote) {
	if r == nil {
		return
	}
	r.Password = b.seal(r.Password)
	r.Jumps = append([]wire.Hop{}, r.Jumps...)
	for i := range r.Jumps {
		r.Jumps[i].Password = b.seal(r.Jumps[i].Password)
	}
}

// OpenRemote is a copy of r with its passwords opened, for the Harness that logs in with them.
func (b *Box) OpenRemote(r *wire.Remote) (*wire.Remote, error) {
	if r == nil {
		return nil, nil
	}
	out := *r
	var err error
	if out.Password, err = b.open(r.Password); err != nil {
		return nil, err
	}
	out.Jumps = append([]wire.Hop{}, r.Jumps...)
	for i := range out.Jumps {
		if out.Jumps[i].Password, err = b.open(r.Jumps[i].Password); err != nil {
			return nil, err
		}
	}
	return &out, nil
}
