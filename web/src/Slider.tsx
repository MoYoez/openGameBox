import { useLayoutEffect, useRef } from 'react'
import type { HTMLAttributes } from 'react'

const selected = '[aria-selected="true"], [aria-checked="true"]'

export function Slider({ active, className, ...rest }: HTMLAttributes<HTMLDivElement> & { active: string | number }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = box.current!
    const place = () => {
      // A reordered tab can keep its identity and width but move to a different slot.
      const item = typeof active === 'number' ? element.children[active] as HTMLElement : element.querySelector<HTMLElement>(selected)
      element.style.setProperty('--slider-x', `${item?.offsetLeft ?? 0}px`)
      element.style.setProperty('--slider-w', `${item?.offsetWidth ?? 0}px`)
      if (typeof active === 'number') item?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(element)
    return () => observer.disconnect()
  }, [active])
  return <div ref={box} className={'slider ' + (className ?? '')} {...rest} />
}
