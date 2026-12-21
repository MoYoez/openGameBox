import { EditorView } from '@codemirror/view'
import type { Pointer, ScrollPoint } from './live'

const textBlocks = '.markdown, .author-text, .tool-command, .tool-output, .tool-file-body, .tool-args, .diff-line, .log-refs, .log-message, .log-meta'
const find = (key: string) => document.querySelector<HTMLElement>(`[data-anchor="${CSS.escape(key)}"]`)
const editor = (element: HTMLElement) => {
  const node = element.querySelector<HTMLElement>('.cm-editor')
  return node && EditorView.findFromDOM(node)
}

// A Markdown paragraph can wrap differently, including across inline code and links.
function textOffset(element: HTMLElement, x: number, y: number) {
  const caret = document.caretPositionFromPoint(x, y)
  if (!caret || !element.contains(caret.offsetNode)) return
  const range = document.createRange()
  range.selectNodeContents(element)
  range.setEnd(caret.offsetNode, caret.offset)
  return range.toString().length
}

function textBox(element: HTMLElement, offset: number) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent!.length
    if (offset <= length) {
      const range = document.createRange()
      range.setStart(node, offset)
      range.collapse(true)
      return range.getBoundingClientRect()
    }
    offset -= length
  }
}

export function pointerAt(target: Element, point: { x: number; y: number }): Pointer | null {
  const atom = target.closest<HTMLElement>('[data-atom]')?.dataset.atom
  if (!atom) return null
  const anchor = target.closest<HTMLElement>('[data-anchor]')
  const control = target.closest<HTMLElement>('summary, button[aria-label], textarea[aria-label]')
  const element = control && control !== anchor && (!anchor || anchor.contains(control)) ? control : anchor
  if (!element) return null
  const box = element.getBoundingClientRect()
  const offset = element.matches('.code-editor') ? editor(element)?.posAtCoords(point)
    : element.matches(textBlocks) ? textOffset(element, point.x, point.y) : undefined
  if (offset === null || !box.width || !box.height) return null
  return {
    atom, anchor: anchor?.dataset.anchor, offset,
    control: element === anchor ? undefined : element.getAttribute('aria-label') ?? 'summary',
    x: (point.x - box.left) / box.width, y: (point.y - box.top) / box.height,
  }
}

export function locatePointer(pointer: Pointer, frame: HTMLIFrameElement | null, following: boolean) {
  const root = pointer.atom === 'game' ? frame : pointer.anchor ? find(pointer.anchor)
    : document.querySelector<HTMLElement>(`[data-atom="${CSS.escape(pointer.atom)}"]`)
  const element = pointer.control ? root?.querySelector<HTMLElement>(pointer.control === 'summary' ? ':scope > summary'
    : `[aria-label="${CSS.escape(pointer.control)}"]`) : root
  if (!element?.checkVisibility()) return
  const box = element.getBoundingClientRect()
  if (!box.height || !box.width) return
  let x = box.left + pointer.x * box.width
  let y = box.top + pointer.y * box.height
  if (pointer.offset !== undefined) {
    const view = element.matches('.code-editor') ? editor(element) : null
    if (view && pointer.offset > view.state.doc.length) return
    const caret = view ? view.coordsAtPos(pointer.offset) : textBox(element, pointer.offset)
    if (!caret || caret.bottom === caret.top) return
    x = caret.left
    y = (caret.top + caret.bottom) / 2
  }
  // Only the follower reveals an offscreen target. Other collaborators never scroll each other.
  if (!element.closest('[data-preview]')) {
    const areas = '[data-area], .pane-tabs, .file-tabs, .terminal-tabs'
    let area = element.closest<HTMLElement>(areas)
    while (area) {
      const port = area.matches('.code-editor') ? editor(area)?.scrollDOM : area
      if (!port) return
      const clip = port.getBoundingClientRect()
      if (following && (y < clip.top || y > clip.bottom || x < clip.left || x > clip.right)) {
        const { scrollTop, scrollLeft } = port
        if (y < clip.top || y > clip.bottom) port.scrollTop += y - clip.top - clip.height / 2
        if (x < clip.left || x > clip.right) port.scrollLeft += x - clip.left - clip.width / 2
        x -= port.scrollLeft - scrollLeft
        y -= port.scrollTop - scrollTop
      }
      if (y < clip.top || y > clip.bottom || x < clip.left || x > clip.right) return
      area = area.parentElement?.closest<HTMLElement>(areas) ?? null
    }
  }
  return { x, y }
}

// Record the first visible content, not scrollTop / scrollHeight. A nested tool output
// has its own scroll point, independent of the conversation containing it.
function readPoint(area: HTMLElement): ScrollPoint | undefined {
  const view = area.matches('.code-editor') ? editor(area) : null
  const port = view?.scrollDOM ?? area
  if (!port.clientHeight || !port.checkVisibility()) return
  const point = { area: area.dataset.area!, left: port.scrollLeft, top: 0 }
  if (port.scrollTop === 0) return point
  if (port.scrollHeight - port.clientHeight - port.scrollTop < 1) return { ...point, bottom: true }
  const box = port.getBoundingClientRect()
  if (view) {
    const line = view.lineBlockAtHeight(box.top - view.documentTop)
    return { ...point, offset: line.from, top: view.documentTop + line.top - box.top }
  }
  let target = area.matches(textBlocks) ? area : undefined
  for (const item of area.querySelectorAll<HTMLElement>('[data-anchor]')) {
    const rect = item.getBoundingClientRect()
    if (!rect.height || rect.bottom <= box.top || !item.checkVisibility()) continue
    if (target && rect.top > box.top) break
    target = item
    if (rect.top >= box.top) break
  }
  if (!target) return
  const rect = target.getBoundingClientRect()
  const offset = target.matches(textBlocks) && target.closest('[data-area]') === area
    ? textOffset(target, rect.left + 12, box.top + 2) : undefined
  const start = offset === undefined ? rect : textBox(target, offset)
  if (!start) return
  return { ...point, anchor: target.dataset.anchor, offset, top: start.top - box.top }
}

export function readScroll() {
  const points: ScrollPoint[] = []
  for (const area of document.querySelectorAll<HTMLElement>('[data-area]')) {
    const point = readPoint(area)
    if (point) points.push(point)
  }
  return points
}

export function applyScroll(point: ScrollPoint) {
  const area = document.querySelector<HTMLElement>(`[data-area="${CSS.escape(point.area)}"]`)
  if (!area?.checkVisibility()) return
  const view = area.matches('.code-editor') ? editor(area) : null
  const port = view?.scrollDOM ?? area
  port.scrollLeft = point.left
  if (point.bottom) port.scrollTop = port.scrollHeight
  else if (view && point.offset !== undefined) {
    if (point.offset > view.state.doc.length) return
    port.scrollTop += view.documentTop + view.lineBlockAt(point.offset).top - port.getBoundingClientRect().top - point.top
  } else if (point.anchor) {
    const target = find(point.anchor)
    if (!target?.checkVisibility() || !area.contains(target)) return
    const rect = point.offset === undefined ? target.getBoundingClientRect() : textBox(target, point.offset)
    if (rect) port.scrollTop += rect.top - port.getBoundingClientRect().top - point.top
  } else if (point.offset === undefined) port.scrollTop = 0
}
