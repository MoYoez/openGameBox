import type { ReactNode } from 'react'
import '@material/web/ripple/ripple.js'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, Copy, KeyRound, Plus, Trash2 } from 'lucide-react'
import { loopback } from './address'
import { Choice } from './controls'
import { getDeployKey } from './api'
import type { Hop, Remote } from './api'

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>
}

// DeployKeyLine shows the public key to put in the server user's ~/.ssh/authorized_keys, with a copy button.
function DeployKeyLine() {
  const [shown, setShown] = useState(false)
  const [copied, setCopied] = useState(false)
  const key = useQuery({ queryKey: ['deploy-key'], queryFn: getDeployKey, enabled: shown })
  if (!shown) return <button type="button" className="tool-button deploy-key-show" onClick={() => setShown(true)}><md-ripple aria-hidden="true" /><KeyRound size={14} />查看部署公钥</button>
  if (key.isPending) return <p className="faint">正在读取部署公钥…</p>
  if (key.isError) return <p className="error">{key.error.message}</p>
  return <div className="deploy-key-line">
    <p className="faint">把这行公钥加到服务器用户的 <code>~/.ssh/authorized_keys</code>，Harness 就能用部署密钥登录。私钥只保存在主核心。</p>
    <span className="share-field"><code className="mono">{key.data.publicKey}</code>
      <button type="button" className="icon-action small" aria-label="复制公钥" data-tip={copied ? '已复制' : '复制公钥'}
        onClick={() => navigator.clipboard.writeText(key.data.publicKey).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) })}>
        <md-ripple aria-hidden="true" />{copied ? <Check size={14} /> : <Copy size={14} />}
      </button>
    </span>
  </div>
}

// Login picks the deploy key, or a password typed here, for one host.
function Login({ password, onChange }: { password?: string; onChange: (password?: string) => void }) {
  return <>
    <Choice label="登录方式" value={password === undefined ? 'key' : 'password'} onChange={way => onChange(way === 'key' ? undefined : '')}
      options={[{ value: 'key', label: '部署密钥' }, { value: 'password', label: '账号密码' }]} />
    {password === undefined && <DeployKeyLine />}
    {password !== undefined && <Field label="密码"><input required type="password" value={password} autoComplete="off" onChange={event => onChange(event.target.value)} /></Field>}
  </>
}

// RemoteAccess is how the Harness reaches a server and runs on it: the login of the server, the jump
// hosts in between, each with its own login, and whether the Agent runs directly or in a container there.
export function RemoteAccess({ remote, onChange }: { remote: Remote; onChange: (remote: Remote) => void }) {
  const jumps = remote.jumps ?? []
  const setJump = (index: number, hop: Hop) => onChange({ ...remote, jumps: jumps.map((item, at) => at === index ? hop : item) })
  return <div className="remote-access">
    {loopback(remote.host) && <p className="runner-note" role="status">主机填的是本地地址，SSH 会连到{jumps.length ? '最后一台跳板机' : ' Harness 所在的机器'}。</p>}
    <Login password={remote.password} onChange={password => onChange({ ...remote, password })} />
    <div className="remote-jumps">
      <span className="faint">跳板机（按顺序穿透，可以多段）</span>
      {jumps.map((hop, index) => <div key={index} className="remote-jump">
        <div className="setup-row">
          <Field label={`第 ${index + 1} 段主机`}><input required value={hop.host} placeholder="bastion.example.com" onChange={event => setJump(index, { ...hop, host: event.target.value })} /></Field>
          <Field label="端口"><input required type="number" min={1} max={65535} value={hop.port} onChange={event => setJump(index, { ...hop, port: Number(event.target.value) })} /></Field>
          <Field label="用户"><input required value={hop.user} onChange={event => setJump(index, { ...hop, user: event.target.value })} /></Field>
          <button type="button" className="icon-action small" aria-label="删除跳板机" data-tip="删除跳板机" onClick={() => onChange({ ...remote, jumps: jumps.filter((_, at) => at !== index) })}>
            <md-ripple aria-hidden="true" /><Trash2 size={14} />
          </button>
        </div>
        {loopback(hop.host) && <p className="runner-note" role="status">这是本地地址，SSH 会连到{index ? '上一台跳板机' : ' Harness 所在的机器'}。</p>}
        <Login password={hop.password} onChange={password => setJump(index, { ...hop, password })} />
      </div>)}
      <button type="button" className="tool-button" onClick={() => onChange({ ...remote, jumps: [...jumps, { host: '', port: 22, user: '' }] })}>
        <md-ripple aria-hidden="true" /><Plus size={14} />添加跳板机
      </button>
    </div>
    <Choice label="在服务器上" value={remote.sandbox ?? 'local'} onChange={sandbox => onChange({ ...remote, sandbox: sandbox === 'local' ? undefined : sandbox, image: sandbox === 'local' ? undefined : remote.image ?? '' })}
      options={[
        { value: 'local', label: '本机运行', tip: '直接用服务器上的 git、Agent 和构建工具' },
        { value: 'docker', label: 'Docker', tip: '在服务器上的 Docker 容器里运行' },
        { value: 'isolated', label: 'gVisor', tip: '在 gVisor 容器里运行，适合多人在同一台服务器上做不同项目' },
      ]} />
    {remote.sandbox && <Field label="镜像（在服务器上准备好，里面要有 Agent 和构建工具）"><input required className="mono" value={remote.image ?? ''} placeholder="opengamebox-agent:latest" onChange={event => onChange({ ...remote, image: event.target.value })} /></Field>}
  </div>
}
