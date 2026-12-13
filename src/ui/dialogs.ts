// Small modal dialogs on <dialog>.
import { t } from '../i18n'
import { h } from './dom'

/** `list` — a list may be pasted: a column copied from a spreadsheet, one value per line (kept apart by spaces). */
export function askText(title: string, label: string, initial = '', opts: { maxLength?: number; list?: boolean } = {}): Promise<string | null> {
  return new Promise(resolve => {
    const input = h('input', { type: 'text', value: initial, maxlength: String(opts.maxLength ?? 200), autocomplete: 'off' })
    // a text input drops the line breaks of what is pasted, gluing the values together
    if (opts.list)
      input.addEventListener('paste', e => {
        const text = e.clipboardData?.getData('text')
        if (!text || !/[\r\n\t]/.test(text)) return
        e.preventDefault()
        input.setRangeText(text.trim().replace(/\s+/g, ' '), input.selectionStart ?? input.value.length, input.selectionEnd ?? input.value.length, 'end')
      })
    const dlg = modal(title, [h('label', { class: 'field wide' }, label, input)], ok => resolve(ok ? input.value.trim() : null))
    dlg.showModal()
    input.select()
  })
}

export function askNumber(title: string, label: string, initial?: number): Promise<number | null> {
  return new Promise(resolve => {
    const input = h('input', { type: 'text', inputmode: 'decimal', value: initial === undefined ? '' : String(initial), autocomplete: 'off' })
    const dlg = modal(title, [h('label', { class: 'field wide' }, label, input)], ok => {
      if (!ok) return resolve(null)
      const v = Number(input.value.replace(',', '.').replace(/\s/g, ''))
      resolve(Number.isFinite(v) ? v : null)
    })
    dlg.showModal()
    input.select()
  })
}

export function confirmDlg(title: string, text: string, okLabel = t('cmd.ok')): Promise<boolean> {
  return new Promise(resolve => {
    const dlg = modal(title, [h('p', null, text)], ok => resolve(ok), okLabel)
    dlg.showModal()
  })
}

export function infoDlg(title: string, body: (Node | string)[]): void {
  const dlg = modal(title, body, () => undefined, t('cmd.close'), false)
  dlg.showModal()
}

/** "#rrggbb" (lower case) from a typed colour ("#AABBCC", "aabbcc"); null if it is not one. */
export function parseHexColor(s: string): string | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(s.trim())
  return m ? `#${m[1].toLowerCase()}` : null
}

/**
 * A colour of one's own, in a dialog in the middle of the window: the system picker, the hex code and
 * a sample. Apply — the colour; Close (or Esc) — nothing changes.
 */
export function askColor(title: string, initial: string): Promise<string | null> {
  return new Promise(resolve => {
    let color = parseHexColor(initial) ?? '#0b6bcb'
    const sample = h('span', { class: 'color-sample', style: { background: color } })
    const picker = h('input', { type: 'color', value: color })
    const hex = h('input', { type: 'text', value: color.toUpperCase(), maxlength: '7', autocomplete: 'off', spellcheck: 'false' })
    const set = (c: string, from?: HTMLInputElement) => {
      color = c
      sample.style.background = c
      if (from !== picker) picker.value = c
      if (from !== hex) hex.value = c.toUpperCase()
      hex.classList.remove('bad')
    }
    picker.addEventListener('input', () => set(picker.value, picker))
    hex.addEventListener('input', () => {
      const c = parseHexColor(hex.value)
      if (c) set(c, hex)
      else hex.classList.add('bad')
    })
    const body = h('div', { class: 'color-dlg' }, sample, h('label', { class: 'field' }, t('color.picker'), picker), h('label', { class: 'field' }, t('color.hex'), hex))
    const dlg = modal(title, [body], ok => resolve(ok ? color : null), t('cmd.apply'), true, t('cmd.close'))
    dlg.showModal()
    hex.select()
  })
}

export function modal(
  title: string,
  body: (Node | string)[],
  onClose: (ok: boolean) => void,
  okLabel = t('cmd.ok'),
  withCancel = true,
  cancelLabel = t('cmd.cancel')
): HTMLDialogElement {
  let result = false
  const form = h(
    'form',
    { method: 'dialog' },
    h('h3', null, title),
    h('div', { class: 'dlg-body' }, ...body),
    h(
      'div',
      { class: 'dlg-buttons' },
      withCancel ? h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, cancelLabel) : null,
      h('button', { type: 'submit', class: 'btn primary', onclick: () => (result = true) }, okLabel)
    )
  )
  const dlg = h('dialog', { class: 'dlg' }, form)
  dlg.addEventListener('close', () => {
    dlg.remove()
    onClose(result)
  })
  document.body.append(dlg)
  return dlg
}
