import { useLayoutEffect, useRef } from 'react'
import type { HTMLAttributes } from 'react'

const selected = '[aria-selected="true"], [aria-checked="true"]'

export function Slider({ active, className, ...rest }: HTMLAttributes<HTMLDivElement> & { active: string }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = box.current!
    const place = () => {
      const item = element.querySelector<HTMLElement>(selected)
      element.style.setProperty('--slider-x', `${item?.offsetLeft ?? 0}px`)
      element.style.setProperty('--slider-w', `${item?.offsetWidth ?? 0}px`)
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(element)
    return () => observer.disconnect()
  }, [active])
  return <div ref={box} className={'slider ' + (className ?? '')} {...rest} />
}
