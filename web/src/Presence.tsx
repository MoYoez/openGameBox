import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { RefObject } from 'react'
import '@material/web/ripple/ripple.js'
import { LiveSession, liveUrl } from './live'
import type { Presence } from './live'

// useLive keeps a live session for the project open while the page shows it.
export function useLive(projectId: string) {
  const [live, setLive] = useState<LiveSession | null>(null)
  useEffect(() => {
    const session = new LiveSession(liveUrl(projectId))
    setLive(session)
    return () => session.close()
  }, [projectId])
  return live
}

// usePeers returns the other collaborators, leaving out this account's own other tabs and browsers. It re-renders when someone comes or goes, and with
// presence set also on every move; only the small presence views ask for that.
export function usePeers(live: LiveSession | null, presence = false) {
  useSyncExternalStore(
    listener => live ? live.subscribe(listener) : () => {},
    () => live ? live.peers.map(peer => peer.id).join(',') + (presence ? JSON.stringify([...live.presence]) : '') : '',
  )
  const me = live?.peer(live.self)
  return live ? live.peers.filter(peer => peer.uuid !== me?.uuid) : []
}

// useView follows what one collaborator is looking at.
export function useView(live: LiveSession | null, peer?: number) {
  const view = useSyncExternalStore(
    listener => live ? live.subscribe(listener) : () => {},
    () => peer === undefined ? '' : JSON.stringify(live?.presence.get(peer)?.view ?? null),
  )
  return view ? JSON.parse(view) as Presence['view'] | null : null
}

const atomName: Record<string, string> = { talk: '对话', play: '试玩', history: '版本', terminal: '终端', logs: '日志' }

export function whereLabel(presence?: Presence) {
  const view = presence?.view
  if (!view) return '刚进来'
  return view.file ? `正在看 ${view.file.split('/').at(-1)}` : `正在看${atomName[view.atom] ?? view.atom}`
}

export function PeerBar({ live, following, onFollow }: { live: LiveSession; following?: number; onFollow: (peer?: number) => void }) {
  // Someone with several tabs open shows once.
  const peers = usePeers(live, true).filter((peer, index, all) => all.findIndex(other => other.uuid === peer.uuid) === index)
  if (peers.length === 0) return null
  return <div className="peer-bar" role="group" aria-label="正在协作的人">
    {peers.map(peer => <button key={peer.id} type="button" className="peer" style={{ '--peer': peer.color } as React.CSSProperties}
      aria-pressed={following === peer.id} data-tip={`${peer.name}，${whereLabel(live.presence.get(peer.id))}。${following === peer.id ? '点一下停止跟随' : '点一下跟着他看'}`}
      onClick={() => onFollow(following === peer.id ? undefined : peer.id)}>
      <md-ripple aria-hidden="true" />{peer.avatarUrl ? <img className="peer-avatar" src={peer.avatarUrl} alt="" /> : <span className="peer-initial">{peer.name.slice(0, 1)}</span>}
    </button>)}
  </div>
}

// LiveCursors draws the others' pointers over the panes they point at, and their picking region over the game.
export function LiveCursors({ live, frame, overlay }: { live: LiveSession; frame: RefObject<HTMLIFrameElement | null>; overlay?: string }) {
  const peers = usePeers(live, true)
  // The layer sits in the top layer and moves above every dialog that opens after it.
  const layer = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = layer.current!
    if (element.matches(':popover-open')) element.hidePopover()
    element.showPopover()
  }, [overlay])
  return <div ref={layer} popover="manual" className="live-cursors" aria-hidden="true">
    {peers.map(peer => {
      const presence = live.presence.get(peer.id)
      const pointer = presence?.pointer
      const anchor = pointer && (pointer.atom === 'game' ? frame.current : document.querySelector<HTMLElement>(`[data-atom="${pointer.atom}"]:not([hidden])`))
      const box = anchor?.getBoundingClientRect()
      const game = frame.current?.getBoundingClientRect()
      const region = presence?.region
      return <span key={peer.id} style={{ '--peer': peer.color } as React.CSSProperties}>
        {pointer && box && box.width > 0 && <span className="live-cursor" style={{ left: box.left + pointer.x * box.width, top: box.top + pointer.y * box.height }}>
          <svg width="14" height="14" viewBox="0 0 14 14"><path d="M1 1l11 5-5 1.5L5.5 13z" /></svg>
          <b>{peer.name}</b>
        </span>}
        {region && game && game.width > 0 && <span className="live-region" style={{
          left: game.left + region.x / 100 * game.width, top: game.top + region.y / 100 * game.height,
          width: region.width / 100 * game.width, height: region.height / 100 * game.height,
        }} />}
      </span>
    })}
  </div>
}
