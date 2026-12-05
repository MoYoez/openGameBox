import { useEffect, useId, useRef } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import '@material/web/ripple/ripple.js'
import { ChevronDown } from 'lucide-react'

export interface PickerOption {
  value: string
  label: ReactNode
  detail?: ReactNode
  disabled?: boolean
}

export interface PickerGroup {
  label?: ReactNode
  note?: ReactNode
  options: PickerOption[]
}

interface PickerProps {
  label: string
  value: string
  groups: PickerGroup[]
  onChange: (value: string) => void
  children: ReactNode
  disabled?: boolean
  className?: string
}

export function Picker({ label, value, groups, onChange, children, disabled, className }: PickerProps) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = menu.current!
    const toggle = (event: Event) => {
      if ((event as ToggleEvent).newState !== 'open') return
      const box = trigger.current!.getBoundingClientRect()
      element.style.minWidth = `${box.width}px`
      element.style.top = `${Math.min(box.bottom + 6, innerHeight - element.offsetHeight - 8)}px`
      element.style.left = `${Math.min(box.left, innerWidth - element.offsetWidth - 8)}px`
      element.querySelector<HTMLElement>('[aria-selected="true"]:not([aria-disabled="true"]), [role="option"]:not([aria-disabled="true"])')?.focus()
    }
    element.addEventListener('toggle', toggle)
    return () => element.removeEventListener('toggle', toggle)
  }, [])

  function choose(option: PickerOption) {
    if (option.disabled) return
    menu.current!.hidePopover()
    trigger.current!.focus()
    if (option.value !== value) onChange(option.value)
  }
  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = [...menu.current!.querySelectorAll<HTMLElement>('[role="option"]:not([aria-disabled="true"])')]
    const at = items.indexOf(document.activeElement as HTMLElement)
    items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus()
  }

  return <>
    <button ref={trigger} type="button" className={'picker ' + (className ?? '')} popoverTarget={id} disabled={disabled}
      aria-haspopup="listbox" aria-label={label}>
      <md-ripple aria-hidden="true" />
      <span className="picker-value">{children}</span>
      <ChevronDown className="picker-caret" size={14} aria-hidden="true" />
    </button>
    <div ref={menu} id={id} className="picker-menu popover-surface" popover="auto" role="listbox" aria-label={label} onKeyDown={move}>
      {groups.map((group, index) => <div key={index} role="group" className="picker-group">
        {group.label && <p className="picker-group-label">{group.label}{group.note && <span>{group.note}</span>}</p>}
        {group.options.map(option => <div key={option.value} role="option" tabIndex={-1} className="picker-option"
          aria-selected={option.value === value} aria-disabled={option.disabled || undefined}
          onClick={() => choose(option)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(option) } }}>
          {!option.disabled && <md-ripple aria-hidden="true" />}
          <span className="picker-check" aria-hidden="true" />
          <span className="picker-text">
            <span className="picker-label">{option.label}</span>
            {option.detail && <span className="picker-detail">{option.detail}</span>}
          </span>
        </div>)}
      </div>)}
    </div>
  </>
}
