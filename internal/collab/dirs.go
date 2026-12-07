package collab

import (
	"crypto/rand"
	"net/http"
	"sync"
	"time"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/projects"
	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/gin-gonic/gin"
)

// dirsWait is how long a folder listing waits for its Harness.
const dirsWait = 20 * time.Second

var (
	silentHarness = api.Problem{Status: http.StatusGatewayTimeout, Message: "Harness 没有及时回答，稍后再试。"}
	badDirServer  = api.Problem{Status: http.StatusBadRequest, Message: "先填好服务器的主机、1 到 65535 的端口和用户。"}
)

// dirLists are the folder listings waiting for their Harness, by request ID.
type dirLists struct {
	mu      sync.Mutex
	pending map[string]chan wire.DirResult
}

// listDirs lists the folders in a path on a Harness's machine, or on the game's server through it, so an
// editor picks the game's working folder instead of typing it. The Harness reads with its own user's
// rights and says when a folder cannot be read; nothing beyond folder names comes back.
func (s *Service) listDirs(c *gin.Context) {
	var in struct {
		HarnessID string       `json:"harnessId"`
		Path      string       `json:"path"`
		Server    *wire.Remote `json:"server"`
	}
	if !api.ReadJSON(c, &in) || !projects.RequireRole(c, projects.RoleEditor) {
		return
	}
	s.mu.Lock()
	err := s.inScope(c, in.HarnessID)
	s.mu.Unlock()
	if err != nil {
		api.Abort(c, err)
		return
	}
	var server *wire.Remote
	if in.Server != nil {
		// The folder being picked may be the server's working folder itself, so it need not be filled in yet.
		check := *in.Server
		check.WorkDir = "~"
		if !check.Valid() {
			api.Abort(c, badDirServer)
			return
		}
		// A server being typed in has plain passwords, a saved one sealed ones; the Harness gets them opened.
		sealed := *in.Server
		s.box.SealRemote(&sealed)
		opened, err := s.box.OpenRemote(&sealed)
		if err != nil {
			api.Abort(c, err)
			return
		}
		server = opened
	}
	request := wire.DirList{RequestID: rand.Text(), Path: in.Path, Server: server}
	answer := make(chan wire.DirResult, 1)
	s.dirs.mu.Lock()
	s.dirs.pending[request.RequestID] = answer
	s.dirs.mu.Unlock()
	defer func() {
		s.dirs.mu.Lock()
		delete(s.dirs.pending, request.RequestID)
		s.dirs.mu.Unlock()
	}()
	s.mu.Lock()
	p := s.peers[in.HarnessID]
	err = offline
	if p != nil && p.online {
		err = wire.Send(p.ws, "dirs.list", request)
	}
	s.mu.Unlock()
	if err != nil {
		api.Abort(c, err)
		return
	}
	select {
	case result := <-answer:
		api.Success(c, http.StatusOK, result)
	case <-time.After(dirsWait):
		api.Abort(c, silentHarness)
	case <-c.Request.Context().Done():
	}
}

// dirsListed takes a Harness's answer to a folder listing.
func (s *Service) dirsListed(result wire.DirResult) {
	s.dirs.mu.Lock()
	answer := s.dirs.pending[result.RequestID]
	s.dirs.mu.Unlock()
	if answer != nil {
		answer <- result
	}
}
