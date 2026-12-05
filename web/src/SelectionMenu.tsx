import { useEffect, useRef, useState } from 'react'
import '@material/web/ripple/ripple.js'
import { Check, Copy, ListPlus, MessageSquareQuote } from 'lucide-react'

const quoted = (text: string) => text.split('\n').map(line => '> ' + line).join('\n')

// SelectionMenu offers actions for text selected inside an element marked data-selectable.
export function SelectionMenu({ onQuote, onQueue }: { onQuote: (text: string) => void; onQueue: (text: string) => void }) {
  const [at, setAt] = useState<{ x: number; y: number; text: string }>()
  const [copied, setCopied] = useState(false)
  // A popover sits in the top layer, so the bar also shows over an open dialog.
  const bar = useRef<HTMLDivElement>(null)
  useEffect(() => { if (at) bar.current!.showPopover() }, [at])

  useEffect(() => {
    const up = (event: MouseEvent) => {
      if ((event.target as Element).closest('.selection-menu')) return
      const selection = getSelection()!
      const text = selection.toString().trim()
      if (!text || !selection.anchorNode?.parentElement?.closest('[data-selectable]')) {
        setAt(undefined)
        return
      }
      const box = selection.getRangeAt(0).getBoundingClientRect()
      setCopied(false)
      setAt({ x: box.left + box.width / 2, y: box.top, text })
    }
    const down = (event: MouseEvent) => { if (!(event.target as Element).closest('.selection-menu')) setAt(undefined) }
    document.addEventListener('mouseup', up)
    document.addEventListener('mousedown', down)
    return () => {
      document.removeEventListener('mouseup', up)
      document.removeEventListener('mousedown', down)
    }
  }, [])

  if (!at) return null
  const done = () => { getSelection()!.removeAllRanges(); setAt(undefined) }
  return <div ref={bar} popover="manual" className="selection-menu" role="toolbar" aria-label="选中的文字" style={{ left: at.x, top: at.y }}>
    <button type="button" onClick={() => navigator.clipboard.writeText(at.text).then(() => setCopied(true))}>
      <md-ripple aria-hidden="true" />{copied ? <Check size={14} /> : <Copy size={14} />}{copied ? '已复制' : '复制'}
    </button>
    <button type="button" onClick={() => { onQuote(quoted(at.text)); done() }}>
      <md-ripple aria-hidden="true" /><MessageSquareQuote size={14} />引用到输入框
    </button>
    <button type="button" onClick={() => { onQueue(quoted(at.text)); done() }}>
      <md-ripple aria-hidden="true" /><ListPlus size={14} />加入待发
    </button>
  </div>
}
