import * as Y from 'yjs'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness'
import { fromBase64, toBase64 } from 'lib0/buffer'
import { withShare } from './api'
import type { DeviceId } from './Device'
import type { WorkspaceState } from './layout'

export interface Peer { id: number; name: string; uuid: string; color: string; avatarUrl: string | null }

// An offset identifies a character in the same text even when it wraps onto a different line.
export interface Pointer {
  atom: string
  anchor?: string
  control?: string
  offset?: number
  x: number
  y: number
}
export interface ScrollPoint {
  area: string
  anchor?: string
  offset?: number
  top: number
  left: number
  bottom?: boolean
}
export interface Region { x: number; y: number; width: number; height: number }

export interface LiveView extends WorkspaceState {
  versionId: string
  conversation: number
  files: { path: string; versionId: string }[]
  file?: string
  terminal?: number
  device: DeviceId
  landscape: boolean
  expanded: Record<string, boolean>
  overlay?: 'changes' | 'plan' | 'settings' | 'share' | 'publish'
  changeFile?: string
  plan?: number
  preview?: string
}

export interface Presence {
  view?: LiveView
  pointer?: Pointer | null
  scroll?: ScrollPoint[]
  region?: Region | null
}

interface Frame {
  type: string
  peer?: number
  doc?: string
  update?: string
  updates?: string[]
  seed?: boolean
  data?: unknown
  peers?: Peer[]
  self?: number
}

export interface SharedDoc {
  text: Y.Text
  awareness: Awareness
  close: () => void
}

const reconnectDelay = 3000
const pointerInterval = 50
// A recreated room must give the same committed text the same Yjs item IDs.
const seedClientId = 0

// LiveSession is one browser's place in a project's live room.
export class LiveSession {
  peers: Peer[] = []
  self = 0
  presence = new Map<number, Presence>()
  private ws!: WebSocket
  private mine: Presence = {}
  private listeners = new Set<() => void>()
  private docs = new Map<string, (frame: Frame) => void>()
  private timer = 0
  private reconnect = 0
  private queued = false
  private closed = false

  constructor(private url: string) {
    this.connect()
  }

  private connect() {
    this.ws = new WebSocket(this.url)
    this.ws.onopen = () => {
      this.flush()
      for (const key of this.docs.keys()) this.send({ type: 'doc.join', doc: key })
    }
    this.ws.onmessage = event => this.receive(JSON.parse(event.data) as Frame)
    this.ws.onclose = () => {
      this.peers = []
      this.presence.clear()
      this.emit()
      if (!this.closed) this.reconnect = setTimeout(() => this.connect(), reconnectDelay)
    }
  }

  close() {
    this.closed = true
    clearTimeout(this.timer)
    clearTimeout(this.reconnect)
    this.ws.close()
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private emit() {
    for (const listener of this.listeners) listener()
  }

  send(frame: Frame) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(frame))
  }

  // setPresence merges a change into this browser's presence; pointer moves are sent at most every pointerInterval.
  setPresence(change: Presence) {
    this.mine = { ...this.mine, ...change }
    if (this.queued) return
    this.queued = true
    this.timer = setTimeout(() => this.flush(), pointerInterval)
  }

  private flush() {
    this.queued = false
    this.send({ type: 'presence', data: this.mine })
  }

  private receive(frame: Frame) {
    switch (frame.type) {
      case 'peers':
        this.peers = frame.peers!
        this.self = frame.self!
        for (const id of this.presence.keys()) if (!this.peers.some(peer => peer.id === id)) this.presence.delete(id)
        // Someone joined: they need to know where everyone is.
        this.flush()
        this.emit()
        return
      case 'presence':
        this.presence.set(frame.peer!, frame.data as Presence)
        this.emit()
        return
    }
    this.docs.get(frame.doc!)?.(frame)
  }

  peer(id: number) {
    return this.peers.find(peer => peer.id === id)
  }

  // openDoc joins the shared document for key. The core names one joiner to fill it with the file's text.
  openDoc(key: string, content: string, readOnly: boolean, onSaved: (data: unknown) => void): SharedDoc {
    const doc = new Y.Doc()
    const text = doc.getText('content')
    let joined = false
    const awareness = new Awareness(doc)
    const me = this.peer(this.self)
    awareness.setLocalStateField('user', { name: me?.name ?? '我', color: me?.color ?? '#0284c7', colorLight: (me?.color ?? '#0284c7') + '33' })
    const remote = 'remote'
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== remote) this.send({ type: 'doc.update', doc: key, update: toBase64(update) })
    })
    awareness.on('update', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      if (origin !== remote) this.send({ type: 'doc.awareness', doc: key, update: toBase64(encodeAwarenessUpdate(awareness, [...added, ...updated, ...removed])) })
    })
    this.docs.set(key, frame => {
      switch (frame.type) {
        case 'doc.state':
          for (const update of frame.updates ?? []) Y.applyUpdate(doc, fromBase64(update), remote)
          if (frame.seed && !joined) {
            const seed = new Y.Doc()
            seed.clientID = seedClientId
            seed.getText('content').insert(0, content)
            Y.applyUpdate(doc, Y.encodeStateAsUpdate(seed), remote)
            seed.destroy()
          }
          // Rejoining merges edits made on both sides of the disconnect, including deletions.
          if (frame.seed || (joined && !readOnly)) {
            this.send({ type: 'doc.update', doc: key, update: toBase64(Y.encodeStateAsUpdate(doc)) })
          }
          joined = true
          awareness.setLocalState(awareness.getLocalState())
          return
        case 'doc.update':
          Y.applyUpdate(doc, fromBase64(frame.update!), remote)
          return
        case 'doc.awareness':
          applyAwarenessUpdate(awareness, fromBase64(frame.update!), remote)
          return
        case 'doc.saved':
          onSaved(frame.data)
      }
    })
    this.send({ type: 'doc.join', doc: key })
    return {
      text, awareness,
      close: () => {
        this.docs.delete(key)
        this.send({ type: 'doc.leave', doc: key })
        awareness.destroy()
        doc.destroy()
      },
    }
  }
}

export const liveUrl = (projectId: string) =>
  withShare(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/v1/projects/${projectId}/live`)
