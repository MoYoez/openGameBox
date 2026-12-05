import { createContext } from 'react'
import type { LiveSession } from './live'

// LiveContext gives components the project's live session; it is null outside a project.
export const LiveContext = createContext<LiveSession | null>(null)

// ReadOnlyContext is true for someone who may only read the project.
export const ReadOnlyContext = createContext(false)
