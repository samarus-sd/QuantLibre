// Window of a manual measurement: a value or dimensions with the value they give shown as you type,
// and a note (where the value comes from).
import { evalManual } from '../core/manualInput'
import type { GroupKind } from '../core/model'
import { fmt } from '../core/units'
import { t } from '../i18n'
import { modal } from './dialogs'
import { h } from './dom'

export interface ManualDialogOptions {
  title: string
  kind: GroupKind
  /** Where the measurement is (sheet, placed or not). */
  where: string
  input?: string
  note?: string
}

export interface ManualAnswer {
  input: string
  note: string
}

export function askManual(o: ManualDialogOptions): Promise<ManualAnswer | null> {
  return new Promise(resolve => {
    const unit = t(`unit.${o.kind}`)
    const input = h('input', { type: 'text', value: o.input ?? '', maxlength: '200', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement
    const result = h('div', { class: 'manual-result', 'aria-live': 'polite' })
    const note = h('textarea', { class: 'manual-note', rows: 2, maxlength: '500', placeholder: t('dlg.manual.note') }) as HTMLTextAreaElement
    note.value = o.note ?? ''
    const dlg = modal(
      o.title,
      [
        h('p', { class: 'muted small' }, o.where),
        h('label', { class: 'field wide' }, t('dlg.manual.label', { unit }), input),
        h('p', { class: 'muted small' }, t(`dlg.manual.hint.${o.kind}`)),
        result,
        note
      ],
      ok => {
        const r = evalManual(input.value, o.kind)
        resolve(ok && r.ok ? { input: input.value, note: note.value } : null)
      }
    )
    const okBtn = dlg.querySelector<HTMLButtonElement>('button[type=submit]')
    // the value as typed so far; OK (and Enter) only with a value
    const update = () => {
      const r = evalManual(input.value, o.kind)
      result.classList.toggle('bad', !r.ok && !!input.value.trim())
      result.textContent = r.ok ? `= ${fmt(r.value, 4)} ${unit}` : input.value.trim() ? t(`manual.err.${r.error}`) : ''
      if (okBtn) okBtn.disabled = !r.ok
    }
    input.addEventListener('input', update)
    update()
    dlg.showModal()
    input.select()
  })
}
