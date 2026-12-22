import { useState } from 'react'
import type { RefObject } from 'react'
import '@material/web/ripple/ripple.js'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Download, FolderOutput, Rocket, RefreshCw, Trash2 } from 'lucide-react'
import { buildUrl, createPublication, exportUrl, listPublications, publicationsKey, removePublication, updatePublication } from './api'
import type { Publication } from './api'
import { Switch } from './controls'
import { loopback, privateLinkHint, privateNetwork } from './address'
import { TunnelPrompt } from './TunnelPrompt'
import { useSay, useSimple } from './simple'

const short = (id: string) => id.slice(0, 7)

// PublishDialog lists the project's public play links. Admins publish the current version,
// choose whether players get the cheat panel, move a link to the current version, or withdraw it.
export function PublishDialog({ dialog, projectId, name, versionId, playable, admin, base }: {
  dialog: RefObject<HTMLDialogElement | null>; projectId: string; name: string; versionId: string; playable: boolean; admin: boolean; base: string
}) {
  const client = useQueryClient()
  const list = useQuery({ queryKey: publicationsKey(projectId), queryFn: () => listPublications(projectId) })
  const put = (next: Publication) => client.setQueryData<Publication[]>(publicationsKey(projectId), all => all && (all.some(item => item.token === next.token) ? all.map(item => item.token === next.token ? next : item) : [...all, next]))
  const [cheats, setCheats] = useState(false)
  const [copied, setCopied] = useState<string>()
  const create = useMutation({ mutationFn: () => createPublication(projectId, { versionId, cheats }), onSuccess: put })
  const update = useMutation({ mutationFn: (input: { token: string; versionId: string; cheats: boolean }) => updatePublication(projectId, input.token, input), onSuccess: put })
  const remove = useMutation({
    mutationFn: (token: string) => removePublication(projectId, token),
    onSuccess: (_, token) => client.setQueryData<Publication[]>(publicationsKey(projectId), all => all?.filter(item => item.token !== token)),
  })
  const error = list.error ?? create.error ?? update.error ?? remove.error
  const local = loopback(base)
  const internal = privateNetwork(base)
  const link = (token: string) => `${base}/p/${token}/`
  const copy = (token: string) => navigator.clipboard.writeText(link(token)).then(() => { setCopied(token); setTimeout(() => setCopied(undefined), 1500) })
  const simple = useSimple()
  const say = useSay()
  const close = () => dialog.current!.close()

  return <dialog ref={dialog} data-atom="publish" className="profile-dialog share-dialog" aria-labelledby="publish-title" onClick={event => { if (event.target === event.currentTarget) close() }}>
    <div className="menu-head">
      <h2 id="publish-title">发布给别人玩</h2>
      <button type="button" className="icon-button" aria-label="关闭" onClick={close}><md-ripple aria-hidden="true" /><span className="cross" /></button>
    </div>
    <div className="share-body">
      <p className="faint share-note">玩家打开发布链接就能玩，不需要账号，也看不到项目。撤回后链接立即失效。</p>
      {local && <TunnelPrompt />}
      {internal && <p className="runner-note">{privateLinkHint}</p>}
      {admin && <section>
        <h3>发布当前版本 {!simple && short(versionId)}</h3>
        <div className="share-link">
          <div className="publication-option">
            <p><b>带金手指</b><span className="faint">玩家页面右上角出现金手指面板，可以使用游戏里声明的金手指</span></p>
            <Switch checked={cheats} label="带金手指" onChange={setCheats} />
          </div>
          <button type="button" className="tool-button" disabled={!playable || create.isPending} onClick={() => create.mutate()}>
            <md-ripple aria-hidden="true" /><Rocket size={14} />{playable ? '发布' : '这一版还不能玩'}
          </button>
        </div>
        <div className="publication-downloads">
          <p className="faint">{say('也可以把这一版带走：成品解压后用任意静态服务器就能玩；工程在另一个创作室导入后接着做。', '也可以把这一版带走：成品可以放到网站上给人玩；工程可以在另一个创作室导入后接着做。')}</p>
          {playable && <a className="tool-button" href={buildUrl(projectId, versionId)} download={`${name}-${short(versionId)}-成品.zip`}><md-ripple aria-hidden="true" /><Download size={14} />下载成品</a>}
          <a className="tool-button" href={exportUrl(projectId, versionId)} download={`${name}-${short(versionId)}-工程.zip`}><md-ripple aria-hidden="true" /><FolderOutput size={14} />导出工程</a>
        </div>
      </section>}
      <section>
        <h3>已发布</h3>
        {list.isPending ? <p className="faint">正在读取…</p> : list.data?.length === 0 ? <p className="faint">还没有发布。</p> : <ul className="publication-list">
          {list.data?.map(item => <li key={item.token} className="share-link publication">
            <div className="share-link-row">
            <span className="mono">{`${base}/p/${item.token.slice(0, 8)}…`}</span>
            {(local || internal) && <span className="chip-scope">{local ? '本地地址' : '内网地址'}</span>}
            <button type="button" className="icon-action small" aria-label="复制" data-tip={copied === item.token ? '已复制' : '复制链接'} onClick={() => copy(item.token)}>
              <md-ripple aria-hidden="true" /><Copy size={14} />
            </button>
            {admin && item.versionId !== versionId && <button type="button" className="icon-action small" aria-label="更新到当前版本" disabled={!playable}
              data-tip={say(`链接不变，改为玩当前版本 ${short(versionId)}`, '链接不变，改为玩当前版本')} onClick={() => update.mutate({ token: item.token, versionId, cheats: item.cheats })}>
              <md-ripple aria-hidden="true" /><RefreshCw size={14} />
            </button>}
            {admin && <button type="button" className="icon-action small" aria-label="撤回" data-tip="撤回这个发布，链接立即失效" onClick={() => remove.mutate(item.token)}>
              <md-ripple aria-hidden="true" /><Trash2 size={14} />
            </button>}
            </div>
            <div className="publication-option">
              <span className="faint">{simple ? item.versionId === versionId ? '当前版本' : '其他版本' : <>版本 <span className="mono">{short(item.versionId)}</span></>}</span>
              {admin ? <label className="publication-cheats">金手指<Switch checked={item.cheats} label="金手指" onChange={on => update.mutate({ token: item.token, versionId: item.versionId, cheats: on })} /></label>
                : <span className="faint">{item.cheats ? '带金手指' : '不带金手指'}</span>}
            </div>
          </li>)}
        </ul>}
      </section>
      {error && <p className="error">{error.message}</p>}
    </div>
  </dialog>
}
