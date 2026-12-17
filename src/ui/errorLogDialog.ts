// The error log window: what went wrong lately (newest first), to clear or to save as text for a bug report.
import type { ErrorLog } from '../app/errorLog'
import { intlLocale, t } from '../i18n'
import { modal } from './dialogs'
import { download, h, replace } from './dom'
import { icon } from './icons'

export function errorLogDialog(log: ErrorLog): void {
  const box = h('div', { class: 'elog' })
  const saveBtn = h('button', { type: 'button', class: 'btn', onclick: () => download('quantlibre-errors.txt', log.toText(), 'text/plain;charset=utf-8') }, icon('export', 'ico xs'), t('log.save'))
  const clearBtn = h('button', { type: 'button', class: 'btn', onclick: () => {
    log.clear()
    render()
  } }, icon('trash', 'ico xs'), t('log.clear'))
  const render = () => {
    const list = [...log.entries].reverse()
    replace(
      box,
      list.length
        ? h(
            'ul',
            { class: 'elog-list' },
            ...list.map(e =>
              h(
                'li',
                { class: e.level },
                h(
                  'div',
                  { class: 'row' },
                  icon(e.level === 'error' ? 'warning' : 'info', 'ico xs'),
                  h('span', { class: 'xtag' }, t(`log.area.${e.area}`)),
                  h('span', { class: 'muted small' }, new Date(e.last ?? e.at).toLocaleString(intlLocale()), e.count ? ` · ×${e.count}` : '', e.project ? ` · ${e.project}` : '')
                ),
                h('div', { class: 'msg' }, e.message),
                e.detail ? h('details', null, h('summary', { class: 'muted small' }, t('log.detail')), h('pre', null, e.detail)) : null
              )
            )
          )
        : h('p', { class: 'elog-empty' }, icon('check', 'ico sm'), t('log.empty'))
    )
    saveBtn.hidden = clearBtn.hidden = !list.length
  }
  render()
  log.markSeen()
  const dlg = modal(t('log.title'), [h('div', { class: 'pd-wide' }, box)], () => undefined, t('cmd.close'), false)
  dlg.classList.add('print-dialog', 'elog-dialog')
  dlg.querySelector('.dlg-buttons')?.prepend(h('span', { class: 'pd-foot-note' }, t('log.note')), saveBtn, clearBtn)
  dlg.showModal()
}
