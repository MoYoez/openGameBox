import type { SetupSettings, TunnelState } from './api'
import { say } from './simple'

// Address fields can contain a URL, a bare host or an unfinished edit.
function hostname(address: string) {
  const value = address.trim()
  return URL.parse(/^https?:\/\//i.test(value) ? value : `http://${value}`)?.hostname
}

export function loopback(address = '') {
  const host = hostname(address)
  return host === 'localhost' || host === 'localhost.' || host === '[::1]' || address.trim() === '::1' ||
    /^127(?:\.\d+){3}$/.test(host ?? '') || /^\[::ffff:7f[\da-f]{2}:[\da-f]{1,4}\]$/.test(host ?? '')
}

// RFC 1918 (including IPv4-mapped IPv6) and IPv6 unique local addresses.
export function privateNetwork(address = '') {
  const host = hostname(address)
  if (!host) return false
  return /^(?:10\.\d+|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+$/.test(host)
    || /^\[(?:f[cd][\da-f]{2}|::ffff:(?:a[\da-f]{2}|ac1[\da-f]|c0a8)):/.test(host)
}

export const localLinkHint = '这是本地地址，只能在运行创作室的设备上打开。'
export const privateLinkHint = '这是内网地址，未接入这个内网的设备可能无法访问。'

export function coreOrigin(address: string) {
  const value = address.trim()
  if (!/^https?:\/\/[^/?#]+\/?$/i.test(value)) return ''
  const url = URL.parse(value)
  if (!url || url.username || url.password || url.pathname !== '/') return ''
  return url.origin
}

export function publicAddress(tunnel?: TunnelState | null, settings?: SetupSettings) {
  return tunnel?.publicUrl || settings?.shareUrl
}

// An external forwarder supplies the share address, not a process for Studio to start.
export type PublicLink = SetupSettings['tunnel'] | { provider: 'external'; address: string }

export function publicLink(settings: SetupSettings): PublicLink {
  return settings.tunnel ?? (settings.shareUrl ? { provider: 'external', address: settings.shareUrl } : null)
}

export function linkFields(link: PublicLink) {
  if (!link) return { tunnel: null, shareUrl: '' }
  if (link.provider === 'external') return { tunnel: null, shareUrl: coreOrigin(link.address) }
  return { tunnel: link }
}

export function shareHint(address: string) {
  if (loopback(address)) return localLinkHint + '要分享给别人，请开启公开链接或填写对方能访问的地址。'
  const url = URL.parse(address)
  if (!url || !['http:', 'https:'].includes(url.protocol)) return '请填写以 http:// 或 https:// 开头的完整地址。'
  if (privateNetwork(address)) return privateLinkHint
  const ip = /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) || url.hostname.startsWith('[')
  if (ip || url.protocol === 'http:') return say('这个地址是 http 或纯 IP，外网的人可能打不开，部分浏览器还会拦截。推荐开启公开链接（隧道映射）或给服务器配域名和 HTTPS，也可以把游戏发布到托管服务；适合哪种托管要看游戏类型，可以在对话里输入 /publish 让 AI 判断。', '这个地址别人可能打不开。要发给别人，请先开启公开链接。')
}
