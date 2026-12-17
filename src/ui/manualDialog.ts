// Window of a manual measurement: a value or dimensions with the value they give shown as you type,
// and a note (where the value comes from).
import { evalManual } from '../core/manualInput'
import type { GroupKind } from '../core/model'
import { fmt } from '../core/units'
import { t } from '../i18n'
import { fieldRow, infoRow, modal, valueDialog } from './dialogs'
import { h } from './dom'

export interface ManualDialogOptions {
  title: string
  kind: GroupKind
  /** Name of the group. */
  group: string
  /** Name of the sheet, and whether the value is placed on the drawing. */
  sheet: string
  placed: boolean
  input?: string
  note?: string
  okLabel: string
}

export interface ManualAnswer {
  input: string
  note: string
}

export function askManual(o: ManualDialogOptions): Promise<ManualAnswer | null> {
  return new Promise(resolve => {
    const unit = t(`unit.${o.kind}`)
    const input = h('input', { type: 'text', value: o.input ?? '', maxlength: '200', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement
    const result = h('span', { class: 'manual-result', 'aria-live': 'polite' })
    const note = h('textarea', { class: 'manual-note', rows: 2, maxlength: '500', placeholder: t('dlg.manual.note') }) as HTMLTextAreaElement
    note.value = o.note ?? ''
    const muted = (s: string) => h('span', { class: 'muted' }, ` · ${s}`)
    const dlg = valueDialog(
      modal(
        o.title,
        [
          h(
            'div',
            { class: 'pd-wide' },
            infoRow(t('dlg.manual.group'), o.group, muted(t(`kind.${o.kind}`))),
            infoRow(t('dlg.manual.sheet'), o.sheet, muted(t(o.placed ? 'dlg.manual.placed' : 'dlg.manual.notPlaced'))),
            fieldRow(t('dlg.manual.label'), input, { unit, note: t(`dlg.manual.hint.${o.kind}`) }),
            infoRow(t('dlg.manual.result'), result),
            fieldRow(t('dlg.manual.noteLabel'), note, { top: true })
          )
        ],
        ok => {
          const r = evalManual(input.value, o.kind)
          resolve(ok && r.ok ? { input: input.value, note: note.value } : null)
        },
        o.okLabel
      ),
      'manual-dialog'
    )
    const okBtn = dlg.querySelector<HTMLButtonElement>('button[type=submit]')
    // the value as typed so far; OK (and Enter) only with a value
    const update = () => {
      const r = evalManual(input.value, o.kind)
      result.classList.toggle('bad', !r.ok && !!input.value.trim())
      result.textContent = r.ok ? `${fmt(r.value, 4)} ${unit}` : input.value.trim() ? t(`manual.err.${r.error}`) : '—'
      if (okBtn) okBtn.disabled = !r.ok
    }
    input.addEventListener('input', update)
    update()
    dlg.showModal()
    input.select()
  })
}
