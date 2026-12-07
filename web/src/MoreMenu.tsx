import { useEffect, useId, useRef } from 'react'
import type { ReactNode } from 'react'
import '@material/web/ripple/ripple.js'
import { Check, Ellipsis } from 'lucide-react'

export interface MoreItem {
  label: string
  icon: ReactNode
  // checked marks the current choice of a group of options; absent for plain actions.
  checked?: boolean
  disabled?: boolean
  run: () => void
}

// MoreMenu holds the toolbar actions that do not fit a narrow pane. The toolbar shows it only then,
// so each item also stays in the toolbar itself.
export function MoreMenu({ groups }: { groups: { label?: string; items: MoreItem[] }[] }) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = menu.current!
    const toggle = (event: Event) => {
      if ((event as ToggleEvent).newState !== 'open') return
      const box = trigger.current!.getBoundingClientRect()
      element.style.top = `${box.bottom + 6}px`
      element.style.left = `${Math.max(8, box.right - element.offsetWidth)}px`
    }
    element.addEventListener('toggle', toggle)
    return () => element.removeEventListener('toggle', toggle)
  }, [])
  const run = (action: () => void) => { menu.current!.hidePopover(); action() }

  return <>
    <button ref={trigger} type="button" className="icon-action more-button" popoverTarget={id} aria-label="更多" data-tip="更多">
      <md-ripple aria-hidden="true" /><Ellipsis size={18} />
    </button>
    <div ref={menu} id={id} className="more-menu popover-surface" popover="auto" role="menu" aria-label="更多">
      {groups.map((group, index) => <div key={index} className="more-group" role="group" aria-label={group.label}>
        {group.label && <p className="more-group-label">{group.label}</p>}
        {group.items.map(item => <button key={item.label} type="button" className="menu-row" disabled={item.disabled}
          role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.checked} onClick={() => run(item.run)}>
          <md-ripple aria-hidden="true" />{item.icon}<span>{item.label}</span>{item.checked && <Check size={15} className="more-check" />}
        </button>)}
      </div>)}
    </div>
  </>
}
