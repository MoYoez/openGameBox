package collab

import (
	"log"
	"sync"

	"github.com/MoYoez/openGameBox/internal/auth"
	"github.com/MoYoez/openGameBox/internal/projects"
	"github.com/bytedance/sonic"
	"github.com/gin-gonic/gin"
	"golang.org/x/net/websocket"
)

// The live room of a project carries what collaborators do right now: who is here, where their
// pointer is, what they look at, and the Yjs edits of the files they edit together. The core only
// relays these; for each open document it keeps the edits received so far, so a late joiner
// catches up, and it names the first joiner as the one who loads the file's text into the document.

var peerColors = []string{"#0284c7", "#db2777", "#16a34a", "#ea580c", "#7c3aed", "#0d9488", "#ca8a04", "#dc2626"}

type livePeer struct {
	ID    uint64 `json:"id"`
	Name  string `json:"name"`
	UUID  string `json:"uuid"`
	Color string `json:"color"`
	// AvatarURL is the author's picture, null when they have none, as in their profile.
	AvatarURL *string `json:"avatarUrl"`
	ws        *websocket.Conn
	docs      map[string]bool
	// editor is false for someone who may only read the project; seeding marks the document a reader fills with the file's text.
	editor  bool
	seeding map[string]bool
}

type liveDoc struct {
	updates []string // base64 Yjs updates in arrival order
	seeded  bool
}

type liveRoom struct {
	peers map[uint64]*livePeer
	docs  map[string]*liveDoc
}

type liveRooms struct {
	mu    sync.Mutex
	next  uint64
	rooms map[uint64]*liveRoom
}

// liveMessage is one frame in either direction. Peer is set by the core on relayed frames.
type liveMessage struct {
	Type    string                 `json:"type"`
	Peer    uint64                 `json:"peer,omitempty"`
	Doc     string                 `json:"doc,omitempty"`
	Update  string                 `json:"update,omitempty"`
	Updates []string               `json:"updates,omitempty"`
	Seed    bool                   `json:"seed,omitempty"`
	Data    sonic.NoCopyRawMessage `json:"data,omitempty"`
	Peers   []*livePeer            `json:"peers,omitempty"`
	Self    uint64                 `json:"self,omitempty"`
}

func (l *liveRooms) send(p *livePeer, m liveMessage) {
	b, err := sonic.Marshal(m)
	if err == nil {
		err = websocket.Message.Send(p.ws, string(b))
	}
	if err != nil {
		log.Printf("live send to peer %d: %v", p.ID, err)
		p.ws.Close()
	}
}

// relay sends m to every peer in the room but the sender; with doc set, only to peers in that document.
func (l *liveRooms) relay(room *liveRoom, from *livePeer, m liveMessage) {
	m.Peer = from.ID
	for _, p := range room.peers {
		if p != from && (m.Doc == "" || p.docs[m.Doc]) {
			l.send(p, m)
		}
	}
}

func (l *liveRooms) roster(room *liveRoom) {
	peers := make([]*livePeer, 0, len(room.peers))
	for _, p := range room.peers {
		peers = append(peers, p)
	}
	for _, p := range room.peers {
		l.send(p, liveMessage{Type: "peers", Peers: peers, Self: p.ID})
	}
}

func (l *liveRooms) leaveDoc(room *liveRoom, p *livePeer, doc string) {
	delete(p.docs, doc)
	for _, other := range room.peers {
		if other.docs[doc] {
			return
		}
	}
	delete(room.docs, doc)
}

func (s *Service) live(c *gin.Context) {
	project := projectID(c)
	author := auth.Current(c)
	editor := projects.Role(c) != projects.RoleViewer
	socket(c, func(ws *websocket.Conn) {
		l := s.rooms
		l.mu.Lock()
		l.next++
		me := &livePeer{ID: l.next, Name: author.Name, UUID: author.UUID, Color: peerColors[int(l.next)%len(peerColors)], AvatarURL: auth.ProfileOf(author, nil).AvatarURL, ws: ws, docs: map[string]bool{},
			editor: editor, seeding: map[string]bool{}}
		room := l.rooms[project]
		if room == nil {
			room = &liveRoom{peers: map[uint64]*livePeer{}, docs: map[string]*liveDoc{}}
			l.rooms[project] = room
		}
		room.peers[me.ID] = me
		l.roster(room)
		l.mu.Unlock()
		defer func() {
			l.mu.Lock()
			defer l.mu.Unlock()
			for doc := range me.docs {
				l.leaveDoc(room, me, doc)
			}
			delete(room.peers, me.ID)
			if len(room.peers) == 0 {
				delete(l.rooms, project)
				return
			}
			l.roster(room)
		}()
		for {
			var frame string
			if err := websocket.Message.Receive(ws, &frame); err != nil {
				return
			}
			var m liveMessage
			if err := sonic.UnmarshalString(frame, &m); err != nil {
				log.Printf("live frame from peer %d: %v", me.ID, err)
				return
			}
			l.mu.Lock()
			switch m.Type {
			case "presence":
				l.relay(room, me, liveMessage{Type: "presence", Data: m.Data})
			case "doc.join":
				d := room.docs[m.Doc]
				if d == nil {
					d = &liveDoc{}
					room.docs[m.Doc] = d
				}
				me.docs[m.Doc] = true
				l.send(me, liveMessage{Type: "doc.state", Doc: m.Doc, Updates: d.updates, Seed: !d.seeded})
				me.seeding[m.Doc] = !d.seeded
				d.seeded = true
			case "doc.update":
				if !me.editor && !me.seeding[m.Doc] {
					log.Printf("live: reader %d tried to edit %s", me.ID, m.Doc)
					l.mu.Unlock()
					return
				}
				delete(me.seeding, m.Doc)
				if d := room.docs[m.Doc]; d != nil && me.docs[m.Doc] {
					d.updates = append(d.updates, m.Update)
					l.relay(room, me, liveMessage{Type: "doc.update", Doc: m.Doc, Update: m.Update})
				}
			case "doc.awareness":
				if me.docs[m.Doc] {
					l.relay(room, me, liveMessage{Type: "doc.awareness", Doc: m.Doc, Update: m.Update})
				}
			case "doc.saved":
				if !me.editor {
					log.Printf("live: reader %d tried to save %s", me.ID, m.Doc)
					l.mu.Unlock()
					return
				}
				// The saved text is now a version of its own; everyone in the document moves to it.
				l.relay(room, me, liveMessage{Type: "doc.saved", Doc: m.Doc, Data: m.Data})
				for _, p := range room.peers {
					delete(p.docs, m.Doc)
				}
				delete(room.docs, m.Doc)
			case "doc.leave":
				l.leaveDoc(room, me, m.Doc)
			}
			l.mu.Unlock()
		}
	})
}
