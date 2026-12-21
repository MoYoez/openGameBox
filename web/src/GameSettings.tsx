import { ScopedRunner } from './SetupAgents'
import { RemoteAccess } from './RemoteAccess'
import { DirPicker } from './DirPicker'
import { createScopedToken } from './api'
import { useState } from 'react'
import type { FormEvent, ReactNode, RefObject } from 'react'
import '@material/web/button/filled-button.js'
import '@material/web/ripple/ripple.js'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { Choice, Switch } from './controls'
import { updateProject } from './projects'
import type { Remote } from './api'
import type { Project } from './projects'

const newServer: Remote = { host: '', port: 22, user: '', workDir: '~/opengamebox' }

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>
}

// GameSettings holds the settings of one game: where its Agents run, on the Harness's machine in a
// folder of its own, or on a server over SSH.
export function GameSettings({ dialog, game, readOnly, admin }: { dialog: RefObject<HTMLDialogElement | null>; game: Project; readOnly: boolean; admin: boolean }) {
  const client = useQueryClient()
  const [where, setWhere] = useState<'machine' | 'server'>(game.server ? 'server' : 'machine')
  const [workDir, setWorkDir] = useState(game.workDir)
  const [server, setServer] = useState<Remote>(game.server ?? newServer)
  const save = useMutation({
    mutationFn: () => updateProject(String(game.id), { workDir: workDir.trim(), server: where === 'server' ? server : null }),
    onSuccess: next => client.setQueryData(['projects', String(game.id)], next),
  })
  const close = () => dialog.current!.close()
  const submit = (event: FormEvent) => { event.preventDefault(); save.mutate() }
  const edit = (change: Partial<Remote>) => setServer({ ...server, ...change })

  return <dialog ref={dialog} data-atom="settings" className="profile-dialog share-dialog" aria-labelledby="game-settings-title" onClick={event => { if (event.target === event.currentTarget) close() }}>
    <div className="menu-head">
      <h2 id="game-settings-title">游戏设置</h2>
      <button type="button" className="icon-button" aria-label="关闭" onClick={close}><md-ripple aria-hidden="true" /><span className="cross" /></button>
    </div>
    <form className="share-body game-settings" onSubmit={submit}>
      <section>
        <h3>运行位置</h3>
        <fieldset disabled={readOnly}>
          <Choice label="运行位置" value={where} onChange={setWhere} options={[
            { value: 'machine', label: 'Harness 所在机器', tip: '按每个 Agent 自己的运行环境运行' },
            { value: 'server', label: '服务器', tip: '这个游戏的 Agent 和终端都通过 SSH 在服务器上运行' },
          ]} />
          {where === 'machine' ? <>
            <p className="faint share-note">Agent 在 Harness 那台机器的工作目录里检出项目、改代码和构建。这里填完整路径可以给这个游戏单独指定目录；留空时用 Harness 自己的工作目录，桌面端在启动器里设置。</p>
            <Field label="工作目录"><span className="dir-field"><input className="mono" value={workDir} placeholder="留空使用 Harness 的工作目录" onChange={event => setWorkDir(event.target.value)} />
              <DirPicker projectId={String(game.id)} start={workDir} onPick={setWorkDir} /></span></Field>
          </> : <>
            <p className="faint share-note">Harness 用部署密钥通过 SSH 连到服务器，在服务器上运行 Agent 和终端，不管 Agent 自己设的运行环境。服务器上要装好 git 和 Agent，并把部署公钥加到该用户的 <code>~/.ssh/authorized_keys</code>；部署密钥由管理员在「设置」的 Agent 步骤里生成。</p>
            <div className="setup-row">
              <Field label="主机"><input required value={server.host} placeholder="build.example.com" onChange={event => edit({ host: event.target.value })} /></Field>
              <Field label="端口"><input required type="number" min={1} max={65535} value={server.port} onChange={event => edit({ port: Number(event.target.value) })} /></Field>
              <Field label="用户"><input required value={server.user} placeholder="deploy" onChange={event => edit({ user: event.target.value })} /></Field>
            </div>
            <Field label="工作目录"><span className="dir-field"><input required className="mono" value={server.workDir} onChange={event => edit({ workDir: event.target.value })} />
              <DirPicker projectId={String(game.id)} server={server} start={server.workDir} onPick={path => edit({ workDir: path })} /></span></Field>
            <RemoteAccess remote={server} onChange={edit} />
            <div className="setting-item">
              <div><b>经 Harness 同步代码</b><small>服务器访问不到创作室时打开，例如创作室只在这台电脑上运行。Harness 通过 SSH 把代码送到服务器，Agent 改完后再取回推给创作室。</small></div>
              <Switch checked={!!server.relay} label="经 Harness 同步代码" onChange={relay => edit({ relay })} />
            </div>
          </>}
        </fieldset>
      </section>
      {admin && <section>
        <h3>项目专用 runner</h3>
        <ScopedRunner hint="在那台机器上运行这条命令，注册的 runner 只为这个游戏工作。命令只能用一次。" issue={() => createScopedToken(`/v1/projects/${game.id}/harness-tokens`)} />
      </section>}
      {save.isError && <p className="error">{save.error.message}</p>}
      {!readOnly && <div className="game-settings-actions">
        {save.isSuccess && <span className="saved-note"><Check size={14} />已保存</span>}
        <md-filled-button type="submit" disabled={save.isPending}>{save.isPending ? '正在保存…' : '保存'}</md-filled-button>
      </div>}
    </form>
  </dialog>
}
