import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import '@material/web/button/filled-button.js'
import { ArrowLeft } from 'lucide-react'
import { getMe, getSetup, harnessesKey, listHarnesses, meKey, saveSetup, setupKey } from './api'
import type { SetupHarness, SetupSettings } from './api'
import { TunnelFields } from './Setup'
import { InstancePanel, MembersPanel } from './Profile'
import { OrgsPanel } from './Orgs'
import { HarnessStep } from './SetupAgents'

const harnessPoll = 5000

function AgentsPanel() {
  const client = useQueryClient()
  const setup = useQuery({ queryKey: setupKey, queryFn: getSetup })
  const live = useQuery({ queryKey: harnessesKey, queryFn: () => listHarnesses(), refetchInterval: harnessPoll })
  const [draft, setDraft] = useState<SetupHarness[]>()
  const harnesses = draft ?? setup.data?.settings.harnesses ?? []
  const save = useMutation({
    mutationFn: () => saveSetup({ ...setup.data!.settings, harnesses }),
    onSuccess: next => { client.setQueryData(setupKey, next); setDraft(undefined); client.invalidateQueries({ queryKey: harnessesKey }) },
  })
  if (!setup.data) return null
  return <section className="admin-card">
    <HarnessStep harnesses={harnesses} live={live.data ?? []} localRunner={setup.data.settings.localRunner} onChange={setDraft} />
    {save.isError && <p className="error">{save.error.message}</p>}
    <div className="login-actions">
      <md-filled-button type="button" disabled={save.isPending} onClick={() => save.mutate()}>{draft ? '保存并探测 Agent' : '重新探测 Agent'}</md-filled-button>
    </div>
  </section>
}

// TunnelPanel changes how the studio is reached from outside; a new tunnel starts as soon as it is saved.
function TunnelPanel() {
  const client = useQueryClient()
  const setup = useQuery({ queryKey: setupKey, queryFn: getSetup })
  const [draft, setDraft] = useState<SetupSettings['tunnel']>()
  const save = useMutation({
    mutationFn: () => saveSetup({ ...setup.data!.settings, tunnel: draft! }),
    onSuccess: next => { client.setQueryData(setupKey, next); setDraft(undefined) },
    onSettled: () => client.invalidateQueries({ queryKey: ['tunnel'] }),
  })
  if (!setup.data) return null
  const tunnel = draft === undefined ? setup.data.settings.tunnel : draft
  return <section className="admin-card" aria-labelledby="tunnel-title">
    <form className="profile-sheet" onSubmit={event => { event.preventDefault(); save.mutate() }}>
      <div className="menu-head">
        <h2 id="tunnel-title">公开链接</h2>
      </div>
      <div className="admin-fields">
        <p className="faint">别人打开试玩、分享链接和在其他机器上注册 runner 时用的公开地址。匿名临时链接不需要账号，重启后地址会变；需要固定地址时用自己的隧道。</p>
        <TunnelFields tunnel={tunnel} onChange={setDraft} />
      </div>
      {save.isError && <p className="error">{save.error.message}</p>}
      <div className="login-actions">
        <md-filled-button type="submit" disabled={draft === undefined || save.isPending}>{save.isPending ? '正在保存…' : '保存'}</md-filled-button>
      </div>
    </form>
  </section>
}

export function AdminPage() {
  const me = useQuery({ queryKey: meKey, queryFn: getMe })
  if (!me.data?.admin) return <p className="page-note">只有管理员可以打开管理后台。</p>
  return <section className="admin-view" aria-labelledby="admin-heading">
    <Link to="/" className="file-link admin-back"><ArrowLeft size={14} />返回创作室</Link>
    <h1 id="admin-heading">管理后台</h1>
    <AgentsPanel />
    <TunnelPanel />
    <MembersPanel />
    <OrgsPanel />
    <InstancePanel />
  </section>
}
