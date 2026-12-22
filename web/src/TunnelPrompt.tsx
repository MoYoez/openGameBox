import { useState } from 'react'
import type { FormEvent } from 'react'
import '@material/web/ripple/ripple.js'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Globe } from 'lucide-react'
import { coreOrigin, linkFields, localLinkHint, loopback, privateLinkHint, privateNetwork } from './address'
import { getSetup, meKey, reconnectTunnel, saveSetup, setupKey, tunnelQuery } from './api'
import type { Author, SetupSettings } from './api'
import { Choice } from './controls'
import { TunnelError, TunnelHelp } from './TunnelHelp'
import { say, useSimple } from './simple'

type Way = 'quick' | 'ngrok' | 'own'

export function ForwardedAddress({ address, onChange, localCore }: {
  address: string; onChange: (value: string) => void; localCore?: string
}) {
  const error = loopback(address) ? '这是本地地址，请填写其他设备能访问的对外地址。'
    : address && !coreOrigin(address) ? '请输入完整的 HTTP 或 HTTPS 地址，可以带端口，不带路径、参数或片段。' : ''
  return <>
    <p className="faint">用 frp、SakuraFRP 或反向代理转发到 Studio 的本地地址 <code>{localCore}</code>，并启用 WebSocket 转发。Studio 只使用对外地址，不启动隧道程序。</p>
    <label className="field"><span>对外地址</span>
      <input type="url" required aria-invalid={!!error} value={address} placeholder="https://studio.example.com"
        ref={input => { input?.setCustomValidity(error) }} onChange={event => onChange(event.target.value)} />
    </label>
    {error && <p className="runner-note" role="status">{error}</p>}
    {!error && privateNetwork(address) && <p className="runner-note" role="status">{privateLinkHint}</p>}
  </>
}

// TunnelPrompt shows when links point at this machine's loopback address, which nobody else can
// open, and offers to switch to a public link: a temporary Cloudflare address, ngrok, or an address
// the author forwards with a tool of their own, such as SakuraFRP or frp. A tunnel starts at once.
// A stopped tunnel can be restarted or replaced by a working address.
export function TunnelPrompt({ title = localLinkHint, purpose = '要发给别人' }: { title?: string; purpose?: string }) {
  const simple = useSimple()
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
        : { ...settings, ...linkFields({ provider: 'external', address }) })
  }

  return <section className="tunnel-prompt">
    <p><Globe size={14} /><b>{title}</b></p>
    {!admin ? <p className="faint">{purpose}，请管理员开启公开链接。</p> : status.data?.state === 'starting'
      ? <p className="faint">{status.data.note}</p> : <form onSubmit={submit}>
      {status.data?.state === 'stopped' && <>
        <TunnelError message={reconnect.error?.message ?? status.data.note!} provider={setup.data?.settings.tunnel?.provider} />
        <button type="button" className="tool-button" disabled={reconnect.isPending} onClick={() => reconnect.mutate()}>
          <md-ripple aria-hidden="true" /><Globe size={14} />{reconnect.isPending ? '正在连接…' : '重新连接'}
        </button>
      </>}
      <p className="faint">{purpose}，换成公开链接：</p>
      {!simple && <Choice label="公开方式" value={way} onChange={next => { setWay(next); save.reset() }} options={[
        { value: 'quick', label: '临时链接', tip: 'Cloudflare 匿名临时地址，不用注册' },
        { value: 'ngrok', label: 'ngrok', tip: '用自己的 ngrok 账号' },
        { value: 'own', label: '自有穿透', tip: 'SakuraFRP、frp 等自己做的内网穿透' },
      ]} />}
      {way === 'quick' && <div className="tunnel-message faint">{say('Cloudflare 临时地址重启后会变。主核心需要 cloudflared。', '链接在创作室重启后会变。需要先安装一个免费的小工具 cloudflared。')}<TunnelHelp provider="quick" /></div>}
      {way === 'ngrok' && <>
        <div className="tunnel-message faint">主核心需要 ngrok。请在 ngrok 控制台复制 Authtoken。<TunnelHelp provider="ngrok" /></div>
        <input type="password" required value={token} aria-label="ngrok Authtoken" placeholder="Authtoken" onChange={event => setToken(event.target.value)} />
        <input value={domain} aria-label="固定域名" placeholder="固定域名（可选），不填则用随机地址" onChange={event => setDomain(event.target.value)} />
        {loopback(domain) && <p role="status">这是本地地址，请填写 ngrok 的对外域名。</p>}
        {privateNetwork(domain) && <p role="status">{privateLinkHint}</p>}
      </>}
      {way === 'own' && <ForwardedAddress address={address} onChange={setAddress} localCore={setup.data?.localCore} />}
      {save.isError && <TunnelError message={save.error.message} provider={way === 'own' ? 'external' : way} />}
      <button type="submit" className="tool-button" disabled={!setup.data || save.isPending || reconnect.isPending}>
        <md-ripple aria-hidden="true" /><Globe size={14} />{save.isPending ? '正在开启…' : way === 'own' ? '使用这个地址' : '开启公开链接'}
      </button>
    </form>}
  </section>
}
