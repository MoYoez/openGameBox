import { useEffect, useId, useRef } from 'react'
import type { ContextUsage } from './api'

const tokens = (value: number) => value >= 1000 ? Math.round(value / 1000) + 'K' : String(value)

export function ContextMeter({ usage }: { usage: ContextUsage }) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const share = Math.min(usage.used / usage.limit, 1)
  const minutes = usage.cacheExpiresAt ? Math.max(0, Math.round((Date.parse(usage.cacheExpiresAt) - Date.now()) / 60000)) : undefined
  const rows: [string, string][] = [
    ['已用', tokens(usage.used)],
    ['上限', tokens(usage.limit)],
    ['剩余', tokens(Math.max(usage.limit - usage.used, 0))],
    ...usage.input !== undefined ? [['本轮输入', tokens(usage.input)] as [string, string]] : [],
    ...usage.cachedInput !== undefined ? [['缓存输入', tokens(usage.cachedInput)] as [string, string]] : [],
    ...minutes !== undefined ? [['提示缓存', `约 ${minutes} 分钟后过期`] as [string, string]] : [],
  ]

  useEffect(() => {
    const element = panel.current!
    const toggle = (event: Event) => {
      if ((event as ToggleEvent).newState !== 'open') return
      const box = trigger.current!.getBoundingClientRect()
      element.style.top = `${Math.max(8, box.top - element.offsetHeight - 6)}px`
      element.style.left = `${Math.min(box.left, innerWidth - element.offsetWidth - 8)}px`
    }
    element.addEventListener('toggle', toggle)
    return () => element.removeEventListener('toggle', toggle)
  }, [])

  return <>
    <button ref={trigger} type="button" className="context-meter" popoverTarget={id} data-level={share > 0.85 ? 'high' : share > 0.6 ? 'mid' : 'low'}
      aria-label={`上下文已用 ${Math.round(share * 100)}%`} data-tip="上下文用量">
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="10" cy="10" r="8" className="track" />
        <circle cx="10" cy="10" r="8" className="value" strokeDasharray={`${share * 50.27} 50.27`} />
      </svg>
      {Math.round(share * 100)}%
    </button>
    <div ref={panel} id={id} className="usage-panel popover-surface" popover="auto">
      <p className="usage-title">上下文用量</p>
      <div className="usage-bar" data-level={share > 0.85 ? 'high' : share > 0.6 ? 'mid' : 'low'}><i style={{ width: `${share * 100}%` }} /></div>
      <table>
        <tbody>{rows.map(([label, value]) => <tr key={label}><th>{label}</th><td className="mono">{value}</td></tr>)}</tbody>
      </table>
    </div>
  </>
}
