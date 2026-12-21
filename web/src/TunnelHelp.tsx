import { useId, useState } from 'react'
import { CircleQuestionMark, ExternalLink, X } from 'lucide-react'
import type { PublicLink } from './address'
import { Choice, CopyLine } from './controls'

type Provider = NonNullable<PublicLink>['provider']
const instructions = {
  cloudflared: {
    official: 'https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/',
    windows: 'winget install --id Cloudflare.cloudflared',
    linux: 'sudo apt install cloudflared',
  },
  ngrok: {
    official: 'https://ngrok.com/download',
    windows: 'winget install ngrok -s msstore',
    linux: 'sudo snap install ngrok',
  },
}

export function TunnelHelp({ provider }: { provider: Provider }) {
  const id = useId()
  const [method, setMethod] = useState<'npm' | 'system' | 'official'>('npm')
  if (provider === 'external') return null
  const tool = provider === 'quick' ? 'cloudflared' : provider
  const guide = instructions[tool]
  const label = `如何安装 ${tool}`
  return <>
    <button type="button" className="icon-action help-trigger" data-tip={label} aria-label={label} aria-haspopup="dialog" popoverTarget={id}>
      <md-ripple aria-hidden="true" /><CircleQuestionMark size={17} />
    </button>
    <div id={id} popover="auto" role="dialog" aria-label={label} className="tunnel-help popover-surface">
      <div className="menu-head">
        <h2>安装 {tool}</h2>
        <button type="button" className="icon-button" aria-label="关闭" data-tip="关闭" popoverTarget={id} popoverTargetAction="hide">
          <md-ripple aria-hidden="true" /><X size={18} />
        </button>
      </div>
      <div className="install-body">
        <p>在运行 Studio 主核心的机器上任选一种方法。使用 Docker 时，需要装在容器内。</p>
        <Choice label="安装方式" value={method} onChange={setMethod} options={[
          { value: 'npm', label: 'Node / npm' }, { value: 'system', label: '包管理器' }, { value: 'official', label: '官方安装' },
        ]} />
        {method === 'npm' && <>
          <CopyLine text={`npm install -g ${tool}`} />
          {tool === 'cloudflared' && <CopyLine text="cloudflared bin install" />}
          <p>Windows 上，运行 <code>npm root -g</code> 找到全局模块目录。将其中的 <code>{tool}\bin</code> 放在 PATH 的 npm 脚本目录之前，确保 Studio 能直接找到 <code>{tool}.exe</code>，而不是 .cmd 脚本。</p>
        </>}
        {method === 'system' && <>
          <b>Windows</b><CopyLine text={guide.windows} />
          <b>macOS</b><CopyLine text={`brew install ${tool}`} />
          {tool === 'cloudflared' ? <b>Debian / Ubuntu（先添加 <a href="https://pkg.cloudflare.com/" target="_blank" rel="noreferrer">Cloudflare 软件源</a>）</b> : <b>Linux（使用 Snap）</b>}
          <CopyLine text={guide.linux} />
        </>}
        {method === 'official' && <>
          <a href={guide.official} target="_blank" rel="noreferrer">{tool} 官方安装说明 <ExternalLink size={14} /></a>
          <p>选择对应系统和架构。手动下载时，将程序命名为 <code>{tool}</code>（Windows 为 <code>{tool}.exe</code>），放入 PATH 中的目录。</p>
        </>}
        <h3>验证安装</h3>
        <CopyLine text={`${tool} --version`} />
        <p>用启动 Studio 的账号在新终端里检查版本。修改 PATH 后，重启 Studio 再试。</p>
      </div>
    </div>
  </>
}

export function TunnelError({ message, provider }: { message: string; provider?: Provider }) {
  return <div className="error tunnel-message" role="alert">
    <span>{message}</span>{provider && <TunnelHelp provider={provider} />}
  </div>
}
