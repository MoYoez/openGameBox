package web

import (
	"embed"
	"io/fs"
	"net/http"

	"github.com/gin-gonic/gin"
)

//go:embed dist/index.html dist/assets install.sh install.ps1 install.md
var frontend embed.FS

func RegisterRoutes(router *gin.Engine) error {
	assets, err := fs.Sub(frontend, "dist/assets")
	if err != nil {
		return err
	}
	index, err := frontend.ReadFile("dist/index.html")
	if err != nil {
		return err
	}
	page := func(c *gin.Context) {
		c.Data(http.StatusOK, "text/html; charset=utf-8", index)
	}
	router.GET("/", page)
	router.GET("/projects/:id", page)
	router.GET("/orgs/:id", page)
	router.GET("/admin", page)
	router.GET("/c/:token", page)
	router.GET("/share/:token", page)
	router.StaticFileFS("/install.sh", "install.sh", http.FS(frontend))
	router.StaticFileFS("/install.ps1", "install.ps1", http.FS(frontend))
	router.StaticFileFS("/install.md", "install.md", http.FS(frontend))
	router.StaticFS("/assets", http.FS(assets))
	return nil
}
