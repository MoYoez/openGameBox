import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import '@material/web/ripple/ripple.js'
import { GitBranch, Plus, SquareTerminal, X } from 'lucide-react'
import type { Terminal } from './api'

const ansi = /\x1b\[[0-9;?]*[ -/]*[@-~]/g
const clearScreen = /\x1b\[[23]J|\x1bc/g
// The shell runs on pipes without a TTY, so the page clears the screen for these commands itself.
const clearCommands = new Set(['clear', 'cls', 'clear-host'])

// visible keeps the output after the last clear, whether the shell sent one or the author typed it.
function visible(output: string, from: number) {
  const tail = output.slice(from)
  let at = 0
  for (const match of tail.matchAll(clearScreen)) at = match.index + match[0].length
  return tail.slice(at).replace(ansi, '')
}

export interface Shell {
  id: string
  name: string
}

interface TerminalPaneProps {
  terminals: Terminal[]
  outputs: Record<number, string>
  active?: number
  versionId: string
  branch: string | null
  shells: Shell[]
  ready: boolean
  error?: string
  onSelect: (id: number) => void
  onOpen: (shell: string) => void
  onInput: (id: number, line: string) => void
  onClose: (id: number) => void
}

export function TerminalPane({ terminals, outputs, active, versionId, branch, shells, ready, error, onSelect, onOpen, onInput, onClose }: TerminalPaneProps) {
  const [command, setCommand] = useState('')
  const [cleared, setCleared] = useState<Record<number, number>>({})
  const menuId = useId()
  const add = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const screen = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const sessions = terminals.filter(item => item.state === 'running' || item.source === 'agent')
  const shown = sessions.find(item => item.id === active) ?? sessions.at(-1)
  const output = shown ? outputs[shown.id] : undefined
  const writable = shown?.source === 'author' && shown.state === 'running'

  useEffect(() => {
    screen.current?.scrollTo({ top: screen.current.scrollHeight })
  }, [output, shown?.id])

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

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setCommand('')
    if (clearCommands.has(command.trim().toLowerCase())) {
      setCleared(all => ({ ...all, [shown!.id]: output?.length ?? 0 }))
      return
    }
    onInput(shown!.id, command)
  }


  return <div className="terminal" onClick={() => input.current?.focus()}>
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
          onClick={event => { event.stopPropagation(); menu.current!.hidePopover(); onOpen(shell.id) }}>
          <md-ripple aria-hidden="true" /><SquareTerminal size={14} />{shell.name}
        </button>)}
      </div>
    </div>
    <div ref={screen} className="terminal-screen" data-selectable>
      {shown ? <pre key={shown.id}>{output === undefined ? '正在读取输出…' : visible(output, cleared[shown.id] ?? 0)}</pre>
        : <div className="terminal-empty">
          <p className="terminal-hint">{ready ? '点上方的 + 选择 Shell，在当前 HEAD 的工作目录里新建终端。' : '没有在线的 Agent，无法新建终端。'}</p>
        </div>}
      {writable && <form className="prompt-line" onSubmit={submit}>
        <span className="prompt">
          <span className="prompt-dir">~/game</span>
          <span className="prompt-git"><GitBranch size={11} />{branch ?? versionId.slice(0, 7)}</span>
          <span className="prompt-arrow">❯</span>
        </span>
        <input ref={input} className="mono" value={command} aria-label="终端命令" spellCheck={false} autoComplete="off" onChange={event => setCommand(event.target.value)} />
      </form>}
      {error && <p className="terminal-error">{error}</p>}
    </div>
  </div>
}
