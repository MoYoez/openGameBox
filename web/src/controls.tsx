import '@material/web/ripple/ripple.js'
import { Slider } from './Slider'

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
