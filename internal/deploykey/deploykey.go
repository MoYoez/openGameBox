// Package deploykey keeps the Ed25519 key pair that remote Agents authorize for SSH.
package deploykey

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/pem"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/crypto/ssh"
)

const fileName = "deploy_ed25519"
const comment = "opengamebox-deploy"

// Path is {dataDir}/keys/deploy_ed25519.
func Path(dataDir string) string { return filepath.Join(dataDir, "keys", fileName) }

// Public returns the authorized_keys line and generates the pair on first use.
// created reports whether this call generated it.
func Public(dataDir string) (line string, created bool, err error) {
	private, err := os.ReadFile(Path(dataDir))
	if errors.Is(err, os.ErrNotExist) {
		private, err = generate(Path(dataDir))
		created = true
	}
	if err != nil {
		return "", false, err
	}
	signer, err := ssh.ParsePrivateKey(private)
	if err != nil {
		return "", false, err
	}
	return strings.TrimSpace(string(ssh.MarshalAuthorizedKey(signer.PublicKey()))) + " " + comment, created, nil
}

func generate(path string) ([]byte, error) {
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	block, err := ssh.MarshalPrivateKey(key, comment)
	if err != nil {
		return nil, err
	}
	private := pem.EncodeToMemory(block)
	return private, os.WriteFile(path, private, 0600)
}
