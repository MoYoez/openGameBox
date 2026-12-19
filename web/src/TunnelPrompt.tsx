import { useState } from 'react'
import type { FormEvent } from 'react'
import '@material/web/ripple/ripple.js'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Globe } from 'lucide-react'
import { getSetup, meKey, reconnectTunnel, saveSetup, setupKey, tunnelQuery } from './api'
import type { Author, SetupSettings } from './api'
import { Choice } from './controls'

type Way = 'quick' | 'ngrok' | 'own'

// TunnelPrompt shows when links point at this machine's loopback address, which nobody else can
// open, and offers to switch to a public link: a temporary Cloudflare address, ngrok, or an address
// the author forwards with a tool of their own, such as SakuraFRP or frp. A tunnel starts at once.
// When the instance has a public link that is starting or not running, it says so instead, and offers
// to start again one that is not running.
export function TunnelPrompt({ title = '这个链接只有这台电脑能打开', purpose = '要发给别人' }: { title?: string; purpose?: string }) {
  const client = useQueryClient()
  // Only an instance admin can turn on the public link.
  const admin = client.getQueryData<Author | null>(meKey)?.admin === true
  const setup = useQuery({ queryKey: setupKey, queryFn: getSetup, enabled: admin })
  const [way, setWay] = useState<Way>('quick')
  const [token, setToken] = useState('')
  const [domain, setDomain] = useState('')
  const [address, setAddress] = useState('')
  const save = useMutation({
    mutationFn: (settings: SetupSettings) => saveSetup(settings),
    onSuccess: next => client.setQueryData(setupKey, next),
    onSettled: () => client.invalidateQueries({ queryKey: tunnelQuery.queryKey }),
  })
  const status = useQuery(tunnelQuery)
  const reconnect = useMutation({ mutationFn: reconnectTunnel, onSettled: () => client.invalidateQueries({ queryKey: tunnelQuery.queryKey }) })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const settings = setup.data!.settings
    save.mutate(way === 'quick' ? { ...settings, tunnel: { provider: 'quick' } }
      : way === 'ngrok' ? { ...settings, tunnel: { provider: 'ngrok', token: token.trim(), domain: domain.trim() } }
        : { ...settings, shareUrl: address.trim().replace(/\/+$/, '') })
  }

  return <section className="tunnel-prompt">
    <p><Globe size={14} /><b>{title}</b></p>
    {!admin ? <p className="faint">{purpose}，请管理员开启公开链接。</p> : status.data?.note ? <>
      <p className="faint">{status.data.note}</p>
      {status.data.state === 'stopped' && <button type="button" className="tool-button" disabled={reconnect.isPending} onClick={() => reconnect.mutate()}>
        <md-ripple aria-hidden="true" /><Globe size={14} />{reconnect.isPending ? '正在连接…' : '重新连接'}
      </button>}
    </> : <form onSubmit={submit}>
      <p className="faint">{purpose}，换成公开链接：</p>
      <Choice label="公开方式" value={way} onChange={next => { setWay(next); save.reset() }} options={[
        { value: 'quick', label: '临时链接', tip: 'Cloudflare 匿名临时地址，不用注册' },
        { value: 'ngrok', label: 'ngrok', tip: '用自己的 ngrok 账号' },
        { value: 'own', label: '自有穿透', tip: 'SakuraFRP、frp 等自己做的内网穿透' },
      ]} />
      {way === 'quick' && <p className="faint">用 Cloudflare 的匿名地址（trycloudflare.com），不用注册，重启后地址会变。这台机器要装有 cloudflared。</p>}
      {way === 'ngrok' && <>
        <p className="faint">这台机器要装有 ngrok。Authtoken 在 ngrok 控制台的 Your Authtoken 页面。</p>
        <input type="password" required value={token} aria-label="ngrok Authtoken" placeholder="Authtoken" onChange={event => setToken(event.target.value)} />
        <input value={domain} aria-label="固定域名" placeholder="固定域名（可选），不填则用随机地址" onChange={event => setDomain(event.target.value)} />
      </>}
      {way === 'own' && <>
        <p className="faint">在穿透工具里把本机的 <code>{location.host}</code> 映射出去，再把对外地址填在这里，分享和发布链接都会用它。</p>
        <input type="url" required value={address} aria-label="对外地址" placeholder="https://example.natfrp.cloud" onChange={event => setAddress(event.target.value)} />
      </>}
      {save.isError && <p className="error">{save.error.message}</p>}
      <button type="submit" className="tool-button" disabled={!setup.data || save.isPending}>
        <md-ripple aria-hidden="true" /><Globe size={14} />{save.isPending ? '正在开启…' : way === 'own' ? '使用这个地址' : '开启公开链接'}
      </button>
    </form>}
  </section>
}

// useStudioAddress is where other machines reach this studio: its public link, the share address, or this page.
export function useStudioAddress() {
  const tunnel = useQuery(tunnelQuery)
  const setup = useQuery({ queryKey: setupKey, queryFn: getSetup })
  return tunnel.data?.publicUrl ?? (setup.data?.settings.shareUrl || location.origin)
}

// loopback reports whether an address only opens on this machine.
export const loopback = (address: string) => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(address).hostname)
