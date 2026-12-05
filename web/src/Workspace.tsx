import { useEffect, useState } from 'react'
import type { CSSProperties, DragEvent, PointerEvent, ReactNode } from 'react'
import '@material/web/ripple/ripple.js'
import { Maximize2, Minimize2 } from 'lucide-react'
import { atomOrder, canSplit, place, placeAll, shift, zoneAt } from './layout'
import { Slider } from './Slider'
import type { AtomId, Column, Zone } from './layout'

export interface AtomView {
  title: string
  icon: ReactNode
  tip?: string
  dot?: boolean
  extra?: ReactNode
  tools?: ReactNode
  body: ReactNode
}

interface Drop {
  col: number
  row: number
  zone: Zone
  index?: number
}

const narrowQuery = '(max-width: 600px)'

function useNarrow() {
  const [narrow, setNarrow] = useState(() => matchMedia(narrowQuery).matches)
  useEffect(() => {
    const media = matchMedia(narrowQuery)
    const change = () => setNarrow(media.matches)
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [])
  return narrow
}

function drag(event: PointerEvent<HTMLDivElement>, axis: 'x' | 'y', apply: (share: number) => void) {
  const handle = event.currentTarget
  const box = handle.parentElement!.getBoundingClientRect()
  const start = axis === 'x' ? event.clientX : event.clientY
  const total = axis === 'x' ? box.width : box.height
  handle.setPointerCapture(event.pointerId)
  document.body.dataset.resizing = axis
  const move = (moved: globalThis.PointerEvent) => apply(((axis === 'x' ? moved.clientX : moved.clientY) - start) / total)
  const stop = () => {
    delete document.body.dataset.resizing
    handle.removeEventListener('pointermove', move)
    handle.removeEventListener('pointerup', stop)
  }
  handle.addEventListener('pointermove', move)
  handle.addEventListener('pointerup', stop)
}

interface WorkspaceProps {
  atoms: Record<AtomId, AtomView>
  layout: Column[]
  onLayout: (layout: Column[]) => void
  focused: AtomId
  onFocus: (atom: AtomId) => void
  maximized?: string
  onMaximize: (pane?: string) => void
}

export function Workspace({ atoms, layout, onLayout, focused, onFocus, maximized, onMaximize }: WorkspaceProps) {
  const narrow = useNarrow()
  const [dragging, setDragging] = useState<AtomId>()
  const [movingPane, setMovingPane] = useState<AtomId[]>()
  const [drop, setDrop] = useState<Drop>()

  function over(event: DragEvent<HTMLElement>, col: number, row: number, element: HTMLElement, onTabs: boolean) {
    if (!dragging) return
    event.preventDefault()
    event.stopPropagation()
    const zone = onTabs ? 'center' : zoneAt(event, element)
    setDrop({ col, row, zone: zone !== 'center' && !canSplit(layout, dragging) && !movingPane ? 'center' : zone })
  }
  function release(event: DragEvent<HTMLElement>) {
    event.preventDefault()
    event.stopPropagation()
    if (dragging && drop) onLayout(movingPane ? placeAll(layout, movingPane, drop.col, drop.row, drop.zone) : place(layout, dragging, drop.col, drop.row, drop.zone, drop.index))
    setDragging(undefined)
    setMovingPane(undefined)
    setDrop(undefined)
  }

  function pane(tabs: AtomId[], active: AtomId, key: string, col: number, row: number, size: number) {
    const view = atoms[active]
    const here = drop && drop.col === col && drop.row === row ? drop.zone : undefined
    return <section key={key} className="pane panel" style={{ '--size': size } as CSSProperties}
      onDragOver={event => over(event, col, row, event.currentTarget, false)} onDrop={release}>
      <div className="pane-bar" draggable={!narrow} onDragOver={event => over(event, col, row, event.currentTarget, true)}
        onDragStart={event => { if (event.target !== event.currentTarget) return; event.dataTransfer.setData('text/plain', tabs.join(',')); event.dataTransfer.effectAllowed = 'move'; setDragging(tabs[0]); setMovingPane(tabs) }}
        onDragEnd={() => { setDragging(undefined); setMovingPane(undefined); setDrop(undefined) }}>
        <Slider className="pane-tabs" active={active} role="tablist">
          {tabs.map((tab, index) => <button key={tab} type="button" role="tab" className="pane-tab" aria-selected={tab === active}
            data-drop={here === 'center' && drop?.index === index ? 'before' : here === 'center' && drop?.index === index + 1 && index === tabs.length - 1 ? 'after' : undefined}
            onDragOver={event => {
              if (!dragging) return
              event.preventDefault()
              event.stopPropagation()
              const box = event.currentTarget.getBoundingClientRect()
              setDrop({ col, row, zone: 'center', index: index + (event.clientX > box.left + box.width / 2 ? 1 : 0) })
            }}
            draggable={!narrow} onDragStart={event => { event.dataTransfer.setData('text/plain', tab); event.dataTransfer.effectAllowed = 'move'; setDragging(tab) }}
            onDragEnd={() => { setDragging(undefined); setDrop(undefined) }}
            onClick={() => narrow ? onFocus(tab) : onLayout(layout.map((column, c) => c !== col ? column : {
              ...column, panes: column.panes.map((item, r) => r === row ? { ...item, active: tab } : item),
            }))}
            aria-label={atoms[tab].title} data-tip={atoms[tab].tip ?? atoms[tab].title}>
            <md-ripple aria-hidden="true" />{atoms[tab].icon}{atoms[tab].dot && <i className="tab-dot" aria-hidden="true" />}
          </button>)}
        </Slider>
        <div className="toolbar">
          {!narrow && <button type="button" className="icon-action" aria-pressed={maximized === key}
            aria-label={maximized === key ? '还原分区' : '最大化分区'} data-tip={maximized === key ? '还原分区' : '最大化分区'}
            onClick={() => onMaximize(maximized === key ? undefined : key)}>
            <md-ripple aria-hidden="true" />{maximized === key ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
          </button>}
        </div>
      </div>
      {(view.extra || view.tools) && <div className="pane-tools">{view.extra}<div className="toolbar">{view.tools}</div></div>}
      {tabs.map(tab => <div key={tab} className="pane-body" data-atom={tab} hidden={tab !== active}>{atoms[tab].body}</div>)}
      {here && <i className="drop-preview" data-zone={here} aria-hidden="true" />}
    </section>
  }

  if (narrow) return <div className="workspace">{pane(atomOrder, focused, 'narrow', 0, 0, 1)}</div>
  if (maximized) {
    const [col, row] = maximized.split('-').map(Number)
    const item = layout[col].panes[row]
    return <div className="workspace"><div className="column" style={{ '--size': 1 } as CSSProperties}>{pane(item.tabs, item.active, maximized, col, row, 1)}</div></div>
  }
  return <div className="workspace" data-dragging={dragging || undefined}>
    {layout.map((column, col) => [
      col > 0 && <div key={`split-${col}`} className="splitter" data-axis="x" role="separator" aria-orientation="vertical"
        onPointerDown={event => {
          const start = layout.map(item => item.size)
          drag(event, 'x', share => {
            const sizes = shift(start, col - 1, start, share)
            onLayout(layout.map((item, at) => ({ ...item, size: sizes[at] })))
          })
        }} />,
      <div key={`column-${col}`} className="column" style={{ '--size': column.size } as CSSProperties}>
        {column.panes.map((item, row) => [
          row > 0 && <div key={`split-${col}-${row}`} className="splitter" data-axis="y" role="separator" aria-orientation="horizontal"
            onPointerDown={event => {
              const start = column.panes.map(entry => entry.size)
              drag(event, 'y', share => {
                const sizes = shift(start, row - 1, start, share)
                onLayout(layout.map((entry, at) => at !== col ? entry : { ...entry, panes: entry.panes.map((p, r) => ({ ...p, size: sizes[r] })) }))
              })
            }} />,
          pane(item.tabs, item.active, `${col}-${row}`, col, row, item.size),
        ])}
      </div>,
    ])}
  </div>
}
