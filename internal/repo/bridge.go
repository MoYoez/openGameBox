package repo

import (
	"bytes"
	"regexp"
)

// bridgeScript gives the game window.openGameBox. The play page sends the property values
// and cheats the author sets; the game reads them through properties() and cheat().
const bridgeScript = `<script>
(() => {
  const values = {}
  const toggles = {}
  const handlers = {}
  const objects = []
  window.openGameBox = {
    // properties returns the defaults with the studio's values applied, and keeps that object up to date.
    properties(defaults) {
      const object = Object.assign({}, defaults, values)
      objects.push(object)
      return object
    },
    // cheat registers a handler: a toggle cheat receives true or false, an action cheat is called with nothing.
    cheat(id, handler) {
      handlers[id] = handler
      if (id in toggles) handler(toggles[id])
    },
  }
  addEventListener('message', event => {
    const data = event.data
    if (event.source !== parent || !data || data.source !== 'opengamebox-studio') return
    if (data.type === 'property') {
      values[data.key] = data.value
      for (const object of objects) if (data.key in object) object[data.key] = data.value
    }
    if (data.type === 'cheat') {
      if (data.kind === 'toggle') toggles[data.id] = data.value
      if (handlers[data.id]) data.kind === 'toggle' ? handlers[data.id](data.value) : handlers[data.id]()
    }
  })
  parent.postMessage({ source: 'opengamebox-game', type: 'ready' }, '*')
})()
</script>
`

var headTag = regexp.MustCompile(`(?i)<head[^>]*>`)

// withBridge puts the bridge first in the document head, so it runs before the game's scripts.
func withBridge(page []byte) []byte {
	at := 0
	if loc := headTag.FindIndex(page); loc != nil {
		at = loc[1]
	}
	return bytes.Join([][]byte{page[:at], []byte(bridgeScript), page[at:]}, nil)
}
