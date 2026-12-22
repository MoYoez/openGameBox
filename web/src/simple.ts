import { useSyncExternalStore } from 'react'

// Simple mode drops the terminal, Git and runner details, and names things the way an office app does.
// Each browser keeps its own choice.
const simpleKey = 'opengamebox.simple'
const listeners = new Set<() => void>()
const isSimple = () => localStorage.getItem(simpleKey) === '1'

// modeChosen tells whether this browser has picked a mode yet.
export const modeChosen = () => localStorage.getItem(simpleKey) !== null

export function setSimple(on: boolean) {
  localStorage.setItem(simpleKey, on ? '1' : '0')
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const useSimple = () => useSyncExternalStore(subscribe, isSimple)

// say picks the wording of the current mode. Components take it from useSay, so they follow a change of mode.
export const say = (standard: string, simple: string) => isSimple() ? simple : standard
export function useSay() {
  useSimple()
  return say
}
