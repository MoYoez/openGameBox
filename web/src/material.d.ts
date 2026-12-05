import type { DetailedHTMLProps, HTMLAttributes } from 'react'
import type { MdFilledButton } from '@material/web/button/filled-button.js'
import type { MdRipple } from '@material/web/ripple/ripple.js'

type ElementProps<T extends HTMLElement> = DetailedHTMLProps<HTMLAttributes<T>, T>

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'md-ripple': ElementProps<MdRipple>
      'md-filled-button': ElementProps<MdFilledButton> &
        Pick<Partial<MdFilledButton>, 'disabled' | 'type'>
    }
  }
}
