package harness

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/MoYoez/openGameBox/internal/wire"
	acp "github.com/coder/acp-go-sdk"
)

func (t *execution) downloadImage(ctx context.Context, url string) (acp.ContentBlock, error) {
	b, mt, err := t.download(ctx, url)
	if err != nil {
		return acp.ContentBlock{}, err
	}
	return acp.ImageBlock(base64.StdEncoding.EncodeToString(b), mt), nil
}

// download reads a core URL and returns its body and media type.
func (t *execution) download(ctx context.Context, url string) ([]byte, string, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", t.r.core.JoinPath(url).String(), nil)
	if err != nil {
		return nil, "", err
	}
	if strings.HasPrefix(url, "/harness/") {
		req.Header.Set("Authorization", "Bearer "+t.task.Transfer)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, "", fmt.Errorf("download %s: %s", url, res.Status)
	}
	b, err := io.ReadAll(res.Body)
	if err != nil {
		return nil, "", err
	}
	mt, _, err := mime.ParseMediaType(res.Header.Get("Content-Type"))
	return b, mt, err
}
func (t *execution) fileAttachment(ctx context.Context, a wire.Attachment) (acp.ContentBlock, error) {
	if a.VersionID == t.task.BaseVersionID {
		return t.resource(a.Path), nil
	}
	// A link to another revision must still read that revision's exact file.
	var block acp.ContentBlock
	if t.remote != nil {
		t.attachmentDir = t.dir + "-attachments"
		dest := path.Join(t.attachmentDir, a.VersionID, a.Path)
		_, err := t.remote.run(ctx, "set -e; mkdir -p "+shellQuote(path.Dir(dest))+"; git -C "+shellQuote(t.dir)+" show "+shellQuote(a.VersionID+":"+a.Path)+" > "+shellQuote(dest))
		if err != nil {
			return block, err
		}
		return fileResource(a.Path, dest), nil
	}
	if _, err := t.attachmentRoot(ctx); err != nil {
		return block, err
	}
	rel := filepath.Join(a.VersionID, filepath.FromSlash(a.Path))
	dest := filepath.Join(t.attachmentDir, rel)
	if err := os.MkdirAll(filepath.Dir(dest), 0755); err != nil {
		return block, err
	}
	f, err := os.Create(dest)
	if err != nil {
		return block, err
	}
	cmd := exec.CommandContext(ctx, "git", "show", a.VersionID+":"+a.Path)
	cmd.Dir = t.dir
	cmd.Stdout = f
	err = cmd.Run()
	closeErr := f.Close()
	if err != nil {
		return block, err
	}
	if closeErr != nil {
		return block, closeErr
	}
	if t.agent.contained() {
		dest = "/attachments/" + filepath.ToSlash(rel)
	}
	return fileResource(a.Path, filepath.ToSlash(dest)), nil
}

// prompt puts skill commands first, then the project context of a conversation's first
// round, the task prompt and the attachments.
func (t *execution) prompt(ctx context.Context) ([]acp.ContentBlock, error) {
	var prefix, projectBlocks, content []acp.ContentBlock
	in := t.task.Input
	for _, a := range in.Attachments {
		if a.Kind == "skill" {
			prefix = append(prefix, acp.TextBlock("/"+a.ID))
			continue
		}
		block, err := t.attachmentBlock(ctx, a)
		if err != nil {
			return nil, err
		}
		content = append(content, block)
	}
	if p := in.Project; p != nil {
		if p.Description != "" {
			projectBlocks = append(projectBlocks, acp.TextBlock("游戏构想：\n"+p.Description))
		}
		for _, a := range p.Attachments {
			block, err := t.attachmentBlock(ctx, a)
			if err != nil {
				return nil, err
			}
			projectBlocks = append(projectBlocks, block)
		}
	}
	blocks, err := t.taskPrompt(ctx)
	if err != nil {
		return nil, err
	}
	if in.Plain {
		blocks = append(blocks, acp.TextBlock(plainPrompt))
	}
	return slices.Concat(prefix, projectBlocks, t.assetBlocks(), blocks, content), nil
}
func (t *execution) attachmentBlock(ctx context.Context, a wire.Attachment) (acp.ContentBlock, error) {
	switch a.Kind {
	case "file":
		return t.fileAttachment(ctx, a)
	case "image":
		return t.downloadImage(ctx, a.URL)
	case "upload":
		return t.downloadResource(ctx, a)
	case "asset":
		return t.assetAttachment(ctx, a)
	case "link":
		return acp.TextBlock(fmt.Sprintf("请用 Figma MCP 的 get_design_context 和 get_screenshot 读取该节点作为设计参考。\n%s\n%s", a.Title, a.URL)), nil
	}
	return acp.ContentBlock{}, fmt.Errorf("unsupported attachment %q", a.Kind)
}

// downloadResource embeds an uploaded file: UTF-8 text as a text resource, anything else as a blob.
func (t *execution) downloadResource(ctx context.Context, a wire.Attachment) (acp.ContentBlock, error) {
	var block acp.ContentBlock
	b, mt, err := t.download(ctx, a.URL)
	if err != nil {
		return block, err
	}
	uri := "attachment:///" + url.PathEscape(a.Name)
	if strings.HasPrefix(mt, "text/") && utf8.Valid(b) {
		return acp.ResourceBlock(acp.EmbeddedResourceResource{TextResourceContents: &acp.TextResourceContents{Uri: uri, MimeType: &mt, Text: string(b)}}), nil
	}
	return acp.ResourceBlock(acp.EmbeddedResourceResource{BlobResourceContents: &acp.BlobResourceContents{Uri: uri, MimeType: &mt, Blob: base64.StdEncoding.EncodeToString(b)}}), nil
}

// attachmentRoot creates the directory for files handed to the Agent outside the worktree.
// A contained Agent sees it as /attachments, so it must exist before the container starts.
func (t *execution) attachmentRoot(ctx context.Context) (string, error) {
	if t.attachmentDir != "" {
		return t.attachmentDir, nil
	}
	if t.remote != nil {
		dir := t.dir + "-attachments"
		if _, err := t.remote.run(ctx, "mkdir -p "+shellQuote(dir)); err != nil {
			return "", err
		}
		t.attachmentDir = dir
		return dir, nil
	}
	dir, err := os.MkdirTemp(filepath.Dir(t.dir), "attachment-")
	if err != nil {
		return "", err
	}
	t.attachmentDir = dir
	return dir, nil
}

// assetAttachment downloads a library asset the author picked next to the worktree, so an Agent that
// cannot reach the core, in a container or on a server, still has it, and tells the Agent where it is.
func (t *execution) assetAttachment(ctx context.Context, a wire.Attachment) (acp.ContentBlock, error) {
	data, _, err := t.download(ctx, a.URL)
	if err != nil {
		return acp.ContentBlock{}, err
	}
	visible, err := t.saveAttachment(ctx, "asset-"+a.ID+"-"+a.Name, data)
	if err != nil {
		return acp.ContentBlock{}, err
	}
	return acp.TextBlock(fmt.Sprintf("作者指定使用资源库里的素材 %s，文件在 %s，复制到工程里合适的素材目录再使用。", a.Name, visible)), nil
}

// writeAttachment stores data as a file the Agent can open and links it.
func (t *execution) writeAttachment(ctx context.Context, name string, data []byte) (acp.ContentBlock, error) {
	visible, err := t.saveAttachment(ctx, name, data)
	if err != nil {
		return acp.ContentBlock{}, err
	}
	return fileResource(name, visible), nil
}

// saveAttachment stores data as a file outside the worktree and returns its path as the Agent sees it.
func (t *execution) saveAttachment(ctx context.Context, name string, data []byte) (string, error) {
	dir, err := t.attachmentRoot(ctx)
	if err != nil {
		return "", err
	}
	if t.remote != nil {
		dest := path.Join(dir, name)
		cmd := t.remote.command(ctx, "cat > "+shellQuote(dest))
		cmd.Stdin = bytes.NewReader(data)
		if out, err := cmd.CombinedOutput(); err != nil {
			return "", fmt.Errorf("write %s: %w: %s", dest, err, out)
		}
		return dest, nil
	}
	if err := os.WriteFile(filepath.Join(dir, name), data, 0644); err != nil {
		return "", err
	}
	if t.agent.contained() {
		return "/attachments/" + name, nil
	}
	return filepath.ToSlash(filepath.Join(dir, name)), nil
}

// supported turns images and embedded resources the Agent did not advertise into resource
// links, which every ACP Agent accepts.
func (t *execution) supported(ctx context.Context, blocks []acp.ContentBlock) ([]acp.ContentBlock, error) {
	out := slices.Clone(blocks)
	for i, b := range out {
		var name string
		var data []byte
		var err error
		switch {
		case b.Image != nil && !t.caps.Image:
			exts, e := mime.ExtensionsByType(b.Image.MimeType)
			if e != nil || len(exts) == 0 {
				return nil, fmt.Errorf("no file extension for image type %q", b.Image.MimeType)
			}
			name = fmt.Sprintf("image-%d%s", i+1, exts[0])
			data, err = base64.StdEncoding.DecodeString(b.Image.Data)
		case b.Resource != nil && !t.caps.EmbeddedContext:
			r := b.Resource.Resource
			uri := ""
			if r.TextResourceContents != nil {
				uri, data = r.TextResourceContents.Uri, []byte(r.TextResourceContents.Text)
			} else {
				uri = r.BlobResourceContents.Uri
				data, err = base64.StdEncoding.DecodeString(r.BlobResourceContents.Blob)
			}
			base, e := url.PathUnescape(path.Base(uri))
			if e != nil {
				return nil, e
			}
			name = fmt.Sprintf("%d-%s", i+1, base)
		default:
			continue
		}
		if err != nil {
			return nil, err
		}
		if out[i], err = t.writeAttachment(ctx, name, data); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// assetBlocks lists the library assets the Agent may download into the project when it needs them, and
// lets an Agent that can generate images add new ones, which the author may then keep in the library.
func (t *execution) assetBlocks() []acp.ContentBlock {
	if t.task.Kind != "build" && t.task.Kind != "target" {
		return nil
	}
	var b strings.Builder
	b.WriteString("需要新的图片素材、而你能生成图片时，可以生成后放进工程里合适的素材目录；作者确认后会把它存进资源库。\n")
	if len(t.task.Assets) == 0 {
		return []acp.ContentBlock{acp.TextBlock(b.String())}
	}
	b.WriteString("资源库里有这些素材可以用。需要时用 curl 下载到工程里合适的素材目录，不需要就不要下载：\n")
	for _, a := range t.task.Assets {
		fmt.Fprintf(&b, "- %s（%s）：%s\n", a.Name, assetKinds[a.Kind], t.r.core.JoinPath(a.URL))
	}
	return []acp.ContentBlock{acp.TextBlock(b.String())}
}

var assetKinds = map[string]string{"image": "图片", "audio": "音频"}
