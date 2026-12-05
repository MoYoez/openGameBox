import { useState } from 'react'
import type { FormEvent, RefObject } from 'react'
import '@material/web/ripple/ripple.js'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { updateProject } from './projects'
import type { Project } from './projects'

// GameSettings holds the settings of one game, such as the folder its Agents work in.
export function GameSettings({ dialog, game, readOnly }: { dialog: RefObject<HTMLDialogElement | null>; game: Project; readOnly: boolean }) {
  const client = useQueryClient()
  const [workDir, setWorkDir] = useState(game.workDir)
  const save = useMutation({
    mutationFn: (value: string) => updateProject(String(game.id), { workDir: value }),
    onSuccess: next => { client.setQueryData(['projects', String(game.id)], next); setWorkDir(next.workDir) },
  })
  const close = () => dialog.current!.close()
  const submit = (event: FormEvent) => { event.preventDefault(); save.mutate(workDir.trim()) }

  return <dialog ref={dialog} className="profile-dialog share-dialog" aria-labelledby="game-settings-title" onClick={event => { if (event.target === event.currentTarget) close() }}>
    <div className="menu-head">
      <h2 id="game-settings-title">游戏设置</h2>
      <button type="button" className="icon-button" aria-label="关闭" onClick={close}><md-ripple aria-hidden="true" /><span className="cross" /></button>
    </div>
    <div className="share-body">
      <section>
        <h3>工作目录</h3>
        <p className="faint share-note">Agent 在 Harness 那台机器的这个目录里检出项目、改代码和构建，填完整路径。留空时用 Harness 自己的工作目录，桌面端在启动器里设置。在远程服务器上运行的 Agent 用它自己的工作目录。</p>
        <form className="work-dir" onSubmit={submit}>
          <input className="mono" value={workDir} readOnly={readOnly} aria-label="工作目录" placeholder="留空使用 Harness 的工作目录"
            onChange={event => setWorkDir(event.target.value)} />
          {!readOnly && <button type="submit" className="tool-button" disabled={save.isPending || workDir.trim() === game.workDir}>
            <md-ripple aria-hidden="true" /><Check size={14} />{save.isPending ? '正在保存…' : '保存'}
          </button>}
        </form>
        {save.isError && <p className="error">{save.error.message}</p>}
      </section>
    </div>
  </dialog>
}
