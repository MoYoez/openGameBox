import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { RefObject } from 'react'
import '@material/web/ripple/ripple.js'
import { applyScroll, locatePointer, pointerAt, readScroll } from './anchors'
import { LiveSession, liveUrl } from './live'
import type { LiveView, Presence } from './live'
import { say } from './simple'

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
  return useMemo(() => view ? JSON.parse(view) as LiveView | null : null, [view])
}

const atomName: Record<string, string> = { talk: '对话', play: '试玩', file: '文件', terminal: '终端', logs: '日志' }

export function whereLabel(presence?: Presence) {
  const view = presence?.view
  if (!view) return '刚进来'
  return view.atom === 'file' && view.file ? `正在看 ${view.file.split('/').at(-1)}` : `正在看${view.atom === 'history' ? say('版本', '历史记录') : atomName[view.atom]}`
}

export function PeerBar({ live, following, onFollow }: { live: LiveSession; following?: number; onFollow: (peer?: number) => void }) {
  // Someone with several tabs open shows once.
  const peers = usePeers(live, true).filter((peer, index, all) => all.findIndex(other => other.uuid === peer.uuid) === index)
  if (peers.length === 0) return null
  return <div className="peer-bar" role="group" aria-label="正在协作的人">
    {peers.map(peer => {
      const presence = live.presence.get(peer.id)
      const active = following === peer.id
      const tip = !presence?.view ? '正在连接' : !presence.view.layout ? '对方正在用旧版创作室，刷新后才能跟随'
        : `${whereLabel(presence)}。${active ? '点击退出跟随' : '点击跟随'}`
      return <button key={peer.id} type="button" className="peer" aria-label={`${active ? '退出跟随' : '跟随'}${peer.name}`} style={{ '--peer': peer.color } as React.CSSProperties}
        disabled={!presence?.view?.layout} aria-pressed={active} data-tip={`${peer.name}，${tip}`}
        data-click-tip={active ? '已回到自己的视图' : `正在跟随 ${peer.name}，再点头像退出`}
        onClick={() => onFollow(active ? undefined : peer.id)}>
        <md-ripple aria-hidden="true" />{peer.avatarUrl ? <img className="peer-avatar" src={peer.avatarUrl} alt="" /> : <span className="peer-initial">{peer.name.slice(0, 1)}</span>}
      </button>
    })}
  </div>
}

// LiveCursors draws the others' pointers over the panes they point at, and their picking region over the game.
export function LiveCursors({ live, frame, following, overlay, preview }: {
  live: LiveSession; frame: RefObject<HTMLIFrameElement | null>; following?: number; overlay?: string; preview?: string
}) {
  const peers = usePeers(live, true)
  // The layer sits in the top layer and moves above every dialog that opens after it.
  const layer = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = layer.current!
    if (element.matches(':popover-open')) element.hidePopover()
    element.showPopover()
  }, [overlay, preview])

  // Measure only after React has switched the pane and laid out its disclosures.
  const draw = useEffectEvent((align: boolean) => {
    const watched = following === undefined ? undefined : live.presence.get(following)
    if (align) watched?.scroll?.forEach(applyScroll)
    for (const peer of peers) {
      const cursor = layer.current!.querySelector<HTMLElement>(`[data-peer="${peer.id}"]`)!
      const pointer = live.presence.get(peer.id)?.pointer
      const point = pointer && locatePointer(pointer, frame.current, align && peer.id === following)
      cursor.hidden = !point
      if (point) {
        cursor.style.left = `${point.x}px`
        cursor.style.top = `${point.y}px`
      }
    }
  })
  useLayoutEffect(() => { draw(true) })
  useEffect(() => {
    if (!peers.length) return
    let mouse: { x: number; y: number } | undefined
    const move = (event: PointerEvent) => {
      mouse = { x: event.clientX, y: event.clientY }
      live.setPresence({ pointer: pointerAt(event.target as Element, mouse) })
    }
    const leave = () => {
      mouse = undefined
      live.setPresence({ pointer: null })
    }
    const scroll = (event: Event) => {
      if (!(event.target instanceof Element) || !event.target.closest('[data-area]')) return
      if (following === undefined) {
        const target = mouse && document.elementFromPoint(mouse.x, mouse.y)
        live.setPresence({ scroll: readScroll(), pointer: mouse && target ? pointerAt(target, mouse) : null })
      }
      draw(false)
    }
    const resize = () => {
      if (following === undefined) live.setPresence({ scroll: readScroll() })
      draw(true)
    }
    const observer = new ResizeObserver(resize)
    for (const pane of document.querySelectorAll('.pane, .sidebar-rail')) observer.observe(pane)
    // File content, diff lines and conversation rows can arrive after the view frame.
    const content = new MutationObserver(() => draw(true))
    if (following !== undefined) {
      for (const root of document.querySelectorAll('.project-body, .changes-dialog')) content.observe(root, { childList: true, subtree: true })
    }
    document.addEventListener('pointermove', move)
    document.addEventListener('pointerdown', move)
    document.documentElement.addEventListener('pointerleave', leave)
    document.addEventListener('scroll', scroll, true)
    return () => {
      observer.disconnect()
      content.disconnect()
      document.removeEventListener('pointermove', move)
      document.removeEventListener('pointerdown', move)
      document.documentElement.removeEventListener('pointerleave', leave)
      document.removeEventListener('scroll', scroll, true)
    }
  }, [live, following, peers.length])
  return <div ref={layer} popover="manual" className="live-cursors" aria-hidden="true">
    {peers.map(peer => {
      const presence = live.presence.get(peer.id)
      const game = frame.current?.getBoundingClientRect()
      const region = presence?.region
      return <span key={peer.id} style={{ '--peer': peer.color } as React.CSSProperties}>
        <span className="live-cursor" data-peer={peer.id} hidden>
          <svg width="14" height="14" viewBox="0 0 14 14"><path d="M1 1l11 5-5 1.5L5.5 13z" /></svg>
          <b>{peer.name}</b>
        </span>
        {region && game && game.width > 0 && <span className="live-region" style={{
          left: game.left + region.x / 100 * game.width, top: game.top + region.y / 100 * game.height,
          width: region.width / 100 * game.width, height: region.height / 100 * game.height,
        }} />}
      </span>
    })}
  </div>
}
