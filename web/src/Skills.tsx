import { useState } from 'react'
import type { RefObject } from 'react'
import '@material/web/ripple/ripple.js'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { deleteSkill, listSkills, saveSkill, skillsKey } from './api'
import type { CustomSkill, SkillScope } from './api'
import { Choice } from './controls'
import { useSay } from './simple'

export const scopeLabel: Record<SkillScope, string> = { project: '本项目', account: '我的账号' }

type Draft = Omit<CustomSkill, 'id'> & { id?: number }
const empty: Draft = { scope: 'project', name: '', description: '', prompt: '' }

// SkillDialog manages the author's own slash commands. A skill overrides a built-in command or an Agent skill of the same name.
export function SkillDialog({ dialog, projectId }: { dialog: RefObject<HTMLDialogElement | null>; projectId: string }) {
  const client = useQueryClient()
  const skills = useQuery({ queryKey: skillsKey(projectId), queryFn: () => listSkills(projectId) })
  const say = useSay()
  const [draft, setDraft] = useState<Draft>()
  const save = useMutation({
    mutationFn: (skill: Draft) => saveSkill(projectId, skill),
    onSuccess: () => { client.invalidateQueries({ queryKey: skillsKey(projectId) }); setDraft(undefined) },
  })
  const remove = useMutation({
    mutationFn: (skillId: number) => deleteSkill(projectId, skillId),
    onSuccess: () => client.invalidateQueries({ queryKey: skillsKey(projectId) }),
  })
  const close = () => { setDraft(undefined); save.reset(); dialog.current!.close() }

  return <dialog ref={dialog} className="profile-dialog skill-dialog" aria-labelledby="skill-title" onClose={() => setDraft(undefined)}
    onClick={event => { if (event.target === event.currentTarget) close() }}>
    <div className="menu-head">
      <h2 id="skill-title">{say('Skill', '常用指令')}</h2>
      <span className="faint">{say('输入 / 调用，同名时覆盖内置指令和 Agent 的 Skill', '在输入框里输入 / 就能选用')}</span>
      <button type="button" className="icon-button" aria-label="关闭" onClick={close}><md-ripple aria-hidden="true" /><span className="cross" /></button>
    </div>
    <div className="skill-body">
      {draft ? <form className="skill-form" onSubmit={event => { event.preventDefault(); save.mutate(draft) }}>
        <div className="setting-row"><span className="setting-label">范围</span>
          <Choice label="范围" value={draft.scope} onChange={scope => setDraft({ ...draft, scope })}
            options={(['project', 'account'] as SkillScope[]).map(scope => ({ value: scope, label: scopeLabel[scope], tip: scope === 'project' ? '这个项目里的所有作者都能用' : '只有你能用，所有项目里都有' }))} />
        </div>
        <label className="field"><span>名称</span>
          <span className="skill-name"><b className="mono">/</b><input required className="mono" value={draft.name} pattern="[a-z0-9][a-z0-9\-]{0,31}" placeholder="review"
            onChange={event => setDraft({ ...draft, name: event.target.value })} /></span>
        </label>
        <label className="field"><span>说明</span>
          <input value={draft.description} placeholder="在指令菜单里显示" onChange={event => setDraft({ ...draft, description: event.target.value })} />
        </label>
        <label className="field"><span>{say('提示词', '内容')}</span>
          <textarea required className="words-input" rows={6} value={draft.prompt} placeholder="调用时放进输入框，可以发送前再改"
            onChange={event => setDraft({ ...draft, prompt: event.target.value })} />
        </label>
        {save.isError && <p className="error">{save.error.message}</p>}
        <div className="skill-actions">
          <button type="button" className="tool-button" onClick={() => { setDraft(undefined); save.reset() }}><md-ripple aria-hidden="true" />取消</button>
          <button type="submit" className="tool-button primary" disabled={save.isPending}><md-ripple aria-hidden="true" />保存</button>
        </div>
      </form> : <>
        {skills.data?.length === 0 && <p className="faint skill-empty">{say('还没有 Skill。把常用的要求存成 Skill，之后输入 / 就能调用。', '还没有常用指令。把常用的要求存下来，之后输入 / 就能选用。')}</p>}
        <ul className="skill-list">{skills.data?.map(skill => <li key={skill.id}>
          <b className="mono">/{skill.name}</b>
          <span className="chip">{scopeLabel[skill.scope]}</span>
          <span className="skill-description">{skill.description || skill.prompt}</span>
          <button type="button" className="icon-action small" aria-label="修改" data-tip="修改" onClick={() => setDraft(skill)}><md-ripple aria-hidden="true" /><Pencil size={14} /></button>
          <button type="button" className="icon-action small" aria-label="删除" data-tip="删除" disabled={remove.isPending} onClick={() => remove.mutate(skill.id)}>
            <md-ripple aria-hidden="true" /><Trash2 size={14} />
          </button>
        </li>)}</ul>
        {remove.isError && <p className="error">{remove.error.message}</p>}
        <button type="button" className="tool-button skill-add" onClick={() => setDraft(empty)}><md-ripple aria-hidden="true" /><Plus size={15} />{say('新建 Skill', '新建常用指令')}</button>
      </>}
    </div>
  </dialog>
}
