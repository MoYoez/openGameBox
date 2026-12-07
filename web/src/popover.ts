// placeBelow puts an opened popover under the button that opened it, kept inside the window.
export function placeBelow(panel: HTMLElement) {
  const anchor = document.querySelector<HTMLElement>(`[popovertarget="${CSS.escape(panel.id)}"]`)!.getBoundingClientRect()
  const gap = 6
  panel.style.left = `${Math.max(8, Math.min(anchor.left, innerWidth - panel.offsetWidth - 8))}px`
  panel.style.top = `${Math.min(anchor.bottom + gap, innerHeight - panel.offsetHeight - 8)}px`
}
