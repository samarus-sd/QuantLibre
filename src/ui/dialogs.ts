// Small modal dialogs on <dialog>.
import { t } from '../i18n'
import { h } from './dom'

export function askText(title: string, label: string, initial = ''): Promise<string | null> {
  return new Promise(resolve => {
    const input = h('input', { type: 'text', value: initial, maxlength: '200', autocomplete: 'off' })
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

export function modal(
  title: string,
  body: (Node | string)[],
  onClose: (ok: boolean) => void,
  okLabel = t('cmd.ok'),
  withCancel = true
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
      withCancel ? h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, t('cmd.cancel')) : null,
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
