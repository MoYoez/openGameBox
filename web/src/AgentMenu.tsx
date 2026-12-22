import { useEffect, useId, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import '@material/web/ripple/ripple.js'
import { Bot, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { Switch } from './controls'
import { harnessStatus } from './api'
import type { AgentOption, Harness } from './api'
import { useSay, useSimple } from './simple'

function Option({ selected, disabled, onPick, children, detail }: { selected: boolean; disabled?: boolean; onPick: () => void; children: ReactNode; detail?: ReactNode }) {
  return <div role="option" tabIndex={-1} className="picker-option" aria-selected={selected} aria-disabled={disabled || undefined}
    onClick={() => { if (!disabled) onPick() }} onKeyDown={event => { if (!disabled && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onPick() } }}>
    {!disabled && <md-ripple aria-hidden="true" />}
    <span className="picker-check" aria-hidden="true" />
    <span className="picker-text"><span className="picker-label">{children}</span>{detail && <span className="picker-detail">{detail}</span>}</span>
  </div>
}

// A row that steps into the next level of the menu.
function NextRow({ icon, label, value, onOpen }: { icon?: ReactNode; label: ReactNode; value?: ReactNode; onOpen: () => void }) {
  return <button type="button" className="menu-row" onClick={onOpen}>
    <md-ripple aria-hidden="true" />
    {icon}<span className="menu-row-label">{label}</span>{value && <span className="menu-row-value">{value}</span>}<ChevronRight size={14} />
  </button>
}

function BackRow({ label, onBack }: { label: ReactNode; onBack: () => void }) {
  return <button type="button" className="menu-back" onClick={onBack}>
    <md-ripple aria-hidden="true" /><ChevronLeft size={15} />{label}
  </button>
}

const plainEfforts: Record<string, string> = { off: '不多想', none: '不多想', minimal: '最快', low: '快一点', medium: '适中', high: '仔细', xhigh: '更仔细', max: '最仔细' }

function EffortSlider({ option, value, onChange }: { option: AgentOption; value: string; onChange: (value: string) => void }) {
  const say = useSay()
  const label = say('推理强度', '思考深度')
  const name = (item: { value: string; name: string }) => say(item.name, plainEfforts[item.value] ?? item.name)
  const at = option.values.findIndex(item => item.value === value)
  const last = Math.max(option.values.length - 1, 1)
  return <section className="effort-slider" data-max={at === option.values.length - 1 || undefined}>
    <p className="effort-head"><span>{label}</span><b>{name(option.values[at])}</b></p>
    <input type="range" min={0} max={option.values.length - 1} step={1} value={at} aria-label={label} aria-valuetext={name(option.values[at])}
      data-tip={option.values[at].description} style={{ '--fill': `${100 * at / last}%` } as CSSProperties}
      onChange={event => onChange(option.values[Number(event.target.value)].value)} />
    <p className="effort-steps">{option.values.map(item => <span key={item.value}>{name(item)}</span>)}</p>
  </section>
}

interface AgentMenuProps {
  harnesses: Harness[]
  agentKey?: string
  model?: AgentOption
  effort?: AgentOption
  // speed is the Agent's optional fast mode, an on and off option.
  speed?: AgentOption
  picks: Record<string, string>
  pending: boolean
  onAgent: (key: string) => void
  onOption: (id: string, value: string) => void
}

// AgentMenu shows the model on the composer. Inside are the models, the reasoning effort and, two levels down, the Harness.
export function AgentMenu({ harnesses, agentKey, model, effort, speed, picks, pending, onAgent, onOption }: AgentMenuProps) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const say = useSay()
  const simple = useSimple()
  const pairs = harnesses.flatMap(harness => harness.agents.map(item => ({ harness, item, key: `${harness.id}/${item.id}` })))
  const agent = pairs.find(pair => pair.key === agentKey)
  const selectedModel = model?.values.find(item => item.value === picks[model.id])
  const selectedEffort = effort?.values.find(item => item.value === picks[effort.id])
  // The menu has the models and effort; one level in lists every Agent under its Harness.
  const [showAgents, setAgents] = useState(false)
  const agents = showAgents || !agent

  useEffect(() => {
    const element = menu.current!
    const toggle = (event: Event) => {
      if ((event as ToggleEvent).newState !== 'open') {
        setAgents(false)
        return
      }
      // Anchored by its bottom edge, so the menu stays on the trigger when a level changes its height.
      const box = trigger.current!.getBoundingClientRect()
      element.style.bottom = `${innerHeight - box.top + 6}px`
      element.style.maxHeight = `${box.top - 14}px`
      element.style.left = `${Math.max(8, Math.min(box.right - element.offsetWidth, innerWidth - element.offsetWidth - 8))}px`
    }
    element.addEventListener('toggle', toggle)
    return () => element.removeEventListener('toggle', toggle)
  }, [])

  return <>
    <button ref={trigger} type="button" className="picker model-picker" popoverTarget={id} disabled={pending || harnesses.length === 0} aria-haspopup="menu" aria-label={say('Agent 与模型', 'AI 助手')}
      data-tip={agent ? `${agent.item.name}（${agent.harness.name}）` : undefined}>
      <md-ripple aria-hidden="true" />
      <span className="picker-value">{agent
        ? <><b>{model ? selectedModel?.name ?? '请选择模型' : agent.item.name}</b>{selectedEffort && <small>{say(selectedEffort.name, plainEfforts[selectedEffort.value] ?? selectedEffort.name)}</small>}</>
        : pending ? say('正在读取 Agent…', '正在读取 AI…') : harnesses.some(item => item.probing) ? say('正在探测 Agent…', '正在检查 AI…') : say('没有可用的 Agent', '没有可用的 AI')}</span>
      <ChevronDown className="picker-caret" size={14} aria-hidden="true" />
    </button>
    <div ref={menu} id={id} className="agent-menu popover-surface" popover="auto" role="menu" aria-label={say('Agent 与模型', 'AI 助手')}>
      <div key={agents ? 'agents' : 'root'} className="menu-level" data-depth={agents ? 1 : 0}>
      {!agents && <>
        {/* Every model listed works, so simple mode leaves the warning to the AI settings. */}
        {!simple && agent?.item.modelWarning && <p className="runner-note menu-note">{agent.item.modelWarning}</p>}
        {model && <section className="agent-menu-models" role="listbox" aria-label="模型">
          {[...new Set(model.values.map(item => item.group))].map(group => <div key={group ?? ''} role="group" className="picker-group">
            {group && <p className="picker-group-label">{group}</p>}
            {model.values.filter(item => item.group === group).map(item => <Option key={item.value} selected={item.value === picks[model.id]}
              onPick={() => onOption(model.id, item.value)} detail={item.description}>{item.name}</Option>)}
          </div>)}
        </section>}
        {effort && <EffortSlider option={effort} value={picks[effort.id]} onChange={value => onOption(effort.id, value)} />}
        {speed && <div className="agent-menu-speed"><span>{speed.name}<small>可选</small></span>
          <Switch label={speed.name} checked={picks[speed.id] === 'on'} onChange={on => onOption(speed.id, on ? 'on' : 'off')} /></div>}
        {agent && <NextRow icon={<Bot size={15} />} label={say('Agent', 'AI 助手')} value={`${agent.item.name}（${agent.harness.name}）`} onOpen={() => setAgents(true)} />}
      </>}
      {agents && <>
        {agent && <BackRow label={say('Agent', 'AI 助手')} onBack={() => setAgents(false)} />}
        {harnesses.map(harness => <div key={harness.id} role="group" className="picker-group">
          <p className="picker-group-label">{harness.name}<span className="live-dot" data-live={harness.online ? 'open' : 'closed'}>{harnessStatus(harness)}</span></p>
          {Object.entries(harness.probeErrors ?? {}).map(([id, reason]) => <p key={id} className="error probe-error">{id}：{say(reason, '暂时用不了，管理员可以在「管理后台」的「AI 助手」里查看。')}</p>)}
          {harness.agents.map(item => <Option key={item.id} selected={`${harness.id}/${item.id}` === agentKey} disabled={!harness.online}
            onPick={() => { onAgent(`${harness.id}/${item.id}`); setAgents(false) }}>{item.name}</Option>)}
        </div>)}
      </>}
      </div>
    </div>
  </>
}
