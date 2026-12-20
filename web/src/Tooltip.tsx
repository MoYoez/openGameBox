import { useEffect, useRef } from 'react'

const gap = 8
const edge = 8

export function TooltipLayer() {
  const bubble = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = bubble.current!
    let current: HTMLElement | null = null
    const hide = () => {
      current = null
      if (element.matches(':popover-open')) element.hidePopover()
    }
    const show = (target: HTMLElement) => {
      current = target
      element.textContent = target.dataset.tip!
      if (!element.matches(':popover-open')) element.showPopover()
      const box = target.getBoundingClientRect()
      const left = Math.min(Math.max(box.left + box.width / 2 - element.offsetWidth / 2, edge), innerWidth - element.offsetWidth - edge)
      const top = box.top - element.offsetHeight - gap < edge ? box.bottom + gap : box.top - element.offsetHeight - gap
      element.style.left = `${left}px`
      element.style.top = `${top}px`
    }
    const enter = (event: Event) => {
      const target = (event.target as Element).closest<HTMLElement>('[data-tip]')
      if (!target || target === current) return
      // Closing a popover restores focus before the browser allows another one to open.
      if (event.type === 'focusin') {
        requestAnimationFrame(() => { if (target.matches(':focus-visible')) show(target) })
      } else show(target)
    }
    const leave = (event: Event) => {
      const next = (event as PointerEvent | FocusEvent).relatedTarget as Node | null
      if (current && !(next && current.contains(next))) hide()
    }
    document.addEventListener('pointerover', enter)
    document.addEventListener('focusin', enter)
    document.addEventListener('pointerout', leave)
    document.addEventListener('focusout', leave)
    addEventListener('scroll', hide, true)
    return () => {
      document.removeEventListener('pointerover', enter)
      document.removeEventListener('focusin', enter)
      document.removeEventListener('pointerout', leave)
      document.removeEventListener('focusout', leave)
      removeEventListener('scroll', hide, true)
    }
  }, [])

  return <div ref={bubble} className="tooltip" popover="manual" role="tooltip" />
}
