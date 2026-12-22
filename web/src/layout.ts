export type AtomId = 'talk' | 'play' | 'file' | 'history' | 'terminal' | 'logs'
export type Zone = 'center' | 'left' | 'right' | 'top' | 'bottom'

export interface Pane {
  tabs: AtomId[]
  active: AtomId
  size: number
}

export interface Column {
  size: number
  panes: Pane[]
}

export interface Layout {
  columns: Column[]
  dock: AtomId[]
}

export interface WorkspaceState {
  layout: Layout
  atom: AtomId
  sidebar?: 'files' | 'conversations' | AtomId
  // On a phone the tree/list and the selected content share one screen.
  browsing?: boolean
  maximized?: boolean
}

export const atomOrder: AtomId[] = ['talk', 'play', 'file', 'history', 'terminal', 'logs']
export const maxPanes = 3
const minShare = 0.15
const edgeShare = 0.25

// Simple mode has a layout of its own, without the terminal and the log.
export const layoutKey = (simple: boolean) => simple ? 'opengamebox.layout.simple' : 'opengamebox.layout.v7'
export const defaultLayout = (simple: boolean): Layout => ({
  columns: [
    { size: 0.6, panes: [{ tabs: simple ? ['talk'] : ['talk', 'terminal'], active: 'talk', size: 1 }] },
    { size: 0.4, panes: [{ tabs: simple ? ['play', 'file', 'history'] : ['play', 'file', 'history', 'logs'], active: 'play', size: 1 }] },
  ],
  dock: [],
})

// placedAtoms are the atoms a layout holds, in their usual order.
export const placedAtoms = ({ columns, dock }: Layout) =>
  atomOrder.filter(atom => dock.includes(atom) || columns.some(column => column.panes.some(pane => pane.tabs.includes(atom))))

// withFile adds the file tab, next to play, to a layout saved before files opened in a pane.
const withFile = (columns: Column[]) => columns.some(column => column.panes.some(pane => pane.tabs.includes('file'))) ? columns
  : columns.map(column => ({ ...column, panes: column.panes.map(pane => pane.tabs.includes('play') ? { ...pane, tabs: [...pane.tabs, 'file' as AtomId] } : pane) }))

export function loadWorkspace(simple: boolean): WorkspaceState {
  const saved = localStorage.getItem(layoutKey(simple))
  const previous = simple ? null : localStorage.getItem('opengamebox.layout.v6')
  const layout: Layout = saved ? JSON.parse(saved) : previous ? { columns: withFile(JSON.parse(previous)), dock: [] } : defaultLayout(simple)
  return { layout, atom: layout.columns[0].panes[0].active }
}

export const paneCount = (columns: Column[]) => columns.reduce((count, column) => count + column.panes.length, 0)

const clone = (columns: Column[]): Column[] => columns.map(column => ({ ...column, panes: column.panes.map(pane => ({ ...pane, tabs: [...pane.tabs] })) }))

const normalize = <T extends { size: number }>(items: T[]) => {
  const total = items.reduce((sum, item) => sum + item.size, 0)
  return items.map(item => ({ ...item, size: item.size / total }))
}

function prune(columns: Column[]) {
  return normalize(columns
    .map(column => ({ ...column, panes: normalize(column.panes.filter(pane => pane.tabs.length > 0)) }))
    .filter(column => column.panes.length > 0))
}

export function activate(state: WorkspaceState, atom: AtomId): WorkspaceState {
  // Following someone in professional mode can point at a terminal this layout does not have.
  if (!placedAtoms(state.layout).includes(atom)) return state
  if (state.layout.dock.includes(atom)) return { ...state, atom, sidebar: atom, browsing: false, maximized: false }
  const columns = state.layout.columns.map(column => ({
    ...column,
    panes: column.panes.map(pane => pane.tabs.includes(atom) ? { ...pane, active: atom } : pane),
  }))
  return { ...state, atom, layout: { ...state.layout, columns }, browsing: false }
}

function removeTabs(pane: Pane, tabs: AtomId[]) {
  pane.tabs = pane.tabs.filter(tab => !tabs.includes(tab))
  if (tabs.includes(pane.active)) pane.active = pane.tabs[0]
}

export function dockTabs(layout: Layout, tabs: AtomId[]): WorkspaceState {
  const columns = clone(layout.columns)
  for (const column of columns) for (const pane of column.panes) removeTabs(pane, tabs)
  return { layout: { columns: prune(columns), dock: [...layout.dock, ...tabs] }, atom: tabs[0], sidebar: tabs[0] }
}

export function zoneAt(event: { clientX: number; clientY: number }, element: HTMLElement): Zone {
  const box = element.getBoundingClientRect()
  const x = (event.clientX - box.left) / box.width
  const y = (event.clientY - box.top) / box.height
  const edge = Math.min(x, 1 - x, y, 1 - y)
  if (edge > edgeShare) return 'center'
  return edge === x ? 'left' : edge === 1 - x ? 'right' : edge === y ? 'top' : 'bottom'
}

export function canSplit(columns: Column[], atom: AtomId) {
  const source = columns.flatMap(column => column.panes).find(pane => pane.tabs.includes(atom))
  return paneCount(columns) < maxPanes || source?.tabs.length === 1
}

export const insertionIndex = (tabs: AtomId[], atom: AtomId, index: number) =>
  tabs.slice(0, index).filter(tab => tab !== atom).length

export function place(columns: Column[], atom: AtomId, col: number, row: number, zone: Zone, index?: number) {
  const next = clone(columns)
  const source = next.flatMap(column => column.panes).find(pane => pane.tabs.includes(atom))
  const target = next[col].panes[row]
  if (zone === 'center') {
    const before = insertionIndex(target.tabs, atom, index ?? target.tabs.length)
    if (source && source !== target) removeTabs(source, [atom])
    target.tabs = target.tabs.filter(tab => tab !== atom)
    target.tabs.splice(before, 0, atom)
    target.active = atom
    return prune(next)
  }
  if (source === target && source.tabs.length === 1) return columns
  const fresh: Pane = { tabs: [atom], active: atom, size: 1 }
  if (zone === 'left' || zone === 'right') {
    const column = next[col]
    column.size /= 2
    next.splice(zone === 'left' ? col : col + 1, 0, { size: column.size, panes: [fresh] })
  } else {
    const column = next[col]
    target.size /= 2
    fresh.size = target.size
    column.panes.splice(zone === 'top' ? row : row + 1, 0, fresh)
  }
  if (source) removeTabs(source, [atom])
  return prune(next)
}

export function shift(sizes: number[], index: number, start: number[], share: number) {
  const pair = start[index] + start[index + 1]
  const first = Math.min(Math.max(start[index] + share, minShare), pair - minShare)
  return sizes.map((size, at) => at === index ? first : at === index + 1 ? pair - first : size)
}

export function placeAll(columns: Column[], tabs: AtomId[], col: number, row: number, zone: Zone) {
  const target = columns[col].panes[row]
  if (tabs.includes(target.active)) return columns
  let next = place(columns, tabs[0], col, row, zone)
  for (const tab of tabs.slice(1)) {
    const c = next.findIndex(column => column.panes.some(pane => pane.tabs.includes(tabs[0])))
    const r = next[c].panes.findIndex(pane => pane.tabs.includes(tabs[0]))
    next = place(next, tab, c, r, 'center')
  }
  return next
}
