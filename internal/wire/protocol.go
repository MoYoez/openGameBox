package wire

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"

	"github.com/MoYoez/openGameBox/internal/buildinfo"
	"github.com/bytedance/sonic"
	"golang.org/x/net/websocket"
)

type Frame struct {
	Type string          `json:"type"`
	Data json.RawMessage `json:"data"`
}

var Codec = websocket.Codec{
	Marshal: func(v any) ([]byte, byte, error) { b, e := sonic.Marshal(v); return b, websocket.TextFrame, e },
	Unmarshal: func(b []byte, t byte, v any) error {
		if t != websocket.TextFrame {
			return errors.New("expected a JSON text frame")
		}
		return sonic.Unmarshal(b, v)
	},
}

type outgoing struct {
	Type string `json:"type"`
	Data any    `json:"data"`
}

func Send(ws *websocket.Conn, kind string, data any) error {
	return Codec.Send(ws, outgoing{kind, data})
}

// Encode is the text of the frame Send would write.
func Encode(kind string, data any) (string, error) {
	return sonic.MarshalString(outgoing{kind, data})
}

type Agent struct {
	ID      string         `json:"id"`
	Name    string         `json:"name"`
	Skills  []Skill        `json:"skills"`
	Imports []string       `json:"imports"`
	Modes   []Mode         `json:"modes"`
	Shells  []Shell        `json:"shells"`
	Options []ConfigOption `json:"options"`
	// ModelWarning describes a rejected model source when other sources still work.
	ModelWarning string `json:"modelWarning,omitempty"`
	// Permission is the most permissive mode the admin allows for this Agent.
	Permission string `json:"permission"`
}

// PermissionModes lists the modes from the most to the least careful.
var PermissionModes = []string{"ask", "review", "rules", "allow"}

// Allows reports whether an Agent capped at limit may run in mode.
func Allows(limit, mode string) bool {
	at := slices.Index(PermissionModes, mode)
	return at >= 0 && at <= slices.Index(PermissionModes, limit)
}

// ConfigOption is an ACP select config option, such as the model or the reasoning effort.
type ConfigOption struct {
	ID       string        `json:"id"`
	Name     string        `json:"name"`
	Category string        `json:"category,omitempty"`
	Current  string        `json:"current"`
	Values   []ConfigValue `json:"values"`
}
type ConfigValue struct {
	Value       string `json:"value"`
	Name        string `json:"name"`
	Group       string `json:"group,omitempty"`
	Description string `json:"description,omitempty"`
}

// Valid reports whether every chosen value is one this Agent offers.
func (a Agent) Valid(chosen map[string]string) bool {
	if a.ModelWarning != "" {
		for _, o := range a.Options {
			if o.Category == "model" && o.Current == "" && chosen[o.ID] == "" {
				return false
			}
		}
	}
	for id, value := range chosen {
		i := slices.IndexFunc(a.Options, func(o ConfigOption) bool { return o.ID == id })
		if i < 0 || !slices.ContainsFunc(a.Options[i].Values, func(v ConfigValue) bool { return v.Value == value }) {
			return false
		}
	}
	return true
}

type Mode struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}
type Hello struct {
	Agents    []Agent         `json:"agents"`
	Build     *buildinfo.Info `json:"build,omitempty"`
	Platform  string          `json:"platform,omitempty"`
	Sandboxes []string        `json:"sandboxes,omitempty"`
	Shells    []Shell         `json:"shells,omitempty"`
	// Installed lists the Agent presets whose programs are on this machine, as the first hello reports them.
	Installed []string `json:"installed,omitempty"`
	// ProbeErrors is keyed by Agent ID and belongs to this config revision.
	ProbeErrors map[string]string `json:"probeErrors,omitempty"`
	// GVisor is the gVisor precheck, as the first hello reports it.
	GVisor   []Check `json:"gvisor,omitempty"`
	ConfigID uint64  `json:"configId,omitempty"`
}

// Check is one item of the gVisor precheck. Detail is what was found, or what to do when OK is false.
type Check struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	OK     bool   `json:"ok"`
	Detail string `json:"detail"`
}

// GVisorInstallable reports whether the one-click install can help: the system meets gVisor's
// requirements and runsc is missing or not registered with the container engine.
func GVisorInstallable(checks []Check) bool {
	missing := false
	for _, c := range checks {
		switch c.ID {
		case "linux", "arch", "kernel", "engine":
			if !c.OK {
				return false
			}
		case "runsc", "runtime":
			missing = missing || !c.OK
		}
	}
	return missing
}

// GVisorResult ends a gVisor install with the machine's sandboxes and precheck afterwards, and
// the reason when it failed.
type GVisorResult struct {
	Sandboxes []string `json:"sandboxes"`
	GVisor    []Check  `json:"gvisor"`
	Error     string   `json:"error,omitempty"`
}
type Shell struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}
type Skill struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
}
type Box struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}
type ElementInfo struct {
	Selector string `json:"selector"`
	Tag      string `json:"tag"`
	Text     string `json:"text"`
	HTML     string `json:"html"`
	Box      Box    `json:"box"`
	Point    *Point `json:"point,omitempty"` // where a canvas was clicked, in percent of the game screen
}
type Point struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// Object3D is a Three.js object picked in the play page.
type Object3D struct {
	Name       string             `json:"name"`
	Type       string             `json:"type"`
	Geometry   string             `json:"geometry,omitempty"`
	Parameters map[string]float64 `json:"parameters,omitempty"`
	Color      string             `json:"color,omitempty"`
	Texture    string             `json:"texture,omitempty"`
	Model      string             `json:"model,omitempty"`    // the model file it was loaded from
	Instance   *int               `json:"instance,omitempty"` // which one of an InstancedMesh or BatchedMesh
	Position   [3]float64         `json:"position"`           // in the world
	Point      [3]float64         `json:"point"`              // where the click hit it, in the world
	Box        Box                `json:"box"`
	Chain      []ObjectNode       `json:"chain"` // from the object up to the scene's child
}
type ObjectNode struct {
	Name    string       `json:"name"`
	Type    string       `json:"type"`
	Created []SourceLine `json:"created"` // innermost call first; empty when only library code made it
	Added   []SourceLine `json:"added"`
}
type SourceLine struct {
	Path   string `json:"path"`
	Line   int    `json:"line"`
	Column int    `json:"column"`
	Code   string `json:"code"`
	Built  bool   `json:"built,omitempty"` // a place in the build, which has no source map
}
type Attachment struct {
	Kind      string `json:"kind"`
	Name      string `json:"name,omitempty"`
	URL       string `json:"url,omitempty"`
	ID        string `json:"id,omitempty"`
	VersionID string `json:"versionId,omitempty"`
	Path      string `json:"path,omitempty"`
	Source    string `json:"source,omitempty"`
	Title     string `json:"title,omitempty"`
}
type PlanEntry struct {
	Content  string   `json:"content"`
	Priority string   `json:"priority"`
	Status   string   `json:"status"`
	Detail   string   `json:"detail,omitempty"`
	Files    []string `json:"files,omitempty"`
}
type Plan struct {
	State      string      `json:"state"`
	Summary    string      `json:"summary,omitempty"`
	Entries    []PlanEntry `json:"entries"`
	Risks      []string    `json:"risks,omitempty"`
	Acceptance []string    `json:"acceptance,omitempty"`
	Document   string      `json:"document,omitempty"`
	EditedBy   *uint64     `json:"editedBy,omitempty"`
}
type Target struct {
	Kind      string         `json:"kind"`
	VersionID string         `json:"versionId"`
	Element   *ElementInfo   `json:"element,omitempty"`
	Elements  *[]ElementInfo `json:"elements,omitempty"`
	Object    *Object3D      `json:"object,omitempty"`
	Region    *Box           `json:"region,omitempty"`
	X         *int           `json:"x,omitempty"`
	Y         *int           `json:"y,omitempty"`
	Path      string         `json:"path,omitempty"`
}
type TargetNote struct {
	Target        *Target `json:"target"`
	Comment       string  `json:"comment"`
	ScreenshotURL string  `json:"screenshotUrl,omitempty"`
}
type Option struct {
	OptionID string `json:"optionId"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
}
type Permission struct {
	// Reason is why the automatic review passed the request on to the author.
	Reason    string          `json:"reason,omitempty"`
	RequestID string          `json:"requestId,omitempty"`
	ToolCall  json.RawMessage `json:"toolCall,omitempty"`
	Options   []Option        `json:"options,omitempty"`
}
type Answer struct {
	TaskID    uint64 `json:"taskId"`
	RequestID string `json:"requestId"`
	OptionID  string `json:"optionId,omitempty"`
	// Answers are the author's words for each question of a Question, empty where the choice is left to the Agent.
	Answers []string `json:"answers,omitempty"`
}

// Question is what the Agent asks the author before it goes on.
type Question struct {
	RequestID string         `json:"requestId,omitempty"`
	Questions []QuestionItem `json:"questions"`
}
type QuestionItem struct {
	Question string           `json:"question"`
	Multiple bool             `json:"multiple,omitempty"`
	Options  []QuestionOption `json:"options"`
}
type QuestionOption struct {
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
}
type Summary struct {
	Goal      string   `json:"goal"`
	Decisions []string `json:"decisions"`
	Done      []string `json:"done"`
	Open      []string `json:"open"`
	Files     []string `json:"files"`
}

func (s *Summary) Valid() bool {
	return s != nil && s.Goal != "" && s.Decisions != nil && s.Done != nil && s.Open != nil && s.Files != nil
}

type History struct {
	Author string `json:"author"`
	Text   string `json:"text"`
}
type Input struct {
	Targets       []TargetNote    `json:"targets,omitempty"`
	Attachments   []Attachment    `json:"attachments,omitempty"`
	Text          string          `json:"text,omitempty"`
	History       []History       `json:"history,omitempty"`
	Request       string          `json:"request,omitempty"`
	Plan          *Plan           `json:"plan,omitempty"`
	Document      string          `json:"document,omitempty"`
	Project       *ProjectContext `json:"project,omitempty"`
	Target        *Target         `json:"target,omitempty"`
	ScreenshotURL string          `json:"screenshotUrl,omitempty"`
	Operation     string          `json:"operation,omitempty"`
	SubjectID     string          `json:"subjectId,omitempty"`
	// Plain asks the Agent to answer in everyday words: the author works in simple mode.
	Plain bool `json:"plain,omitempty"`
}

// ProjectContext is the project's idea and starting material, sent with the first round of each conversation.
type ProjectContext struct {
	Description string       `json:"description"`
	Attachments []Attachment `json:"attachments"`
}
type Assignment struct {
	ConversationID uint64 `json:"conversationId"`
	ID             uint64 `json:"id"`
	Kind           string `json:"kind"`
	ProjectID      uint64 `json:"projectId"`
	AgentID        string `json:"agentId"`
	Repo           string `json:"repo"`
	// Transfer authorizes the runner's Git and file requests for this assignment only.
	Transfer      string `json:"transfer"`
	BaseVersionID string `json:"baseVersionId"`
	Branch        string `json:"branch"`
	// BranchNumber, with an empty Branch, opens a new feature branch the Agent names: opengamebox-feat/<name>-<number>.
	BranchNumber uint64 `json:"branchNumber,omitempty"`
	ExpectedTip  string `json:"expectedTip"`
	Input        Input  `json:"input"`
	// Session is the studio session the Agent's tools call the core with, as the author of the request.
	Session string `json:"session,omitempty"`
	// Options are the author's choices for this task, applied over the Agent's configured defaults.
	Options        map[string]string `json:"options,omitempty"`
	PermissionMode string            `json:"permissionMode"`
	// Assets are the library assets of the project, its org and the author, listed for the Agent.
	Assets []AssetRef `json:"assets,omitempty"`
	// WorkDir is the folder on the Harness's machine the project chose to work in, or empty for the Harness's own.
	WorkDir string `json:"workDir,omitempty"`
	// Server is the server the project runs on. When set, the Agent runs there over SSH whatever its sandbox.
	Server *Remote `json:"server,omitempty"`
}
type Report struct {
	Summary   *Summary        `json:"summary,omitempty"`
	Plan      *Plan           `json:"plan,omitempty"`
	TaskID    uint64          `json:"taskId"`
	VersionID string          `json:"versionId,omitempty"`
	Error     string          `json:"error,omitempty"`
	Update    json.RawMessage `json:"update,omitempty"`
	// Overflow reports that the Agent ran out of context mid-turn; Progress is the commit that saved its changes so far.
	Overflow bool   `json:"overflow,omitempty"`
	Progress string `json:"progress,omitempty"`
	// Title is the conversation title a title task produced.
	Title string `json:"title,omitempty"`
	// Stopped reports that the author stopped the task before it finished.
	Stopped bool `json:"stopped,omitempty"`
	// Branch is the feature branch the Agent named, for a task that opened one.
	Branch   string    `json:"branch,omitempty"`
	Question *Question `json:"question,omitempty"`
	Permission
}

type TerminalStart struct {
	TerminalID uint64       `json:"terminalId"`
	ProjectID  uint64       `json:"projectId"`
	Transfer   string       `json:"transfer"`
	AgentID    string       `json:"agentId"`
	VersionID  string       `json:"versionId"`
	Shell      string       `json:"shell"`
	Size       TerminalSize `json:"size"`
	// WorkDir and Server are as in Assignment.
	WorkDir string  `json:"workDir,omitempty"`
	Server  *Remote `json:"server,omitempty"`
}

// TerminalSize is the window of an author session in character cells.
type TerminalSize struct {
	Cols int `json:"cols"`
	Rows int `json:"rows"`
}
type TerminalResize struct {
	TerminalID uint64 `json:"terminalId"`
	TerminalSize
}
type TerminalInput struct {
	TerminalID uint64 `json:"terminalId"`
	Data       string `json:"data"`
}
type TerminalOpened struct {
	RequestID string `json:"requestId"`
	TaskID    uint64 `json:"taskId"`
	Command   string `json:"command"`
	VersionID string `json:"versionId"`
}
type TerminalBound struct {
	RequestID  string `json:"requestId"`
	TerminalID uint64 `json:"terminalId"`
}
type TerminalOutput struct {
	TerminalID uint64 `json:"terminalId"`
	Data       string `json:"data"`
}
type TerminalExit struct {
	TerminalID uint64 `json:"terminalId"`
	ExitCode   *int   `json:"exitCode"`
}

// ProposalMarker ends an Agent-mode reply that proposes a plan for the author to confirm instead of making changes.
const ProposalMarker = "[需要确认方案]"

// Remote is an SSH destination where the Harness runs Agents: a remote Agent's, or the server a
// project runs on. WorkDir may start with ~/.
type Remote struct {
	Host    string `yaml:"host" json:"host"`
	Port    int    `yaml:"port" json:"port"`
	User    string `yaml:"user" json:"user"`
	WorkDir string `yaml:"workDir" json:"workDir"`
	// Relay makes the Harness carry the repository to and from the server over SSH, for servers
	// that cannot reach the core; otherwise the server clones from and pushes to the core itself.
	Relay bool `yaml:"relay,omitempty" json:"relay,omitempty"`
	// Password logs in with this password instead of the deploy key.
	Password string `yaml:"password,omitempty" json:"password,omitempty"`
	// Jumps are the hosts the connection passes through, in order, before reaching Host; each logs in on its own.
	Jumps []Hop `yaml:"jumps,omitempty" json:"jumps,omitempty"`
	// Sandbox is how the Agent runs on the server: local (empty), docker or isolated (gVisor), the
	// containers from Image, which the deployer prepares on the server.
	Sandbox string `yaml:"sandbox,omitempty" json:"sandbox,omitempty"`
	Image   string `yaml:"image,omitempty" json:"image,omitempty"`
}

// Hop is a host an SSH connection passes through; without Password it logs in with the deploy key.
type Hop struct {
	Host     string `yaml:"host" json:"host"`
	Port     int    `yaml:"port" json:"port"`
	User     string `yaml:"user" json:"user"`
	Password string `yaml:"password,omitempty" json:"password,omitempty"`
}

func (h Hop) valid() bool { return h.Host != "" && h.User != "" && h.Port >= 1 && h.Port <= 65535 }

// Valid reports whether every field of the destination is filled in.
func (r Remote) Valid() bool {
	for _, hop := range r.Jumps {
		if !hop.valid() {
			return false
		}
	}
	sandbox := r.Sandbox == "" || ((r.Sandbox == "docker" || r.Sandbox == "isolated") && r.Image != "")
	return sandbox && r.WorkDir != "" && Hop{Host: r.Host, Port: r.Port, User: r.User}.valid()
}

// Challenge is the first frame on a runner's connection. The runner answers it with Auth, the
// challenge sealed with its long-term key (runnerkey.Answer).
type Challenge struct {
	Challenge []byte `json:"challenge"`
}
type Auth struct {
	Answer []byte `json:"answer"`
}

// FeaturePrefix starts every branch work lands on before the author merges it into main.
const FeaturePrefix = "opengamebox-feat/"

// FeatureName is the English name of a feature branch: two to five lowercase words joined by hyphens.
var FeatureName = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+){1,4}$`)

// FeatureNameLimit is the longest feature name, in characters.
const FeatureNameLimit = 30

// FeatureBranch is the branch a task opens for the feature name, numbered to stay unique.
func FeatureBranch(name string, n uint64) string {
	return fmt.Sprintf("%s%s-%d", FeaturePrefix, name, n)
}

// AssetRef is a library asset a task may use: the Agent downloads it from URL on the core.
type AssetRef struct {
	Name string `json:"name"`
	Kind string `json:"kind"`
	URL  string `json:"url"`
}

// DirList asks a Harness for the folders in Path on its machine, or on Server when set; an empty Path is the home folder.
type DirList struct {
	RequestID string  `json:"requestId"`
	Path      string  `json:"path"`
	Server    *Remote `json:"server,omitempty"`
}

// DirResult is the folder listed, as an absolute path, and its subfolders' names; Error says why it could not be read.
type DirResult struct {
	RequestID string   `json:"requestId"`
	Path      string   `json:"path"`
	Dirs      []string `json:"dirs"`
	Error     string   `json:"error,omitempty"`
}
