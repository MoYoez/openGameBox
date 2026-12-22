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
      if (canvas) openGameBoxPick.redraw(canvas)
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

// pickScript lets the studio read the game's picture at any time and pick Three.js objects. WebGL canvases keep
// their picture; WebGPU has no such option, so redraw repeats the draws of the latest frame before a read. The script keeps where each object was created and added,
// which model file it came from, and the scenes and cameras drawn in the latest frame. Only the studio's play page
// carries it. Three.js announces renderers and loaders to __THREE_DEVTOOLS__, and every Object3D
// constructor assigns isObject3D, which the accessor below catches with the calling stack.
const pickScript = `<script>
(() => {
  const created = new WeakMap()
  const added = new WeakMap()
  const models = new WeakMap()
  const renderers = []
  const getContext = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (type, options) {
    return getContext.call(this, type, type.startsWith('webgl') ? { ...options, preserveDrawingBuffer: true } : options)
  }
  // redraw puts the latest frame of a WebGPU canvas back, readable until the current task ends.
  const redraw = canvas => {
    const source = renderers.find(item => item.renderer.domElement === canvas)
    if (!source || !source.renderer.isWebGPURenderer) return
    const { renderer } = source
    const draws = [...source.draws.values()]
    const latest = Math.max(...draws.map(draw => draw.at))
    const { toneMapping, outputColorSpace, autoClear } = renderer
    for (const { scene, camera, at, settings } of draws) {
      if (at !== latest) continue
      Object.assign(renderer, settings)
      // Post-processing draws a QuadMesh, whose own render sets up its material.
      if (scene.isQuadMesh) scene.render(renderer)
      else renderer.render(scene, camera)
    }
    Object.assign(renderer, { toneMapping, outputColorSpace, autoClear })
  }
  Object.defineProperty(Object.prototype, 'isObject3D', {
    configurable: true,
    get() { return undefined },
    set(value) {
      Object.defineProperty(this, 'isObject3D', { value, writable: true, enumerable: true, configurable: true })
      // Object.assign can put the flag on a plain object, which is not in any scene.
      if (!this.addEventListener) return
      created.set(this, new Error())
      this.addEventListener('added', () => added.set(this, new Error()))
    },
  })
  window.__THREE_DEVTOOLS__ = new EventTarget()
  __THREE_DEVTOOLS__.addEventListener('observe', ({ detail }) => {
    if (detail.isWebGLRenderer || detail.isWebGPURenderer) {
      const views = new Map()
      const render = detail.render
      const draws = new Map()
      renderers.push({ renderer: detail, views, draws })
      // A view is kept after its render, so the scene's own camera wins over the ones of mirrors drawn inside it.
      detail.render = function (scene, camera) {
        const { toneMapping, outputColorSpace, autoClear } = detail
        const onCanvas = detail.getRenderTarget() === null
        const result = render.apply(this, arguments)
        const at = document.timeline.currentTime
        if (scene.isScene) {
          views.delete(scene)
          views.set(scene, { camera, at })
        }
        if (onCanvas) {
          draws.delete(camera)
          draws.set(camera, { scene, camera, at, settings: { toneMapping, outputColorSpace, autoClear } })
        }
        return result
      }
    }
    if (detail.load) {
      const load = detail.load
      detail.load = function (url, done, ...rest) {
        return load.call(this, url, result => {
          const model = result.scene || result
          if (model.isObject3D) models.set(model, String(url))
          if (done) done(result)
        }, ...rest)
      }
    }
  })
  window.openGameBoxPick = { created, added, models, renderers, redraw }
})()
</script>
`

var headTag = regexp.MustCompile(`(?i)<head[^>]*>`)

// sourceMap matches the source maps of a build. They hold the game's source, so only the studio's play page serves them.
var sourceMap = regexp.MustCompile(`\.(m?js|css)\.map$`)

// withBridge puts scripts first in the document head, so they run before the game's scripts.
func withBridge(page []byte, scripts string) []byte {
	at := 0
	if loc := headTag.FindIndex(page); loc != nil {
		at = loc[1]
	}
	return bytes.Join([][]byte{page[:at], []byte(scripts), page[at:]}, nil)
}
