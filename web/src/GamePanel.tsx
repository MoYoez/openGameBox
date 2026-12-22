import { useEffect, useId, useRef, useState } from 'react'
import type { CSSProperties, RefObject } from 'react'
import '@material/web/ripple/ripple.js'
import { useQuery } from '@tanstack/react-query'
import { RotateCcw, SlidersHorizontal, Sparkles } from 'lucide-react'
import { gameConfigKey, getGameConfig } from './api'
import { Switch } from './controls'
import { useSay, useSimple } from './simple'

// The prompts follow the convention the Harness gives the Agent: properties and cheats in opengamebox.yaml, read through the bridge.
const addPrompt = '给这个游戏加上游戏属性和金手指，方便我在试玩时调手感和测试：\n'
  + '1. 找出影响手感和难度的关键数值，比如移动速度、跳跃高度、重力、敌人速度、生命数、时间限制。在 opengamebox.yaml 的 properties 里声明，每项写 key、中文 name、合理的 min、max、step，default 用现在的值。\n'
  + '2. 代码里用 const config = openGameBox.properties({ ... }) 读取，原来的常量改成每帧从 config 取值，这样我拖动时能立刻看到变化。\n'
  + '3. 在 cheats 里加几个方便测试的金手指，比如无敌（toggle）、直接过关（action）、补满生命或资源（action），代码里用 openGameBox.cheat(id, handler) 注册，toggle 的 handler 收到 true 或 false。\n'
  + '4. 不要改变现有玩法和默认手感。改完运行一次构建命令，确认能通过。'

const morePrompt = '看看这个游戏还有哪些值得调的数值和方便测试的金手指，补充到 opengamebox.yaml 的 properties 和 cheats 里，'
  + '代码里用 openGameBox.properties 和 openGameBox.cheat 接上。已有的项保持不变，不改变默认手感，改完运行一次构建命令。'

interface GamePanelProps {
  projectId: string
  versionId: string
  frame: RefObject<HTMLIFrameElement | null>
  disabled: boolean
  onHandOff: (text: string) => void
}

// GamePanel changes the game's declared properties and cheats live through the play bridge.
// Mount it per version: the values belong to the build being played.
export function GamePanel({ projectId, versionId, frame, disabled, onHandOff }: GamePanelProps) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const config = useQuery({ queryKey: gameConfigKey(projectId, versionId), queryFn: () => getGameConfig(projectId, versionId) })
  const simple = useSimple()
  const say = useSay()
  const [values, setValues] = useState<Record<string, number>>({})
  const [toggles, setToggles] = useState<Record<string, boolean>>({})
  const sent = useRef({ values, toggles })
  sent.current = { values, toggles }

  const post = (message: object) => frame.current?.contentWindow?.postMessage({ source: 'opengamebox-studio', ...message }, '*')

  // A reloaded game asks again; it gets every value the author has set.
  useEffect(() => {
    const ready = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.data?.source !== 'opengamebox-game' || event.data.type !== 'ready') return
      for (const [key, value] of Object.entries(sent.current.values)) post({ type: 'property', key, value })
      for (const [cheat, value] of Object.entries(sent.current.toggles)) post({ type: 'cheat', id: cheat, kind: 'toggle', value })
    }
    addEventListener('message', ready)
    return () => removeEventListener('message', ready)
  }, [])

  useEffect(() => {
    const element = panel.current
    if (!element) return
    const toggle = (event: Event) => {
      if ((event as ToggleEvent).newState !== 'open') return
      const box = trigger.current!.getBoundingClientRect()
      element.style.top = `${Math.min(box.bottom + 6, innerHeight - element.offsetHeight - 8)}px`
      element.style.left = `${Math.max(8, box.right - element.offsetWidth)}px`
    }
    element.addEventListener('toggle', toggle)
    return () => element.removeEventListener('toggle', toggle)
  }, [config.data])

  if (!config.data) return null
  const { properties, cheats } = config.data
  const empty = properties.length + cheats.length === 0
  function ask() {
    onHandOff(empty ? addPrompt : morePrompt)
    panel.current!.hidePopover()
  }
  const changed = properties.filter(item => item.key in values && values[item.key] !== item.default)

  function setValue(key: string, value: number) {
    setValues(all => ({ ...all, [key]: value }))
    post({ type: 'property', key, value })
  }
  function handOff() {
    onHandOff('把这些游戏属性的默认值改成试玩时调好的数值，同步修改 opengamebox.yaml 里的 default 和代码里的默认值：\n'
      + changed.map(item => `- ${item.name}（${item.key}）：${item.default} → ${values[item.key]}`).join('\n'))
    panel.current!.hidePopover()
  }

  return <>
    <button ref={trigger} type="button" className="icon-action" popoverTarget={id} disabled={disabled} aria-label="游戏属性"
      data-tip={empty ? '让 AI 添加游戏属性和金手指' : changed.length ? `游戏属性：改了 ${changed.length} 项` : '游戏属性与金手指'} data-changed={changed.length > 0 || undefined}>
      <md-ripple aria-hidden="true" /><SlidersHorizontal size={18} />
    </button>
    <div ref={panel} id={id} className="game-panel popover-surface" popover="auto" aria-label="游戏属性"
      data-preview={`properties:${versionId}`} data-area={`properties:${versionId}`}>
      {empty && <section className="game-panel-empty">
        <p className="game-panel-title"><Sparkles size={13} />游戏属性与金手指</p>
        <p className="faint">这个游戏还没有声明可调的数值。让 AI 找出移动速度、跳跃高度这类关键数值做成滑条，再加几个无敌、直接过关之类的金手指，试玩时就能边玩边调。</p>
        <button type="button" className="tool-button primary" onClick={ask}><md-ripple aria-hidden="true" /><Sparkles size={14} />让 AI 添加</button>
      </section>}
      {properties.length > 0 && <section>
        <p className="game-panel-title">游戏属性<span className="faint">拖动即时生效，刷新后保留</span></p>
        {properties.map(item => {
          const value = values[item.key] ?? item.default
          return <div key={item.key} className="property-row" data-anchor={`property:${versionId}:${item.key}`}>
            <p className="property-head">
              <span>{item.name}{!simple && <small className="mono">{item.key}</small>}</span>
              <b className="mono" data-changed={value !== item.default || undefined}>{value}</b>
              {value !== item.default && <button type="button" className="icon-action small" aria-label="还原" data-tip={`还原为 ${item.default}`}
                onClick={() => setValue(item.key, item.default)}><md-ripple aria-hidden="true" /><RotateCcw size={12} /></button>}
            </p>
            <input type="range" min={item.min} max={item.max} step={item.step} value={value} aria-label={item.name}
              style={{ '--fill': `${100 * (value - item.min) / (item.max - item.min)}%` } as CSSProperties}
              onChange={event => setValue(item.key, Number(event.target.value))} />
          </div>
        })}
      </section>}
      {cheats.length > 0 && <section>
        <p className="game-panel-title"><Sparkles size={13} />金手指</p>
        {cheats.map(item => <div key={item.id} className="cheat-row" data-anchor={`cheat:${versionId}:${item.id}`}>
          <span>{item.name}</span>
          {item.kind === 'toggle'
            ? <Switch label={item.name} checked={!!toggles[item.id]} onChange={on => { setToggles(all => ({ ...all, [item.id]: on })); post({ type: 'cheat', id: item.id, kind: 'toggle', value: on }) }} />
            : <button type="button" className="tool-button" onClick={() => post({ type: 'cheat', id: item.id, kind: 'action' })}><md-ripple aria-hidden="true" />执行</button>}
        </div>)}
      </section>}
      {!empty && <footer className="game-panel-actions">
        <button type="button" className="tool-button ask-more" onClick={ask}><md-ripple aria-hidden="true" /><Sparkles size={14} />让 AI 再加一些</button>
        {properties.length > 0 && <>
        <button type="button" className="tool-button" disabled={changed.length === 0}
          onClick={() => { for (const item of changed) setValue(item.key, item.default) }}><md-ripple aria-hidden="true" />全部还原</button>
        <button type="button" className="tool-button primary" disabled={changed.length === 0} onClick={handOff}>
          <md-ripple aria-hidden="true" />{say('交给 Agent 写回工程', '让 AI 存为默认值')}
        </button>
        </>}
      </footer>}
    </div>
  </>
}
