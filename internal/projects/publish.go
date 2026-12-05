package projects

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"html/template"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/auth"
	"github.com/MoYoez/openGameBox/internal/repo"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// Publication is a public link for players: /p/{token}/ plays one version of the game,
// with or without the cheat panel. Updating it moves the same link to another version.
type Publication struct {
	Token     string    `json:"token" gorm:"primaryKey"`
	ProjectID uint64    `json:"-" gorm:"not null;index"`
	VersionID string    `json:"versionId" gorm:"not null"`
	Cheats    bool      `json:"cheats" gorm:"not null"`
	CreatedBy uint64    `json:"-" gorm:"not null"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// shareCookie keeps a share link's token for the files a game loads under /play, which carry no header.
const shareCookie = "ogb_share"

var (
	notPlayable        = api.Problem{Status: http.StatusConflict, Message: "这一版还不能玩，不能发布。"}
	missingPublication = api.Problem{Status: http.StatusNotFound, Message: "这个发布不存在或已经撤回。"}
)

// play serves a version's build to members and share-link holders. A share token given in the
// query is kept in a cookie scoped to this project's builds, so the game's own files load too.
func (h handler) play(c *gin.Context) {
	project := c.GetUint64("projectID")
	sha, err := h.repos.CommitID(c.Request.Context(), project, c.Param("version"))
	if err != nil {
		api.Abort(c, err)
		return
	}
	if token := c.Query("share"); token != "" {
		c.SetSameSite(http.SameSiteLaxMode)
		c.SetCookie(shareCookie, token, 0, "/play/"+strconv.FormatUint(project, 10)+"/", "", false, true)
	}
	h.repos.ServeArtifact(c, project, sha, c.Param("file"))
}

func (h handler) listPublications(c *gin.Context) {
	list := []Publication{}
	if err := h.db.WithContext(c.Request.Context()).Order("created_at").Find(&list, "project_id = ?", c.GetUint64("projectID")).Error; err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusOK, list)
}

// publishable reads the request body and resolves the version, which must have a build.
func (h handler) publishable(c *gin.Context) (string, bool, bool) {
	var in struct {
		VersionID string `json:"versionId"`
		Cheats    bool   `json:"cheats"`
	}
	if !RequireRole(c, RoleAdmin) || !api.ReadJSON(c, &in) {
		return "", false, false
	}
	project := c.GetUint64("projectID")
	sha, err := h.repos.CommitID(c.Request.Context(), project, in.VersionID)
	if err != nil {
		api.Abort(c, err)
		return "", false, false
	}
	built, err := h.repos.HasArtifact(project, sha)
	if err != nil {
		api.Abort(c, err)
		return "", false, false
	}
	if !built {
		api.Abort(c, notPlayable)
		return "", false, false
	}
	return sha, in.Cheats, true
}

func (h handler) createPublication(c *gin.Context) {
	sha, cheats, ok := h.publishable(c)
	if !ok {
		return
	}
	var buf [16]byte
	rand.Read(buf[:])
	p := Publication{Token: hex.EncodeToString(buf[:]), ProjectID: c.GetUint64("projectID"), VersionID: sha, Cheats: cheats, CreatedBy: auth.Current(c).ID}
	if err := h.db.WithContext(c.Request.Context()).Create(&p).Error; err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusCreated, p)
}

func (h handler) updatePublication(c *gin.Context) {
	sha, cheats, ok := h.publishable(c)
	if !ok {
		return
	}
	db := h.db.WithContext(c.Request.Context())
	var p Publication
	err := db.Take(&p, "token = ? AND project_id = ?", c.Param("token"), c.GetUint64("projectID")).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		err = missingPublication
	}
	if err != nil {
		api.Abort(c, err)
		return
	}
	p.VersionID, p.Cheats = sha, cheats
	if err = db.Save(&p).Error; err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusOK, p)
}

func (h handler) removePublication(c *gin.Context) {
	if !RequireRole(c, RoleAdmin) {
		return
	}
	result := h.db.WithContext(c.Request.Context()).Delete(&Publication{}, "token = ? AND project_id = ?", c.Param("token"), c.GetUint64("projectID"))
	if result.Error != nil {
		api.Abort(c, result.Error)
		return
	}
	if result.RowsAffected == 0 {
		api.Abort(c, missingPublication)
		return
	}
	api.Success(c, http.StatusOK, nil)
}

// published answers /p/{token}/: the player page at the root, the game's build under game/.
func (h handler) published(c *gin.Context) {
	ctx := c.Request.Context()
	var p Publication
	err := h.db.WithContext(ctx).Take(&p, "token = ?", c.Param("token")).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		err = missingPublication
	}
	if err != nil {
		api.Abort(c, err)
		return
	}
	file := c.Param("file")
	if rest, ok := strings.CutPrefix(file, "/game/"); ok {
		h.repos.ServeArtifact(c, p.ProjectID, p.VersionID, rest)
		return
	}
	if file != "/" {
		api.Abort(c, missingPublication)
		return
	}
	var project Project
	if err = h.db.WithContext(ctx).Take(&project, "id = ?", p.ProjectID).Error; err != nil {
		api.Abort(c, err)
		return
	}
	text, err := h.repos.FileText(ctx, p.ProjectID, p.VersionID, repo.BuildFile)
	if err != nil {
		api.Abort(c, err)
		return
	}
	cfg, err := repo.ParseBuild([]byte(text))
	if err != nil {
		api.Abort(c, err)
		return
	}
	c.Header("Content-Type", "text/html; charset=utf-8")
	c.Header("Cache-Control", "no-cache")
	if err = playerPage.Execute(c.Writer, gin.H{"Name": project.Name, "Cheats": cfg.Cheats, "Panel": p.Cheats, "Viewport": cfg.Viewport}); err != nil {
		api.Abort(c, err)
	}
}

// playerPage frames the game, at its recommended size scaled to fit the window when it declares one,
// and for a publication with cheats adds a collapsible panel that drives them through the same
// bridge messages as the studio's play page.
var playerPage = template.Must(template.New("player").Parse(`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{.Name}}</title>
<style>
  html, body { margin: 0; height: 100%; background: #0f1115; font-family: system-ui, "Noto Sans SC", sans-serif; }
  iframe { display: block; width: 100%; height: 100%; border: 0; }
  iframe[data-fixed] { position: fixed; top: 50%; left: 50%; transform-origin: center; }
  .cheats { position: fixed; top: 12px; right: 12px; display: flex; flex-direction: column; align-items: flex-end; gap: 8px; }
  .cheats button { border: 0; border-radius: 999px; padding: 6px 14px; font: inherit; font-size: 13px; cursor: pointer; background: #ffffffe6; color: #1f2937; box-shadow: 0 2px 8px #0005; }
  .cheats button[aria-pressed="true"] { background: #facc15; color: #111827; }
  .cheat-list { display: none; flex-direction: column; align-items: stretch; gap: 6px; padding: 10px; border-radius: 14px; background: #111827e6; }
  .cheats[data-open] .cheat-list { display: flex; }
  .cheat-list button { border-radius: 8px; text-align: left; }
</style>
</head>
<body>
<iframe id="game" src="game/" title="{{.Name}}" allow="fullscreen; gamepad; autoplay"{{with .Viewport}} data-fixed style="width: {{.Width}}px; height: {{.Height}}px"{{end}}></iframe>
{{with .Viewport}}<script>
  // The game is laid out at its recommended size and scaled, up or down, to fit the window.
  const frame = document.getElementById('game')
  const fit = () => { frame.style.transform = 'translate(-50%, -50%) scale(' + Math.min(innerWidth / {{.Width}}, innerHeight / {{.Height}}) + ')' }
  addEventListener('resize', fit)
  fit()
</script>{{end}}
{{if .Panel}}<div class="cheats" id="cheats">
  <button type="button" id="toggle" aria-expanded="false">金手指</button>
  <div class="cheat-list">
    {{range .Cheats}}<button type="button" data-id="{{.ID}}" data-kind="{{.Kind}}"{{if eq .Kind "toggle"}} aria-pressed="false"{{end}}>{{.Name}}</button>
    {{end}}
  </div>
</div>
<script>
  const game = document.getElementById('game')
  const panel = document.getElementById('cheats')
  const send = (id, kind, value) => game.contentWindow.postMessage({ source: 'opengamebox-studio', type: 'cheat', id, kind, value }, '*')
  document.getElementById('toggle').addEventListener('click', event => {
    const open = !panel.hasAttribute('data-open')
    panel.toggleAttribute('data-open', open)
    event.currentTarget.setAttribute('aria-expanded', open)
  })
  for (const button of panel.querySelectorAll('[data-id]')) button.addEventListener('click', () => {
    const { id, kind } = button.dataset
    if (kind === 'action') return send(id, kind)
    const on = button.getAttribute('aria-pressed') !== 'true'
    button.setAttribute('aria-pressed', on)
    send(id, kind, on)
  })
  // A reloaded game starts with every toggle off, so the ones that are on are sent again.
  addEventListener('message', event => {
    if (event.source !== game.contentWindow || event.data?.source !== 'opengamebox-game' || event.data.type !== 'ready') return
    for (const button of panel.querySelectorAll('[aria-pressed="true"]')) send(button.dataset.id, 'toggle', true)
  })
</script>{{end}}
</body>
</html>
`))
