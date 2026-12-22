import { useEffect, useRef, useState } from 'react'
import type { PointerEvent, RefObject } from 'react'
import { Box as BoxIcon, Camera, FileCode, MousePointerClick, SquareDashed } from 'lucide-react'
import type { Box, ElementInfo, Object3DInfo, Target } from './api'
import { describeObject, hitObject, hookOf } from './object3d'
import { say } from './simple'

const dragThreshold = 4
const regionLimit = 20
const htmlLimit = 2000
const textLimit = 200
const skipped = new Set(['HTML', 'BODY', 'SCRIPT', 'STYLE', 'HEAD', 'META', 'LINK'])

export interface PickResult {
  target: Target
  screenshot?: string
}

export interface Picked extends PickResult {
  id: number
  comment: string
}

const percent = (rect: { left: number; top: number; width: number; height: number }, view: Window): Box => ({
  x: rect.left / view.innerWidth * 100, y: rect.top / view.innerHeight * 100,
  width: rect.width / view.innerWidth * 100, height: rect.height / view.innerHeight * 100,
})

function selectorOf(element: Element) {
  const parts: string[] = []
  for (let node: Element | null = element; node && !skipped.has(node.tagName); node = node.parentElement) {
    if (node.id) {
      parts.unshift(`#${CSS.escape(node.id)}`)
      break
    }
    const siblings = [...node.parentElement!.children].filter(item => item.tagName === node!.tagName)
    parts.unshift(node.tagName.toLowerCase() + (siblings.length > 1 ? `:nth-of-type(${siblings.indexOf(node) + 1})` : ''))
  }
  return parts.join(' > ')
}

function describe(element: Element, view: Window): ElementInfo {
  return {
    selector: selectorOf(element),
    tag: element.tagName.toLowerCase(),
    text: (element.textContent ?? '').trim().slice(0, textLimit),
    html: element.outerHTML.slice(0, htmlLimit),
    box: percent(element.getBoundingClientRect(), view),
  }
}

const tagLabel = (info: ElementInfo) => `<${info.tag}>` + (info.selector.startsWith('#') ? ` ${info.selector.split(' ')[0]}` : '')
const objectLabel = (object: { name: string; type: string }) => object.name || object.type
const round = (value: number) => Math.round(value)

// objectPlace is the source line an object was created at, or added at when library code created it.
function objectPlace({ chain: [node] }: Object3DInfo) {
  const line = [...node.created, ...node.added].find(item => !item.built)
  return line && `${line.path.split('/').at(-1)}:${line.line}`
}

export const targetLabel = (target: Target) => {
  const version = target.versionId.slice(0, 7)
  if (target.kind === 'file') return `${version} ${target.path}`
  if (target.kind === 'element') return `${version} ${tagLabel(target.element)}`
  if (target.kind === 'object3d') return `${version} ${objectLabel(target.object)} ${objectPlace(target.object) ?? ''}`
  const { region, elements } = target
  return `${version} 区域 (${round(region.x)}%, ${round(region.y)}%) ${round(region.width)}×${round(region.height)}%，${elements.length} 个元素`
}

function capture(doc: Document, area: DOMRect) {
  const canvases = [...doc.querySelectorAll('canvas')].filter(canvas => {
    const box = canvas.getBoundingClientRect()
    return box.right > area.left && box.left < area.right && box.bottom > area.top && box.top < area.bottom
  })
  if (canvases.length === 0) return undefined
  const scale = doc.defaultView!.devicePixelRatio
  const out = document.createElement('canvas')
  out.width = Math.round(area.width * scale)
  out.height = Math.round(area.height * scale)
  const context = out.getContext('2d')!
  for (const canvas of canvases) {
    hookOf(doc.defaultView!).redraw(canvas)
    const box = canvas.getBoundingClientRect()
    const left = Math.max(box.left, area.left), top = Math.max(box.top, area.top)
    const right = Math.min(box.right, area.right), bottom = Math.min(box.bottom, area.bottom)
    const sx = canvas.width / box.width, sy = canvas.height / box.height
    context.drawImage(canvas, (left - box.left) * sx, (top - box.top) * sy, (right - left) * sx, (bottom - top) * sy,
      (left - area.left) * scale, (top - area.top) * scale, (right - left) * scale, (bottom - top) * scale)
  }
  return out.toDataURL('image/png').split(',')[1]
}

interface PickLayerProps {
  frame: RefObject<HTMLIFrameElement | null>
  versionId: string
  onPick: (picked: PickResult) => void
  onCancel: () => void
  // onRegion reports the region being dragged, so collaborators can see it.
  onRegion?: (region?: Box) => void
}

export function PickLayer({ frame, versionId, onPick, onCancel, onRegion }: PickLayerProps) {
  const layer = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<{ box: Box; label: string }>()
  const [reading, setReading] = useState(false)
  const [failure, setFailure] = useState<string>()
  const start = useRef<{ x: number; y: number }>(undefined)
  const dragging = useRef(false)
  const [region, setRegion] = useState<Box>()

  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') onCancel() }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [onCancel])

  // The layer may be scaled down to show a device size; points are read in the game's own CSS pixels.
  const local = (event: PointerEvent<HTMLDivElement>) => {
    const box = layer.current!.getBoundingClientRect()
    const scale = box.width / layer.current!.offsetWidth
    return { x: (event.clientX - box.left) / scale, y: (event.clientY - box.top) / scale }
  }
  const view = () => frame.current!.contentWindow!
  const toBox = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    percent({ left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }, view())

  function move(event: PointerEvent<HTMLDivElement>) {
    const point = local(event)
    const from = start.current
    if (from && (dragging.current || Math.abs(point.x - from.x) > dragThreshold || Math.abs(point.y - from.y) > dragThreshold)) {
      dragging.current = true
      setHover(undefined)
      setRegion(toBox(from, point))
      onRegion?.(toBox(from, point))
      return
    }
    if (from) return
    const element = view().document.elementFromPoint(point.x, point.y)
    if (!element || skipped.has(element.tagName)) return setHover(undefined)
    const hit = hitObject(view(), element, point)
    if (hit) return setHover({ box: percent(hit.area, view()), label: objectLabel(hit.object) })
    const info = describe(element, view())
    setHover({ box: info.box, label: tagLabel(info) })
  }
  function down(event: PointerEvent<HTMLDivElement>) {
    if (reading) return
    event.currentTarget.setPointerCapture(event.pointerId)
    start.current = local(event)
    dragging.current = false
  }
  // finish reports the target with its picture; the layer takes no other pick until then.
  async function finish(area: DOMRect, target: Target | Promise<Target>) {
    setReading(true)
    setFailure(undefined)
    try {
      // The game keeps running while its source map loads, so the picture is taken first.
      const screenshot = capture(view().document, area)
      onPick({ target: await target, screenshot })
    } catch (error) {
      setFailure((error as Error).message)
    }
    setReading(false)
  }
  function up(event: PointerEvent<HTMLDivElement>) {
    const doc = view().document
    const point = local(event)
    const from = start.current
    if (!from) return
    start.current = undefined
    if (dragging.current) {
      const area = new DOMRect(Math.min(from.x, point.x), Math.min(from.y, point.y), Math.abs(from.x - point.x), Math.abs(from.y - point.y))
      const elements = [...doc.body.querySelectorAll('*')].filter(element => {
        const box = element.getBoundingClientRect()
        return !skipped.has(element.tagName) && box.width > 0 && box.height > 0
          && box.right > area.left && box.left < area.right && box.bottom > area.top && box.top < area.bottom
      }).slice(0, regionLimit).map(element => describe(element, view()))
      setRegion(undefined)
      onRegion?.(undefined)
      finish(area, { kind: 'region', versionId, region: toBox(from, point), elements })
      return
    }
    const element = doc.elementFromPoint(point.x, point.y)
    if (!element || skipped.has(element.tagName)) return
    const hit = hitObject(view(), element, point)
    if (hit) {
      const box = percent(hit.area, view())
      finish(hit.area, describeObject(view(), hit).then(object => ({ kind: 'object3d', versionId, object: { ...object, box } })))
      return
    }
    const info = describe(element, view())
    if (info.tag === 'canvas') info.point = { x: point.x / view().innerWidth * 100, y: point.y / view().innerHeight * 100 }
    finish(element.getBoundingClientRect(), { kind: 'element', versionId, element: info })
  }

  return <div ref={layer} className="pick-layer" onPointerMove={move} onPointerDown={down} onPointerUp={up} onPointerLeave={() => setHover(undefined)}>
    {hover && <TargetBox box={hover.box} label={hover.label} />}
    {region && <TargetBox box={region} label={`${round(region.width)}×${round(region.height)}%`} dashed />}
    <small className="pick-hint" role="status">{failure ?? (reading ? say('正在查找源码…', '正在识别…') : '点选元素或 3D 对象，或拖动圈出区域，Esc 取消')}</small>
  </div>
}

export function TargetBox({ box, label, dashed }: { box: Box; label?: string; dashed?: boolean }) {
  return <i className="target-box" data-dashed={dashed || undefined}
    style={{ left: `${box.x}%`, top: `${box.y}%`, width: `${box.width}%`, height: `${box.height}%` }}>
    {label && <b>{label}</b>}
  </i>
}

// ObjectCode lists where a picked 3D object and its parents come from, or what the Agent does when that is unknown.
export function ObjectCode({ object }: { object: Object3DInfo }) {
  const lines = object.chain.flatMap(node => [...node.created, ...node.added])
  return <>
    {lines.some(line => line.built) ? <p className="target-comment">这一版没有 sourcemap，Agent 会自己找到源码，并补上适配。</p>
      : object.chain[0].created.length === 0 && <p className="target-comment">这个对象由库代码创建{object.model && `，来自 ${object.model}`}，Agent 会按名称和父级处理。</p>}
    <ul className="target-elements">{object.chain.map((node, index) => <li key={index} className="mono">
      {objectLabel(node)}{[...node.created, ...node.added].filter(line => !line.built).slice(0, 1).map(line => ` ${line.path}:${line.line}`)}
    </li>)}</ul>
  </>
}

export function targetDetail(target: Target) {
  const main = target.kind === 'element' ? tagLabel(target.element) : target.kind === 'object3d' ? objectLabel(target.object)
    : target.kind === 'region' ? `区域 ${round(target.region.width)}×${round(target.region.height)}%，${target.elements.length} 个元素` : target.path
  return say(`${main}，版本 ${target.versionId.slice(0, 7)}`, main)
}

export function TargetSummary({ target, screenshot, compact }: { target: Target; screenshot?: boolean; compact?: boolean }) {
  const icon = target.kind === 'element' ? <MousePointerClick size={14} /> : target.kind === 'object3d' ? <BoxIcon size={14} /> : target.kind === 'region' ? <SquareDashed size={14} /> : <FileCode size={14} />
  if (compact) return <>{icon}<b className="target-main">{target.kind === 'element' ? tagLabel(target.element) : target.kind === 'object3d' ? objectLabel(target.object) : target.kind === 'region' ? '区域' : target.path.split('/').at(-1)}</b></>
  const main = target.kind === 'element' ? tagLabel(target.element) : target.kind === 'object3d' ? objectLabel(target.object)
    : target.kind === 'region' ? `区域 ${round(target.region.width)}×${round(target.region.height)}%` : target.path
  return <>
    {icon}
    <b className="target-main">{main}</b>
    {target.kind === 'region' && <small>{target.elements.length} 个元素</small>}
    {target.kind === 'object3d' && <small className="mono">{objectPlace(target.object)}</small>}
    {screenshot && <small className="target-shot"><Camera size={12} />截图</small>}
    <small className="mono target-version">{target.versionId.slice(0, 7)}</small>
  </>
}

export function targetBox(target: Target) {
  if (target.kind === 'element') return target.element.box
  if (target.kind === 'object3d') return target.object.box
  if (target.kind === 'region') return target.region
  return undefined
}
