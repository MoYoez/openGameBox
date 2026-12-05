import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import '@material/web/button/filled-button.js'
import { ArrowLeft } from 'lucide-react'
import { getMe, getSetup, harnessesKey, listHarnesses, meKey, saveSetup, setupKey } from './api'
import type { SetupHarness } from './api'
import { InstancePanel, MembersPanel } from './Profile'
import { OrgsPanel } from './Orgs'
import { HarnessStep } from './SetupAgents'

const harnessPoll = 5000

function AgentsPanel() {
  const client = useQueryClient()
  const setup = useQuery({ queryKey: setupKey, queryFn: getSetup })
  const live = useQuery({ queryKey: harnessesKey, queryFn: listHarnesses, refetchInterval: harnessPoll })
  const [draft, setDraft] = useState<SetupHarness[]>()
  const harnesses = draft ?? setup.data?.settings.harnesses ?? []
  const save = useMutation({
    mutationFn: () => saveSetup({ ...setup.data!.settings, harnesses }),
    onSuccess: next => { client.setQueryData(setupKey, next); setDraft(undefined); client.invalidateQueries({ queryKey: harnessesKey }) },
  })
  if (!setup.data) return null
  return <section className="admin-card">
    <HarnessStep harnesses={harnesses} live={live.data ?? []} onChange={setDraft} />
    {save.isError && <p className="error">{save.error.message}</p>}
    <div className="login-actions">
      <md-filled-button type="button" disabled={save.isPending} onClick={() => save.mutate()}>{draft ? '保存并探测 Agent' : '重新探测 Agent'}</md-filled-button>
    </div>
  </section>
}

export function AdminPage() {
  const me = useQuery({ queryKey: meKey, queryFn: getMe })
  if (!me.data?.admin) return <p className="page-note">只有管理员可以打开管理后台。</p>
  return <section className="admin-view" aria-labelledby="admin-heading">
    <Link to="/" className="file-link admin-back"><ArrowLeft size={14} />返回创作室</Link>
    <h1 id="admin-heading">管理后台</h1>
    <AgentsPanel />
    <MembersPanel />
    <OrgsPanel />
    <InstancePanel />
  </section>
}
