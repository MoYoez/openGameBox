import { useState } from 'react'
import type { ReactNode } from 'react'
import '@material/web/button/filled-button.js'
import '@material/web/ripple/ripple.js'
import { Check, Copy } from 'lucide-react'
import { setSimple, useSimple } from './simple'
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

const words = (text: string) => text.split(' ').filter(Boolean)

// CommandInput edits a command as one line. It keeps the text as typed, so a space at the end stays.
export function CommandInput({ value, onChange, ...input }: { value: string[]; onChange: (command: string[]) => void; required?: boolean; placeholder?: string }) {
  const [text, setText] = useState('')
  const saved = value.join(' ')
  return <input {...input} className="mono" value={words(text).join(' ') === saved ? text : saved}
    onChange={event => { setText(event.target.value); onChange(words(event.target.value)) }} />
}

// SubmitButton is a form's main button. Browsers do not count md-filled-button as a submit button, so in a form
// with several fields Enter does nothing without the native one beside it.
export function SubmitButton({ disabled, className, children }: { disabled: boolean; className?: string; children: ReactNode }) {
  return <>
    <button type="submit" hidden disabled={disabled} />
    <md-filled-button type="submit" className={className} disabled={disabled}>{children}</md-filled-button>
  </>
}

export function Switch({ checked, disabled, label, onChange }: { checked: boolean; disabled?: boolean; label: string; onChange?: (checked: boolean) => void }) {
  return <button type="button" role="switch" className="switch" aria-checked={checked} aria-label={label} disabled={disabled}
    onClick={() => onChange!(!checked)}>
    <span className="switch-thumb" />
  </button>
}

// ModeChoice switches between the simple and the professional interface at once.
export function ModeChoice() {
  return <Choice label="界面模式" value={useSimple() ? 'simple' : 'pro'} onChange={mode => setSimple(mode === 'simple')}
    options={[{ value: 'simple', label: '简易模式' }, { value: 'pro', label: '专业模式' }]} />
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
