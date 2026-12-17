// Small form controls shared by dialogs. No innerHTML.
import { h } from './dom'

export interface Segmented<T extends string> {
  el: HTMLElement
  value(): T
  /** Choose an option without calling `onChange`. */
  set(v: T): void
}

/**
 * A segmented control: two or three mutually exclusive options side by side (orientation, a kind of
 * template). Each option: its value, its label and an optional icon before the label.
 */
export function segmented<T extends string>(options: [T, string, Node?][], value: T, onChange: (v: T) => void, label: string): Segmented<T> {
  let current = value
  const buttons = options.map(([v, text, ico]) => {
    const b = h('button', { type: 'button', class: 'pd-seg-btn' }, ico ?? null, text) as HTMLButtonElement
    b.addEventListener('click', () => {
      if (current === v) return
      set(v)
      onChange(v)
    })
    return b
  })
  const set = (v: T) => {
    current = v
    options.forEach(([ov], i) => {
      buttons[i].classList.toggle('on', ov === v)
      buttons[i].setAttribute('aria-pressed', String(ov === v))
    })
  }
  set(value)
  return { el: h('div', { class: 'pd-seg', role: 'group', 'aria-label': label }, ...buttons), value: () => current, set }
}
