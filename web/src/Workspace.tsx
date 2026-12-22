import { useEffect, useState } from 'react'
import type { CSSProperties, DragEvent, PointerEvent, ReactNode } from 'react'
import '@material/web/ripple/ripple.js'
import { FolderTree, GripVertical, Maximize2, MessagesSquare, Minimize2, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { activate, canSplit, dockTabs, insertionIndex, place, placeAll, placedAtoms, shift, zoneAt } from './layout'
import { Slider } from './Slider'
import type { AtomId, Column, WorkspaceState, Zone } from './layout'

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

export function useMedia(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const media = matchMedia(query)
    const change = () => setMatches(media.matches)
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [query])
  return matches
}

function drag(event: PointerEvent<HTMLDivElement>, axis: 'x' | 'y', apply: (share: number) => void) {
  const handle = event.currentTarget
  const grid = handle.parentElement!
  const start = axis === 'x' ? event.clientX : event.clientY
  const total = axis === 'x' ? grid.clientWidth - (grid.querySelector<HTMLElement>('[data-docked]')?.offsetWidth ?? 0) : grid.clientHeight
  handle.setPointerCapture(event.pointerId)
  document.body.dataset.resizing = axis
  const move = (moved: globalThis.PointerEvent) => apply(((axis === 'x' ? moved.clientX : moved.clientY) - start) / total)
  const stop = () => {
    delete document.body.dataset.resizing
    handle.removeEventListener('pointermove', move)
    handle.removeEventListener('lostpointercapture', stop)
  }
  handle.addEventListener('pointermove', move)
  handle.addEventListener('lostpointercapture', stop)
}

interface WorkspaceProps {
  atoms: Record<AtomId, AtomView>
  state: WorkspaceState
  narrow: boolean
  following: boolean
  onChange: (next: WorkspaceState) => void
  children: ReactNode
}

const tracks = (items: { size: number }[]) => items.map(item => `minmax(0, ${item.size}fr)`).join(' 8px ')

export function Workspace({ atoms, state, narrow, following, onChange, children }: WorkspaceProps) {
  const compact = useMedia('(max-width: 1000px)') && !!state.sidebar && !narrow
  const { layout, atom, maximized, sidebar } = state
  const { columns, dock } = layout
  const placed = placedAtoms(layout)
  const [dragging, setDragging] = useState<AtomId[]>()
  const [drop, setDrop] = useState<Drop | 'dock'>()
  const canDock = dragging && !dock.includes(dragging[0]) && dock.length + dragging.length < placed.length
  const single = narrow || compact || maximized
  const showDock = !narrow && sidebar && sidebar !== 'files' && sidebar !== 'conversations'
  const firstColumn = showDock ? 2 : 1
  // At most three panes, so only one column can have a horizontal divider.
  const stacked = columns.find(column => column.panes.length > 1)
  const grid: CSSProperties = {
    gridTemplateColumns: (showDock ? 'var(--dock-track) ' : '') + (single ? 'minmax(0, 1fr)' : tracks(columns)),
    gridTemplateRows: !single && stacked ? tracks(stacked.panes) : 'minmax(0, 1fr)',
  }

  function toggle(next: WorkspaceState['sidebar']) {
    const selected = sidebar === next && (!narrow || state.browsing) ? undefined : next
    if (selected && selected !== 'files' && selected !== 'conversations') return onChange(activate(state, selected))
    onChange({ ...state, sidebar: selected, browsing: !!selected, atom: dock.includes(atom) ? columns[0].panes[0].active : atom })
  }
  function start(event: DragEvent<HTMLElement>, tabs: AtomId[]) {
    event.stopPropagation()
    event.dataTransfer.setData('application/x-opengamebox-tabs', tabs.join(','))
    event.dataTransfer.effectAllowed = 'move'
    setDragging(tabs)
  }
  function end() {
    setDragging(undefined)
    setDrop(undefined)
  }

  function over(event: DragEvent<HTMLElement>, col: number, row: number, onTabs: boolean) {
    if (!dragging) return
    event.preventDefault()
    event.stopPropagation()
    if (onTabs && dragging.length === 1) {
      let index = 0
      for (const tab of event.currentTarget.querySelectorAll('.pane-tab')) {
        const box = tab.getBoundingClientRect()
        if (event.clientX <= box.left + box.width / 2) break
        index++
      }
      setDrop({ col, row, zone: 'center', index })
      return
    }
    const zone = onTabs ? 'center' : zoneAt(event, event.currentTarget)
    setDrop({ col, row, zone: zone !== 'center' && dragging.length === 1 && !canSplit(columns, dragging[0]) ? 'center' : zone })
  }
  function release(event: DragEvent<HTMLElement>) {
    if (!dragging || !drop || drop === 'dock') return
    event.preventDefault()
    event.stopPropagation()
    let { col, row, index } = drop
    if (compact && index !== undefined) {
      // The compact strip combines all panes; place() takes a pane-local index.
      const slots = columns.flatMap((column, col) => column.panes.flatMap((pane, row) => pane.tabs.map((_, index) => ({ col, row, index }))))
      const slot = slots[Math.min(index, slots.length - 1)]
      col = slot.col
      row = slot.row
      index = slot.index + Number(index === slots.length)
    }
    const next = dragging.length > 1 ? placeAll(columns, dragging, col, row, drop.zone)
      : place(columns, dragging[0], col, row, drop.zone, index)
    const layout = { columns: next, dock: dock.filter(tab => !dragging.includes(tab)) }
    onChange(activate({ layout, atom }, dragging.includes(atom) ? atom : dragging[0]))
    end()
  }

  function pane(active: AtomId) {
    const view = atoms[active]
    const docked = !narrow && dock.includes(active)
    const col = columns.findIndex(column => column.panes.some(pane => pane.tabs.includes(active)))
    const column = columns[col]
    const row = column?.panes.findIndex(pane => pane.tabs.includes(active))
    const slot = column?.panes[row]
    const main = compact && dock.includes(atom) ? columns[0].panes[0].active : atom
    const visible = docked ? active === sidebar : single ? active === main : active === slot.active
    const tabs = narrow ? placed : compact ? columns.flatMap(col => col.panes.flatMap(pane => pane.tabs)) : slot?.tabs
    const style = docked ? { gridColumn: 1, gridRow: '1 / -1' } : single ? { gridColumn: firstColumn }
      : { gridColumn: firstColumn + 2 * col, gridRow: column === stacked ? 2 * row + 1 : '1 / -1' }
    const here = drop && drop !== 'dock' && drop.col === col && drop.row === row ? drop : undefined
    const preview = dragging && here?.index !== undefined && tabs.includes(dragging[0])
      ? insertionIndex(tabs, dragging[0], here.index) : undefined
    const focus = () => { if (!following && (active !== atom || state.browsing)) onChange({ ...state, atom: active, browsing: false }) }
    return <section key={active} className="pane panel" data-atom={active} hidden={!visible} style={style}
      data-docked={visible && docked || undefined} onWheelCapture={focus}
      onDragOver={docked ? overDock : event => over(event, col, row, false)} onDrop={docked ? releaseDock : release}>
      {visible && (docked ? <div className="sidebar-head dock-head" draggable={!following} onDragStart={event => start(event, [active])} data-tip="拖回工作区">
        <GripVertical size={15} /><h2>{view.title}</h2>
        <button type="button" className="icon-action small" aria-label="收起" data-tip="收起侧边栏" onClick={() => toggle(active)}>
          <md-ripple aria-hidden="true" /><PanelLeftClose size={16} />
        </button>
      </div> : <div className="pane-bar" draggable={!narrow && !compact && !following} onDragOver={event => over(event, col, row, true)}
        onDragStart={event => start(event, tabs)}>
        {narrow && <button type="button" className="icon-action open-sidebar" aria-label="文件和对话" data-tip="打开文件和对话" onClick={() => toggle('files')}>
          <md-ripple aria-hidden="true" /><PanelLeftOpen size={17} />
        </button>}
        <Slider className="pane-tabs" active={preview ?? tabs.indexOf(active)} role="tablist">
          {tabs.map((tab, index) => <button key={tab} type="button" role="tab" className="pane-tab" aria-selected={tab === active}
            data-anchor={`tab:${tab}`}
            data-drop={here?.index === index ? 'before' : here?.index === tabs.length && index === tabs.length - 1 ? 'after' : undefined}
            draggable={!narrow && !following} onDragStart={event => start(event, [tab])}
            onClick={() => onChange(activate(state, tab))}
            aria-label={atoms[tab].title} data-tip={atoms[tab].tip ?? atoms[tab].title}>
            <md-ripple aria-hidden="true" />{atoms[tab].icon}{atoms[tab].dot && <i className="tab-dot" aria-hidden="true" />}
          </button>)}
        </Slider>
        <div className="toolbar">
          {!narrow && <button type="button" className="icon-action" aria-pressed={!!maximized}
            aria-label={maximized ? '还原分区' : '最大化分区'} data-tip={maximized ? '还原分区' : '最大化分区'}
            onClick={() => onChange({ layout, atom: active, maximized: !maximized })}>
            <md-ripple aria-hidden="true" />{maximized ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
          </button>}
        </div>
      </div>)}
      {visible && (view.extra || view.tools) && <div className="pane-tools" onPointerDownCapture={focus}>{view.extra}<div className="toolbar">{view.tools}</div></div>}
      <div className="pane-body" onPointerDownCapture={focus} onKeyDownCapture={focus}>{view.body}</div>
      {here && <i className="drop-preview" data-zone={here.zone} aria-hidden="true" />}
    </section>
  }

  function overDock(event: DragEvent) {
    if (!canDock) return
    event.preventDefault()
    setDrop('dock')
  }
  function releaseDock(event: DragEvent) {
    if (!canDock) return
    event.preventDefault()
    onChange(dockTabs(layout, dragging))
    end()
  }
  const resize = (columns: Column[]) => onChange({ ...state, layout: { columns, dock } })
  return <div className="project-body" onDragEnd={end} data-dragging={dragging ? true : undefined}>
    <aside className="sidebar" data-open={state.browsing || undefined} onDragOver={overDock} onDrop={releaseDock}
      onPointerDownCapture={event => {
        if (!following && !state.browsing && (event.target as Element).closest('.sidebar-panel')) onChange({ ...state, browsing: true })
      }}>
      <nav className="sidebar-rail" aria-label="工作区" data-atom="rail" data-drop={drop === 'dock' || undefined}>
        <button type="button" className="icon-action" aria-pressed={sidebar === 'files'} aria-label="文件" data-tip="文件" onClick={() => toggle('files')}>
          <md-ripple aria-hidden="true" /><FolderTree size={18} />
        </button>
        <button type="button" className="icon-action" aria-pressed={sidebar === 'conversations'} aria-label="对话" data-tip="对话" onClick={() => toggle('conversations')}>
          <md-ripple aria-hidden="true" /><MessagesSquare size={18} />
        </button>
        {!narrow && (dock.length > 0 || canDock) && <i className="dock-divider" />}
        {!narrow && dock.map(tab => <button key={tab} type="button" className="icon-action dock-tab" data-anchor={`tab:${tab}`}
          draggable={!following} onDragStart={event => start(event, [tab])} onClick={() => toggle(tab)} aria-pressed={sidebar === tab}
          aria-label={`侧栏${atoms[tab].title}`} data-tip={`${atoms[tab].tip ?? atoms[tab].title}，可拖回工作区`}>
          <md-ripple aria-hidden="true" />{atoms[tab].icon}{atoms[tab].dot && <i className="tab-dot" aria-hidden="true" />}
        </button>)}
        {canDock && <span className="dock-preview" aria-hidden="true">{atoms[dragging[0]].icon}</span>}
      </nav>
      {children}
    </aside>
    <div className="workspace" style={grid}>
      {/* Keep each body mounted under the same key when docking, splitting or maximizing. */}
      {placed.map(pane)}
      {!single && columns.map((column, col) => [
        col > 0 && <div key={`x-${col}`} className="splitter" data-axis="x" role="separator" aria-orientation="vertical"
          style={{ gridColumn: firstColumn + 2 * col - 1, gridRow: '1 / -1' }}
          onPointerDown={event => {
            if (following) return
            const start = columns.map(item => item.size)
            drag(event, 'x', share => {
              const sizes = shift(start, col - 1, start, share)
              resize(columns.map((item, at) => ({ ...item, size: sizes[at] })))
            })
          }} />,
        ...column.panes.map((_, row) => row > 0 && <div key={`y-${col}-${row}`} className="splitter" data-axis="y" role="separator" aria-orientation="horizontal"
          style={{ gridColumn: firstColumn + 2 * col, gridRow: 2 * row }}
          onPointerDown={event => {
            if (following) return
            const start = column.panes.map(entry => entry.size)
            drag(event, 'y', share => {
              const sizes = shift(start, row - 1, start, share)
              resize(columns.map((entry, at) => at !== col ? entry : { ...entry, panes: entry.panes.map((p, r) => ({ ...p, size: sizes[r] })) }))
            })
          }} />),
      ])}
    </div>
  </div>
}
