import { useState } from 'react'
import type { RefObject } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import '@material/web/button/filled-button.js'
import '@material/web/ripple/ripple.js'
import { Crosshair, MessageSquarePlus } from 'lucide-react'
import { assetsKey, compare, saveAssetFromVersion } from './api'
import type { AssetScope } from './api'
import { Choice } from './controls'
import { DiffView } from './DiffView'
import type { LiveView } from './live'

interface ChangesDialogProps {
  dialog: RefObject<HTMLDialogElement | null>
  projectId: string
  base: string
  head: string
  title: string
  open: boolean
  selected?: string
  onSelect: (path: string) => void
  expanded: LiveView['expanded']
  onExpand: (key: string) => void
  onAttach: (paths: string[]) => void
  onTarget: (path: string) => void
}

export function ChangesDialog({ dialog, projectId, base, head, title, open, selected, onSelect, expanded, onExpand, onAttach, onTarget }: ChangesDialogProps) {
  const diff = useQuery({ queryKey: ['projects', projectId, 'compare', base, head], queryFn: () => compare(projectId, base, head), enabled: open })
  const files = diff.data?.files ?? []
  const file = selected === undefined ? files[0] : files.find(item => item.path === selected)
  const close = () => dialog.current!.close()

  return <dialog ref={dialog} data-atom="changes" className="profile-dialog changes-dialog" aria-labelledby="changes-title"
    onClick={event => { if (event.target === event.currentTarget) close() }}>
    <div className="changes-sheet">
      <div className="menu-head">
        <h2 id="changes-title">查看改动</h2>
        <span className="faint mono">{title}</span>
        <button type="button" className="icon-button" aria-label="关闭" onClick={close}><md-ripple aria-hidden="true" /><span className="cross" /></button>
      </div>
      {diff.isPending ? <p className="page-note faint">正在读取改动…</p> : diff.isError ? <p className="page-note error">{diff.error.message}</p> : <div className="changes-body">
        <ul className="changes-files" data-area={`changes:${head}`}>{files.map(item => <li key={item.path}>
          <button type="button" className="tree-row" data-anchor={`change:${head}:${item.path}`} aria-current={item.path === file?.path || undefined} onClick={() => onSelect(item.path)}>
            <md-ripple aria-hidden="true" /><span className="mono">{item.path}</span>
            <span className="diff"><ins>+{item.added}</ins> <del>−{item.removed}</del></span>
          </button>
        </li>)}</ul>
        {file && <div className="changes-diff">
          <div className="file-head">
            <span className="mono">{file.path}</span>
            <button type="button" className="icon-action small" aria-label="加入对话" data-tip="把这个文件加入对话" onClick={() => { onAttach([file.path]); close() }}>
              <md-ripple aria-hidden="true" /><MessageSquarePlus size={15} />
            </button>
            <button type="button" className="icon-action small" aria-label="只改这个文件" data-tip="只改这个文件" onClick={() => { onTarget(file.path); close() }}>
              <md-ripple aria-hidden="true" /><Crosshair size={15} />
            </button>
          </div>
          {media.test(file.path) && !(file.added === 0 && file.removed > 0) && <SaveAsset key={file.path} projectId={projectId} versionId={head} path={file.path} />}
          <DiffView key={file.path} projectId={projectId} versionId={head} path={file.path} patch={file.patch} removed={file.added === 0 && file.removed > 0}
            expanded={expanded} onExpand={onExpand} />
        </div>}
      </div>}
      <div className="login-actions">
        <md-filled-button type="button" disabled={!files.length} onClick={() => { onAttach(files.map(item => item.path)); close() }}>全部加入对话</md-filled-button>
      </div>
    </div>
  </dialog>
}

// Images and sounds an Agent added can be kept in the library once the author confirms.
const media = /\.(png|jpe?g|webp|gif|svg|mp3|ogg|wav|m4a)$/i

function SaveAsset({ projectId, versionId, path }: { projectId: string; versionId: string; path: string }) {
  const client = useQueryClient()
  const [scope, setScope] = useState<AssetScope>('project')
  const save = useMutation({ mutationFn: () => saveAssetFromVersion(projectId, versionId, path, scope), onSuccess: () => client.invalidateQueries({ queryKey: assetsKey(projectId) }) })
  return <div className="save-asset">
    <span className="faint">存到资源库</span>
    <Choice label="存到资源库" value={scope} onChange={setScope} options={[{ value: 'personal', label: '个人' }, { value: 'project', label: '项目' }, { value: 'org', label: '组织' }]} />
    <button type="button" className="file-link" disabled={save.isPending || save.isSuccess} onClick={() => save.mutate()}>{save.isSuccess ? '已存入' : save.isPending ? '正在保存…' : '保存'}</button>
    {save.isError && <span className="error">{save.error.message}</span>}
  </div>
}
