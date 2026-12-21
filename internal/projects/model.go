package projects

import (
	"time"

	"github.com/MoYoez/openGameBox/internal/wire"
)

// Usage is the Agent's latest report of the conversation's context window, in tokens.
type Usage struct {
	Used  int64 `json:"used"`
	Limit int64 `json:"limit"`
}

type Conversation struct {
	ID               uint64    `json:"id" gorm:"primaryKey"`
	ProjectID        uint64    `json:"-" gorm:"not null;index"`
	Title            string    `json:"title" gorm:"not null"`
	Pinned           bool      `json:"pinned" gorm:"not null;default:false"`
	SeedID           *uint64   `json:"seedId"`
	SummaryMessageID *uint64   `json:"-"`
	Usage            *Usage    `json:"usage" gorm:"serializer:json"`
	CreatedAt        time.Time `json:"createdAt"`
	UpdatedAt        time.Time `json:"updatedAt"`
}

type Project struct {
	ID          uint64    `json:"id" gorm:"primaryKey"`
	Name        string    `json:"name" gorm:"not null"`
	Description string    `json:"description" gorm:"not null"`
	CoverURL    string    `json:"coverUrl,omitempty" gorm:"not null;default:''"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
	NextDraft   uint64    `json:"-" gorm:"not null;default:1"`
	// OrgID is the org the project belongs to; its members' org roles apply here.
	OrgID *uint64 `json:"orgId" gorm:"index"`
	// The author's starting material. Agents receive it with Description in each conversation's first round.
	Attachments []wire.Attachment `json:"attachments" gorm:"serializer:json;not null;default:'[]'"`
	// WorkDir is the folder on the Harness's machine where Agents work on the project; empty uses the Harness's own.
	WorkDir string `json:"workDir" gorm:"not null;default:''"`
	// Server is where the project's Agents run over SSH, whatever their own sandbox; nil runs them as configured.
	Server *wire.Remote `json:"server" gorm:"serializer:json"`
}
