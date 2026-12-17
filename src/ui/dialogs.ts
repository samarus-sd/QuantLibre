// Small modal dialogs on <dialog>.
import { t } from '../i18n'
import { h } from './dom'
import { icon, type IconName } from './icons'

export function askText(title: string, label: string, initial = ''): Promise<string | null> {
  return new Promise(resolve => {
    const input = h('input', { type: 'text', value: initial, maxlength: '200', autocomplete: 'off' })
    const dlg = modal(title, [h('label', { class: 'field wide' }, label, input)], ok => resolve(ok ? input.value.trim() : null))
    dlg.showModal()
    input.select()
  })
}

/** A label-left row of a value window: the label, the control with its unit after it, a note under it. */
export function fieldRow(label: string, control: Node, o: { unit?: string; note?: string; top?: boolean } = {}): Node {
  const c = o.unit ? h('span', { class: 'value-unit-wrap' }, control, h('span', { class: 'value-unit' }, o.unit)) : control
  return h(
    'div',
    { class: 'value-row' },
    h('label', { class: o.top ? 'pd-field top' : 'pd-field' }, h('span', { class: 'pd-label' }, label), c),
    o.note ? h('div', { class: 'pd-field' }, h('span'), h('p', { class: 'pd-note value-note' }, o.note)) : null
  )
}

/** A read-only row of a value window: a label and what it is. */
export function infoRow(label: string, ...value: (Node | string | null)[]): HTMLElement {
  return h('div', { class: 'pd-field' }, h('span', { class: 'pd-label' }, label), h('span', { class: 'value-info' }, ...value))
}

/** A "select all" box for a column of boxes: ticked when all are, a dash when some are. */
export function selectAllBox(boxes: HTMLInputElement[], onChange?: () => void): HTMLInputElement {
  const all = h('input', { type: 'checkbox', 'aria-label': t('dlg.selectAll'), disabled: !boxes.length }) as HTMLInputElement
  const sync = () => {
    const n = boxes.filter(b => b.checked).length
    all.checked = boxes.length > 0 && n === boxes.length
    all.indeterminate = n > 0 && n < boxes.length
  }
  all.addEventListener('change', () => {
    const on = all.checked
    for (const b of boxes) {
      b.checked = on
      b.dispatchEvent(new Event('change'))
    }
  })
  for (const b of boxes)
    b.addEventListener('change', () => {
      sync()
      onChange?.()
    })
  sync()
  return all
}

/** A quiet line at the left of a dialog's buttons (what pressing the main button will do). */
export function footerNote(dlg: HTMLDialogElement, el: HTMLElement): HTMLElement {
  el.classList.add('dlg-summary')
  dlg.querySelector('.dlg-buttons')?.prepend(el)
  return el
}

/** Lay out a value window: label-left rows in the print-dialog style. */
export function valueDialog(dlg: HTMLDialogElement, extra = ''): HTMLDialogElement {
  dlg.classList.add('print-dialog', 'report-dialog', 'value-dialog', ...extra.split(' ').filter(Boolean))
  return dlg
}

/** A row of a pick list: one with an id can be chosen, one without is a heading (a folder of the rows under it). */
export interface PickItem {
  id?: string
  label: string
  depth: number
  icon?: IconName
  /** A quiet word after the label ("current"). */
  note?: string
}

/**
 * A list to pick one row from, laid out like a tree. Click or the arrows choose a row; Enter or a double
 * click confirms (`onConfirm`).
 */
export function pickList(items: PickItem[], selected: string | undefined, onConfirm: () => void): { el: HTMLElement; value: () => string | undefined } {
  let value = selected ?? items.find(i => i.id !== undefined)?.id
  const rows = new Map<string, HTMLElement>()
  const el = h('div', { class: 'pick-list', role: 'listbox', tabindex: '0' })
  const show = () => {
    for (const [id, r] of rows) {
      r.classList.toggle('sel', id === value)
      r.setAttribute('aria-selected', String(id === value))
    }
    rows.get(value ?? '')?.scrollIntoView({ block: 'nearest' })
  }
  for (const it of items) {
    const pad = { style: `padding-left: ${10 + it.depth * 18}px` }
    if (it.id === undefined) {
      el.append(h('div', { class: 'pick-head', ...pad }, it.icon ? icon(it.icon, 'ico sm') : null, h('span', null, it.label)))
      continue
    }
    const id = it.id
    const row = h(
      'div',
      { class: 'pick-row', role: 'option', ...pad },
      it.icon ? icon(it.icon, 'ico sm') : null,
      h('span', { class: 'pick-label' }, it.label),
      it.note ? h('span', { class: 'pick-note' }, `· ${it.note}`) : null
    )
    row.addEventListener('click', () => {
      value = id
      show()
    })
    row.addEventListener('dblclick', () => {
      value = id
      onConfirm()
    })
    rows.set(id, row)
    el.append(row)
  }
  el.addEventListener('keydown', e => {
    const ids = [...rows.keys()]
    const i = ids.indexOf(value ?? '')
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (step) {
      e.preventDefault()
      value = ids[Math.max(0, Math.min(ids.length - 1, i + step))]
      show()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      onConfirm()
    }
  })
  show()
  return { el, value: () => value }
}

/** A question with the facts it rests on as label-left rows; `okLabel` answers yes, `cancelLabel` no. */
export function confirmRows(title: string, rows: [string, string][], text: string, okLabel: string, cancelLabel = t('cmd.cancel')): Promise<boolean> {
  return new Promise(resolve => {
    const body = h('div', { class: 'pd-wide' }, ...rows.map(([l, v]) => infoRow(l, v)), h('p', { class: 'pd-note value-question' }, text))
    const dlg = valueDialog(modal(title, [body], ok => resolve(ok), okLabel, true, cancelLabel))
    dlg.showModal()
  })
}

export interface ValueOptions {
  title: string
  /** Read-only rows above the field: what it applies to. */
  info?: [string, string][]
  label: string
  initial?: string
  unit?: string
  note?: string
  placeholder?: string
  okLabel?: string
  /** A short number field instead of the full width. */
  short?: boolean
  maxLength?: number
  /** A list may be pasted: a column copied from a spreadsheet, one value per line (kept apart by spaces). */
  list?: boolean
}

/** Ask for one value: rows saying what it applies to, the field with its unit and a note, a named button. */
export function askValue(o: ValueOptions): Promise<string | null> {
  return new Promise(resolve => {
    const input = h('input', {
      type: 'text',
      value: o.initial ?? '',
      maxlength: String(o.maxLength ?? 200),
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: o.placeholder,
      inputmode: o.short ? 'decimal' : undefined,
      class: o.short ? 'value-short' : undefined
    })
    // a text input drops the line breaks of what is pasted, gluing the values together
    if (o.list)
      input.addEventListener('paste', e => {
        const text = e.clipboardData?.getData('text')
        if (!text || !/[\r\n\t]/.test(text)) return
        e.preventDefault()
        input.setRangeText(text.trim().replace(/\s+/g, ' '), input.selectionStart ?? input.value.length, input.selectionEnd ?? input.value.length, 'end')
      })
    const body = h('div', { class: 'pd-wide' }, ...(o.info ?? []).map(([l, v]) => infoRow(l, v)), fieldRow(o.label, input, { unit: o.unit, note: o.note }))
    const dlg = valueDialog(modal(o.title, [body], ok => resolve(ok ? input.value.trim() : null), o.okLabel ?? t('cmd.apply')))
    dlg.showModal()
    input.select()
  })
}

/**
 * A yes/no question. `danger` — a deletion: a warning sign, the confirming button in red and the focus on
 * Cancel, so Enter does not delete; `note` — a second, quieter line (whether it can be undone).
 */
export function confirmDlg(title: string, text: string, okLabel = t('cmd.ok'), opts: { danger?: boolean; note?: string } = {}): Promise<boolean> {
  return new Promise(resolve => {
    const lines = h('div', { class: 'dlg-confirm-text' }, h('p', null, text), opts.note ? h('p', { class: 'dlg-confirm-note' }, opts.note) : null)
    const body = opts.danger ? h('div', { class: 'dlg-confirm' }, icon('warning', 'ico dlg-confirm-icon'), lines) : lines
    const dlg = modal(title, [body], ok => resolve(ok), okLabel)
    if (opts.danger) {
      dlg.classList.add('dlg-danger')
      dlg.querySelector<HTMLButtonElement>('.dlg-buttons .btn.primary')?.classList.add('danger-fill')
    }
    dlg.showModal()
    if (opts.danger) dlg.querySelector<HTMLButtonElement>('.dlg-buttons .btn:not(.primary)')?.focus()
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
