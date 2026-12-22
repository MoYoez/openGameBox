package collab

import (
	"time"

	"github.com/MoYoez/openGameBox/internal/wire"
)

type MessageAuthor struct {
	Kind      string `json:"kind"`
	Name      string `json:"name"`
	AuthorID  uint64 `json:"authorId,omitempty"`
	HarnessID string `json:"harnessId,omitempty"`
	AgentID   string `json:"agentId,omitempty"`
}
type SystemEvent struct {
	Kind        string        `json:"kind"`
	Branch      string        `json:"branch,omitempty"`
	VersionID   string        `json:"versionId,omitempty"`
	SubjectID   string        `json:"subjectId,omitempty"`
	Operation   string        `json:"operation,omitempty"`
	Summary     *wire.Summary `json:"summary,omitempty"`
	CoversUntil uint64        `json:"coversUntil,omitempty"`
	// Resumes is the task a continue event picks up after it ran out of context.
	Resumes uint64 `json:"resumes,omitempty"`
}
type Location struct {
	Path string `json:"path"`
	Line *int   `json:"line,omitempty"`
}
type ToolCallRecord struct {
	ID        string     `json:"toolCallId"`
	Title     string     `json:"title"`
	Kind      string     `json:"kind,omitempty"`
	Status    string     `json:"status"`
	Locations []Location `json:"locations,omitempty"`
	Command   string     `json:"command,omitempty"`
	Input     string     `json:"input,omitempty"`
	Output    string     `json:"output,omitempty"`
}
type Message struct {
	ConversationID uint64            `json:"conversationId" gorm:"not null;default:0;index"`
	Event          *SystemEvent      `json:"event" gorm:"serializer:json"`
	Targets        []wire.TargetNote `json:"targets" gorm:"serializer:json;not null;default:'[]'"`
	ID             uint64            `json:"id" gorm:"primaryKey"`
	ProjectID      uint64            `json:"-" gorm:"not null;index"`
	Author         MessageAuthor     `json:"author" gorm:"serializer:json;not null"`
	ReplyToID      *uint64           `json:"replyToId"`
	Text           string            `json:"text" gorm:"not null"`
	// Parts is an Agent-mode reply split where the Agent called tools, one bubble each; Text joins them.
	Parts       []string          `json:"parts" gorm:"serializer:json;not null;default:'[]'"`
	Mode        *string           `json:"mode"`
	Attachments []wire.Attachment `json:"attachments" gorm:"serializer:json;not null;default:'[]'"`
	Target      *wire.Target      `json:"-" gorm:"serializer:json"`
	Plan        *wire.Plan        `json:"plan" gorm:"serializer:json"`
	CreatedAt   time.Time         `json:"createdAt"`
	// Streamed counts the chunks the running task has streamed into the message, 0 once it ends. Pages use it to apply message.appended in order.
	Streamed uint64 `json:"streamed" gorm:"-"`
}
type Task struct {
	ConversationID uint64            `json:"conversationId" gorm:"not null;default:0;index"`
	ToolCalls      []ToolCallRecord  `json:"toolCalls" gorm:"serializer:json;not null;default:'[]'"`
	Options        map[string]string `json:"options" gorm:"serializer:json"`
	PermissionMode string            `json:"permissionMode" gorm:"not null;default:''"`
	// Plain keeps that the request came from simple mode, so the Agent answers in everyday words.
	Plain bool `json:"-" gorm:"not null;default:false"`
	// ToolSession is the session the Agent's studio tools act in, as the author whose request the task answers.
	ToolSession   string  `json:"-" gorm:"not null;default:''"`
	CoversUntil   uint64  `json:"-"`
	ID            uint64  `json:"id" gorm:"primaryKey"`
	ProjectID     uint64  `json:"-" gorm:"not null;index"`
	Kind          string  `json:"kind" gorm:"not null"`
	HarnessID     string  `json:"harnessId" gorm:"not null"`
	AgentID       string  `json:"agentId" gorm:"not null"`
	MessageID     *uint64 `json:"messageId" gorm:"index:confirmed_plan,unique,where:kind = 'build'"`
	Operation     string  `json:"operation,omitempty"`
	SubjectID     string  `json:"subjectId,omitempty"`
	BaseVersionID string  `json:"baseVersionId"`
	Branch        string  `json:"branch"`
	// BranchNumber is reserved for a new branch the Agent names when it finishes.
	BranchNumber    uint64           `json:"-"`
	ExpectedTip     string           `json:"-"`
	State           string           `json:"state" gorm:"not null"`
	ResultVersionID string           `json:"resultVersionId,omitempty"`
	ErrorMessage    string           `json:"errorMessage,omitempty"`
	Permission      *wire.Permission `json:"permission" gorm:"serializer:json"`
	Question        *wire.Question   `json:"question" gorm:"serializer:json"`
	CreatedAt       time.Time        `json:"createdAt"`
	UpdatedAt       time.Time        `json:"updatedAt"`
}

type Terminal struct {
	ID        uint64    `json:"id" gorm:"primaryKey"`
	ProjectID uint64    `json:"-" gorm:"not null;index"`
	Source    string    `json:"source" gorm:"not null"`
	TaskID    *uint64   `json:"taskId"`
	VersionID string    `json:"versionId" gorm:"not null"`
	HarnessID string    `json:"harnessId" gorm:"not null"`
	AgentID   string    `json:"agentId" gorm:"not null"`
	Command   string    `json:"command" gorm:"not null"`
	Shell     string    `json:"shell" gorm:"not null;default:''"`
	State     string    `json:"state" gorm:"not null"`
	ExitCode  *int      `json:"exitCode"`
	CreatedAt time.Time `json:"createdAt"`
}
