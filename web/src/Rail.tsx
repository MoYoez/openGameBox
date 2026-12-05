import { useEffect, useState } from 'react'
import type { RefObject } from 'react'

interface Tick {
  top: number
  you: boolean
  label: string
  element: HTMLElement
}

export function Rail({ list, version }: { list: RefObject<HTMLOListElement | null>; version: unknown }) {
  const [ticks, setTicks] = useState<Tick[]>([])
  const [view, setView] = useState({ top: 0, height: 1 })

  useEffect(() => {
    const element = list.current!
    const measure = () => {
      const total = element.scrollHeight
      setTicks([...element.children].map(child => {
        const item = child as HTMLElement
        return { top: item.offsetTop / total, you: item.classList.contains('you'), label: item.innerText.slice(0, 60), element: item }
      }))
      setView({ top: element.scrollTop / total, height: element.clientHeight / total })
    }
    measure()
    element.addEventListener('scroll', measure)
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => {
      element.removeEventListener('scroll', measure)
      observer.disconnect()
    }
  }, [version])

  if (view.height >= 1) return null
  return <div className="rail" aria-hidden="true">
    {ticks.map((tick, index) => <button key={index} type="button" tabIndex={-1} className="rail-tick" data-you={tick.you || undefined}
      style={{ top: `${tick.top * 100}%` }} data-tip={tick.label} onClick={() => tick.element.scrollIntoView({ block: 'start', behavior: 'smooth' })} />)}
  </div>
}
