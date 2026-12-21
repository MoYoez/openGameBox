import { useState } from 'react'
import '@material/web/ripple/ripple.js'
import { Check, Copy } from 'lucide-react'
import { Slider } from './Slider'

export function CopyLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return <div className="copy-line">
    <code>{text}</code>
    <button type="button" className="icon-action small" aria-label="复制" data-tip={copied ? '已复制' : '复制'}
      onClick={() => navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) })}>
      <md-ripple aria-hidden="true" />{copied ? <Check size={14} /> : <Copy size={14} />}
    </button>
  </div>
}

export function Switch({ checked, disabled, label, onChange }: { checked: boolean; disabled?: boolean; label: string; onChange?: (checked: boolean) => void }) {
  return <button type="button" role="switch" className="switch" aria-checked={checked} aria-label={label} disabled={disabled}
    onClick={() => onChange!(!checked)}>
    <span className="switch-thumb" />
  </button>
}

export interface ChoiceOption<T extends string> {
  value: T
  label: string
  disabled?: boolean
  tip?: string
}

export function Choice<T extends string>({ value, options, label, onChange }: { value: T; options: ChoiceOption<T>[]; label: string; onChange: (value: T) => void }) {
  return <Slider className="choice" active={value} role="radiogroup" aria-label={label}>
    {options.map(option => <button key={option.value} type="button" role="radio" aria-checked={option.value === value} disabled={option.disabled}
      data-tip={option.tip} onClick={() => onChange(option.value)}>
      <md-ripple aria-hidden="true" />{option.label}
    </button>)}
  </Slider>
}
