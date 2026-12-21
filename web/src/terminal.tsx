import { useContext, useEffect, useId, useRef, useState } from 'react'
import '@material/web/ripple/ripple.js'
import { Terminal as Xterm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { MessageSquareQuote, Plus, SquareTerminal, X } from 'lucide-react'
import type { Terminal, TerminalSize } from './api'
import { ReadOnlyContext } from './LiveContext'

export interface Shell {
  id: string
  name: string
}

interface TerminalPaneProps {
  terminals: Terminal[]
  outputs: Record<number, string>
  active?: number
  following: boolean
  shells: Shell[]
  // blocked says why no terminal can be opened now; nothing when one can.
  blocked?: string
  error?: string
  onSelect: (id?: number) => void
  onOpen: (shell: string, size: TerminalSize) => void
  onInput: (id: number, data: string) => void
  onResize: (id: number, size: TerminalSize) => void
  onClose: (id: number) => void
  // onQuote brings the text selected in the terminal into the composer.
  onQuote: (text: string) => void
}

// closedKey keeps the terminals the author closed, by ID, so they stay closed after a reload.
const closedKey = 'opengamebox.terminals.closed'

export function TerminalPane({ terminals, outputs, active, following, shells, blocked, error, onSelect, onOpen, onInput, onResize, onClose, onQuote }: TerminalPaneProps) {
  const readOnly = useContext(ReadOnlyContext)
  const [selected, setSelected] = useState('')
  const menuId = useId()
  const add = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const screen = useRef<HTMLDivElement>(null)
  const xterm = useRef<{ term: Xterm; fit: FitAddon }>(null)
  // written is how much of the shown terminal's output the emulator has drawn.
  const written = useRef<{ id?: number; length: number }>({ length: 0 })
  // A terminal that ended with an error stays, so its author reads why; one that ended cleanly goes away.
  // closed are the terminals the author closed here; they go away whatever their exit code.
  const [closed, setClosed] = useState<number[]>(() => JSON.parse(localStorage.getItem(closedKey) ?? '[]'))
  const close = (id: number) => setClosed(list => { const next = [...list, id]; localStorage.setItem(closedKey, JSON.stringify(next)); return next })
  const sessions = terminals.filter(item => (following && active === item.id) || (!closed.includes(item.id) && (item.state === 'running' || item.source === 'agent' || (item.exitCode ?? 0) !== 0)))
  const shown = sessions.find(item => item.id === active) ?? (following ? undefined : sessions.at(-1))
  useEffect(() => {
    if (!following && active !== shown?.id) onSelect(shown?.id)
  }, [following, shown?.id, active])
  const output = shown ? outputs[shown.id] : undefined
  const writable = !readOnly && !following && shown?.source === 'author' && shown.state === 'running'
  const live = useRef({ shown, writable, onInput, onResize })
  live.current = { shown, writable, onInput, onResize }

  useEffect(() => {
    const font = getComputedStyle(document.documentElement).getPropertyValue('--term')
    const term = new Xterm({ fontFamily: font, fontSize: 13, lineHeight: 1.2, cursorBlink: true, scrollback: 5000,
      theme: { background: '#16181d', foreground: '#d4d4d8', cursor: '#4ade80', selectionBackground: '#3f3f46' } })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(screen.current!)
    const selection = term.onSelectionChange(() => setSelected(term.getSelection().trim()))
    // The prompt icons come from a font loaded on first use; the screen is drawn again once it is there.
    document.fonts.load('13px "Symbols Nerd Font Mono"', '\ue0b0').then(() => term.refresh(0, term.rows - 1))
    fit.fit()
    xterm.current = { term, fit }
    const typed = term.onData(data => {
      const { shown, writable } = live.current
      if (writable) live.current.onInput(shown!.id, data)
    })
    const resized = term.onResize(({ cols, rows }) => {
      const { shown, writable } = live.current
      if (writable) live.current.onResize(shown!.id, { cols, rows })
    })
    const observer = new ResizeObserver(() => fit.fit())
    observer.observe(screen.current!)
    return () => { observer.disconnect(); typed.dispose(); resized.dispose(); selection.dispose(); term.dispose() }
  }, [])

  useEffect(() => {
    const { term } = xterm.current!
    // Agent commands run without a terminal and end lines with a bare newline.
    term.options.convertEol = shown?.source === 'agent'
    term.options.disableStdin = !writable
    const w = written.current
    if (w.id !== shown?.id) {
      term.reset()
      Object.assign(w, { id: shown?.id, length: 0 })
      if (writable) live.current.onResize(shown!.id, { cols: term.cols, rows: term.rows })
    }
    if (output !== undefined && output.length > w.length) {
      term.write(output.slice(w.length))
      w.length = output.length
    }
    if (writable) term.focus()
  }, [shown?.id, shown?.source, output, writable])

  useEffect(() => {
    const element = menu.current!
    const toggle = (event: Event) => {
      if ((event as ToggleEvent).newState !== 'open') return
      const box = add.current!.getBoundingClientRect()
      element.style.top = `${box.bottom + 4}px`
      element.style.left = `${Math.min(box.left, innerWidth - element.offsetWidth - 8)}px`
    }
    element.addEventListener('toggle', toggle)
    return () => element.removeEventListener('toggle', toggle)
  }, [])

  return <div className="terminal" onClick={() => xterm.current?.term.focus()}>
    <div className="terminal-tabs" role="tablist" aria-label="终端会话">
      {sessions.map(item => <span key={item.id} role="tab" data-anchor={`terminal:${item.id}`} aria-selected={item.id === shown?.id} className="terminal-tab" data-state={item.state}
        onClick={() => onSelect(item.id)}>
        <span className="terminal-source">{item.source === 'agent' ? 'Agent' : item.shell}</span>
        {item.source === 'agent' && <span className="mono">{item.command}</span>}
        {!readOnly && item.source === 'author' && <button type="button" className="tab-close" aria-label="关闭终端" data-tip="关闭终端"
          onClick={event => { event.stopPropagation(); close(item.id); if (item.state === 'running') onClose(item.id) }}><X size={11} /></button>}
      </span>)}
      <button ref={add} type="button" className="icon-action small terminal-add" aria-label="新建终端" data-tip={blocked ?? '新建终端'} disabled={!!blocked}
        popoverTarget={menuId} onClick={event => event.stopPropagation()}><md-ripple aria-hidden="true" /><Plus size={14} /></button>
      <div ref={menu} id={menuId} className="shell-menu" popover="auto" role="menu" aria-label="选择 Shell">
        {shells.map(shell => <button key={shell.id} type="button" role="menuitem" className="shell-item"
          onClick={event => {
            event.stopPropagation()
            menu.current!.hidePopover()
            const { term } = xterm.current!
            onOpen(shell.id, { cols: term.cols, rows: term.rows })
          }}>
          <md-ripple aria-hidden="true" /><SquareTerminal size={14} />{shell.name}
        </button>)}
      </div>
    </div>
    <div className="terminal-body">
      <div ref={screen} className="terminal-screen" data-selectable />
      {selected && <button type="button" className="tool-button terminal-quote" onMouseDown={event => event.preventDefault()}
        onClick={() => { onQuote(selected); xterm.current!.term.clearSelection() }}><md-ripple aria-hidden="true" /><MessageSquareQuote size={14} />带入对话</button>}
      {!shown && <p className="terminal-hint">{readOnly ? '暂无可查看的终端。' : blocked ?? '点上方的 + 选择 Shell，在当前 HEAD 的工作目录里新建终端。'}</p>}
      {shown && output === undefined && <p className="terminal-hint">正在读取输出…</p>}
    </div>
    {error && <p className="terminal-error">{error}</p>}
  </div>
}
