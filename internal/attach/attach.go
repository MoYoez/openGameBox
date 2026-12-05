// Package attach stores the image, upload and link attachments of messages and projects.
package attach

import (
	"fmt"
	"mime"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/wire"
)

// Input is an attachment as the browser submits it. Image and upload carry their bytes.
type Input struct {
	wire.Attachment
	MIME string `json:"mime"`
	Data []byte `json:"data"`
}

const imageLimit = 5 << 20

var imageTooLarge = api.Problem{Status: 400, Message: "单张图片不能超过 5 MB。"}
var invalidImportURL = api.Problem{Status: 400, Message: "链接格式不对。"}
var Invalid = api.Problem{Status: 400, Message: "请提供有效的附件。"}
var figmaLink = regexp.MustCompile(`^https://(www\.)?figma\.com/(design|file|proto)/[^/?#]+`)

// Dir is {dataDir}/attachments.
func Dir(dataDir string) string { return filepath.Join(dataDir, "attachments") }

// File writes an image or upload to {dataDir}/attachments/<base>, adding the image's
// extension, and returns it as stored with its URL under urlPrefix. The written path
// is appended to files so a failed transaction can remove it.
func File(dataDir, base, urlPrefix string, in Input, files *[]string) (wire.Attachment, error) {
	a := wire.Attachment{Kind: in.Kind, Name: in.Name}
	if in.Name == "" || len(in.Data) == 0 {
		return a, Invalid
	}
	name := base
	switch in.Kind {
	case "image":
		if len(in.Data) > imageLimit {
			return a, imageTooLarge
		}
		exts, err := mime.ExtensionsByType(in.MIME)
		if err != nil || !strings.HasPrefix(in.MIME, "image/") || len(exts) == 0 {
			return a, Invalid
		}
		ext := strings.ToLower(filepath.Ext(in.Name))
		if mime.TypeByExtension(ext) != in.MIME {
			ext = exts[0]
		}
		name += ext
	case "upload":
	default:
		return a, Invalid
	}
	path := filepath.Join(Dir(dataDir), name)
	*files = append(*files, path)
	if err := os.WriteFile(path, in.Data, 0644); err != nil {
		return a, err
	}
	a.URL = fmt.Sprintf("%s/%s", urlPrefix, name)
	return a, nil
}

// Link keeps a Figma link as submitted.
func Link(in Input) (wire.Attachment, error) {
	if in.Source != "figma" || !figmaLink.MatchString(in.URL) {
		return wire.Attachment{}, invalidImportURL
	}
	return wire.Attachment{Kind: "link", Source: in.Source, URL: in.URL, Title: in.Title}, nil
}

// Remove deletes files written for a request that failed.
func Remove(files []string) {
	for _, file := range files {
		_ = os.Remove(file)
	}
}
