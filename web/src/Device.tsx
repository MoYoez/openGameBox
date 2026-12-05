import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { GameViewport } from './api'
import { Maximize2, Monitor, Smartphone, Tablet } from 'lucide-react'

export type DeviceId = 'fit' | 'desktop' | 'tablet' | 'phone'

export const devices: Record<DeviceId, { name: string; icon: ReactNode; width?: number; height?: number }> = {
  fit: { name: '自适应', icon: <Maximize2 size={16} /> },
  desktop: { name: '桌面', icon: <Monitor size={16} />, width: 1280, height: 800 },
  tablet: { name: '平板', icon: <Tablet size={16} />, width: 820, height: 1180 },
  phone: { name: '手机', icon: <Smartphone size={16} />, width: 390, height: 844 },
}

// DeviceScreen lays the game out at the device's CSS size and scales it down to fit the stage. In fit mode a game
// that recommends a size is laid out at that size and scaled up or down to fill the stage; otherwise it fills the stage.
export function DeviceScreen({ device, landscape, viewport, children }: { device: DeviceId; landscape: boolean; viewport: GameViewport | null; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setRoom({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [])
  if (device === 'fit' && viewport) {
    const scale = Math.min(room.width / viewport.width, room.height / viewport.height)
    return <div ref={box} className="device-room" data-viewport>
      <div className="device-screen" style={{ width: viewport.width, height: viewport.height, transform: `translate(-50%, -50%) scale(${scale})` }}>{children}</div>
    </div>
  }
  const { width, height } = devices[device]
  if (!width || !height) return <div ref={box} className="device-room">{children}</div>
  const [w, h] = landscape ? [height, width] : [width, height]
  const scale = Math.min(room.width / w, room.height / h, 1)
  return <div ref={box} className="device-room" data-device={device}>
    <div className="device-screen" style={{ width: w, height: h, transform: `translate(-50%, -50%) scale(${scale})` }}>{children}</div>
    <small className="device-size mono">{w}×{h}{scale < 1 ? `，缩放 ${Math.round(scale * 100)}%` : ''}</small>
  </div>
}
