package repo

import (
	"bytes"
	"regexp"
)

// bridgeScript gives the game window.openGameBox. The play page sends the property values
// and cheats the author sets; the game reads them through properties() and cheat(). It also keeps
// the game's recent console output and errors, and answers the studio's look inside with them,
// the values in play and the state the game shares through inspect().
const bridgeScript = `<script>
(() => {
  const values = {}
  const toggles = {}
  const handlers = {}
  const objects = []
  const logs = []
  let state = null
  const keep = (level, args) => {
    logs.push({ level, at: Date.now(), text: args.map(item => {
      if (item instanceof Error) return item.stack || String(item)
      if (typeof item === 'object') { try { return JSON.stringify(item) } catch { return String(item) } }
      return String(item)
    }).join(' ').slice(0, 2000) })
    if (logs.length > 200) logs.shift()
  }
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    const original = console[level].bind(console)
    console[level] = (...args) => { keep(level, args); original(...args) }
  }
  addEventListener('error', event => keep('error', [event.error || event.message]))
  addEventListener('unhandledrejection', event => keep('error', ['未处理的 Promise 拒绝：', event.reason]))
  window.openGameBox = {
    // inspect registers what the game shares with the studio: a function returning plain JSON values.
    inspect(read) {
      state = read
    },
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
    if (data.type === 'inspect') {
      let shared = null
      try { shared = state ? JSON.parse(JSON.stringify(state())) : null } catch (error) { shared = { error: String(error) } }
      const canvas = document.querySelector('canvas')
      let screenshot = ''
      try { screenshot = canvas ? canvas.toDataURL('image/png').split(',')[1] : '' } catch {}
      parent.postMessage({ source: 'opengamebox-game', type: 'inspection', id: data.id, inspection: {
        title: document.title, size: { width: innerWidth, height: innerHeight },
        canvas: canvas ? { width: canvas.width, height: canvas.height } : null,
        properties: Object.assign({}, ...objects), cheats: toggles, state: shared, logs: logs.slice(), screenshot,
      } }, '*')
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
