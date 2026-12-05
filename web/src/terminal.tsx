import { useEffect, useId, useRef } from 'react'
import '@material/web/ripple/ripple.js'
import { Terminal as Xterm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { Plus, SquareTerminal, X } from 'lucide-react'
import type { Terminal, TerminalSize } from './api'

export interface Shell {
  id: string
  name: string
}

interface TerminalPaneProps {
  terminals: Terminal[]
  outputs: Record<number, string>
  active?: number
  shells: Shell[]
  ready: boolean
  error?: string
  onSelect: (id: number) => void
  onOpen: (shell: string, size: TerminalSize) => void
  onInput: (id: number, data: string) => Promise<unknown>
  onResize: (id: number, size: TerminalSize) => void
  onClose: (id: number) => void
}

export function TerminalPane({ terminals, outputs, active, shells, ready, error, onSelect, onOpen, onInput, onResize, onClose }: TerminalPaneProps) {
  const menuId = useId()
  const add = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const screen = useRef<HTMLDivElement>(null)
  const xterm = useRef<{ term: Xterm; fit: FitAddon }>(null)
  // written is how much of the shown terminal's output the emulator has drawn.
  const written = useRef<{ id?: number; length: number }>({ length: 0 })
  // Keystrokes go out one request at a time so they reach the Shell in order; those typed meanwhile are batched.
  const queue = useRef<{ id?: number; pending: string; sending: boolean }>({ pending: '', sending: false })
  const sessions = terminals.filter(item => item.state === 'running' || item.source === 'agent')
  const shown = sessions.find(item => item.id === active) ?? sessions.at(-1)
  const output = shown ? outputs[shown.id] : undefined
  const writable = shown?.source === 'author' && shown.state === 'running'
  const live = useRef({ shown, writable, onInput, onResize })
  live.current = { shown, writable, onInput, onResize }

  useEffect(() => {
    const font = getComputedStyle(document.documentElement).getPropertyValue('--term')
    const term = new Xterm({ fontFamily: font, fontSize: 13, lineHeight: 1.2, cursorBlink: true, scrollback: 5000,
      theme: { background: '#16181d', foreground: '#d4d4d8', cursor: '#4ade80', selectionBackground: '#3f3f46' } })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(screen.current!)
    fit.fit()
    xterm.current = { term, fit }
    const send = () => {
      const q = queue.current
      if (q.sending || q.pending === '') return
      const data = q.pending
      q.pending = ''
      q.sending = true
      live.current.onInput(q.id!, data).finally(() => { q.sending = false; send() })
    }
    const typed = term.onData(data => {
      const { shown, writable } = live.current
      if (!writable) return
      const q = queue.current
      if (q.id !== shown!.id) Object.assign(q, { id: shown!.id, pending: '' })
      q.pending += data
      send()
    })
    const resized = term.onResize(({ cols, rows }) => {
      const { shown, writable } = live.current
      if (writable) live.current.onResize(shown!.id, { cols, rows })
    })
    const observer = new ResizeObserver(() => fit.fit())
    observer.observe(screen.current!)
    return () => { observer.disconnect(); typed.dispose(); resized.dispose(); term.dispose() }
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
      {sessions.map(item => <span key={item.id} role="tab" aria-selected={item.id === shown?.id} className="terminal-tab" data-state={item.state}
        onClick={() => onSelect(item.id)}>
        <span className="terminal-source">{item.source === 'agent' ? 'Agent' : item.shell}</span>
        {item.source === 'agent' && <span className="mono">{item.command}</span>}
        {item.source === 'author' && <button type="button" className="tab-close" aria-label="关闭终端" data-tip="关闭终端"
          onClick={event => { event.stopPropagation(); onClose(item.id) }}><X size={11} /></button>}
      </span>)}
      <button ref={add} type="button" className="icon-action small terminal-add" aria-label="新建终端" data-tip="新建终端" disabled={!ready}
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
      {!shown && <p className="terminal-hint">{ready ? '点上方的 + 选择 Shell，在当前 HEAD 的工作目录里新建终端。' : '没有在线的 Agent，无法新建终端。'}</p>}
      {shown && output === undefined && <p className="terminal-hint">正在读取输出…</p>}
    </div>
    {error && <p className="terminal-error">{error}</p>}
  </div>
}
