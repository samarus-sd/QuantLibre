// "Totals A → B": the group totals of two moments side by side — releases of the project, now, revisions of a
// drawing — with the change of each group. The comparison itself is core/totalsReport.ts.
import type { GroupTotal, Project } from '../core/model'
import { compareTotals, defaultPair, totalsSources, totalsXlsx, type TotalsRow } from '../core/totalsReport'
import { fmt } from '../core/units'
import { t } from '../i18n'
import { modal } from './dialogs'
import { h, replace } from './dom'
import { icon } from './icons'

export interface TotalsDialogOptions {
  project: Readonly<Project>
  /** The group totals now: of the whole project, or of one drawing. */
  now: (drawingId?: string) => GroupTotal[]
  /** The drawing to start with (its previous and current revision). */
  drawingId?: string
  /** The source to compare from (a release key, `release:<id>`), against the project now. */
  from?: string
  save: (fileName: string, data: Uint8Array) => void
}

/** Opens the report; tells when there is nothing to compare yet (no release, no revision). */
export function totalsDialog(o: TotalsDialogOptions): boolean {
  const sources = totalsSources(o.project, o.now)
  const pair = defaultPair(sources, o.drawingId)
  if (!pair) return false
  let [from, to] = pair
  const asked = o.from ? sources.find(x => x.key === o.from) : undefined
  if (asked) [from, to] = [asked, sources.find(x => x.key === 'now') ?? to]
  const select = (cur: string, set: (key: string) => void) => {
    const s = h('select', { class: 'totals-sel' }, ...sources.map(x => h('option', { value: x.key, selected: x.key === cur }, x.label)))
    s.addEventListener('change', () => set(s.value))
    return s
  }
  const pick = (key: string) => sources.find(x => x.key === key)!
  const head = h('div', { class: 'totals-pick' })
  const table = h('div', { class: 'totals-table' })
  let rows: TotalsRow[] = []
  const render = () => {
    replace(
      head,
      h('label', { class: 'totals-side' }, h('span', { class: 'pd-label' }, t('totals.from')), select(from.key, k => ((from = pick(k)), render()))),
      h('button', { type: 'button', class: 'btn pd-icon-btn', 'aria-label': t('totals.swap'), dataset: { tip: t('totals.swap') }, onclick: () => (([from, to] = [to, from]), render()) }, icon('swap', 'ico sm')),
      h('label', { class: 'totals-side' }, h('span', { class: 'pd-label' }, t('totals.to')), select(to.key, k => ((to = pick(k)), render())))
    )
    rows = compareTotals(from.totals, to.totals, o.project)
    const mixed = !!from.drawingId !== !!to.drawingId || (from.drawingId && to.drawingId && from.drawingId !== to.drawingId)
    const num = (v: number | undefined, kind: string) => (v === undefined ? '—' : fmt(v, kind === 'count' ? 0 : 3))
    replace(
      table,
      mixed ? h('p', { class: 'warntext small' }, t('totals.mixed')) : null,
      rows.length
        ? h(
            'table',
            { class: 'grid totals' },
            h(
              'thead',
              null,
              h('tr', null, h('th', null, t('col.group')), h('th', { class: 'num', title: from.label }, t('totals.from')), h('th', { class: 'num', title: to.label }, t('totals.to')), h('th', { class: 'num' }, t('totals.col.diff')), h('th', { class: 'num' }, t('totals.col.share')), h('th', null, t('col.unit')))
            ),
            h(
              'tbody',
              null,
              ...rows.map(r =>
                h(
                  'tr',
                  { class: r.diff > 0 ? 'up' : r.diff < 0 ? 'down' : '' },
                  h('td', null, r.name),
                  h('td', { class: 'num', title: r.fromPending ? t('totals.pending', { value: fmt(r.fromPending, 3) }) : '' }, num(r.from, r.kind), r.fromPending ? h('span', { class: 'muted' }, ' *') : null),
                  h('td', { class: 'num', title: r.toPending ? t('totals.pending', { value: fmt(r.toPending, 3) }) : '' }, num(r.to, r.kind), r.toPending ? h('span', { class: 'muted' }, ' *') : null),
                  r.diff === 0 ? h('td', { class: 'num muted' }, '—') : h('td', { class: 'num strong' }, `${r.diff > 0 ? '+' : '−'}${fmt(Math.abs(r.diff), r.kind === 'count' ? 0 : 3)}`),
                  h('td', { class: 'num' + (r.share ? '' : ' muted') }, r.share === undefined ? '' : r.share === 0 ? '—' : `${r.share > 0 ? '+' : '−'}${fmt(Math.abs(r.share) * 100, 1)} %`),
                  h('td', { class: 'muted' }, t(`unit.${r.kind}`))
                )
              )
            )
          )
        : h('p', { class: 'muted' }, t('totals.empty')),
      rows.some(r => r.fromPending || r.toPending) ? h('p', { class: 'muted small' }, t('totals.pendingNote')) : null
    )
  }
  render()
  const saveBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn',
      onclick: () => {
        const title = t('totals.title2', { from: from.label, to: to.label })
        o.save(`${title}.xlsx`, totalsXlsx(from.label, to.label, rows, title))
      }
    },
    icon('xlsx', 'ico xs'),
    t('totals.save')
  )
  const dlg = modal(t('totals.title'), [h('div', { class: 'pd-wide totals-body' }, h('p', { class: 'pd-note' }, t('totals.intro')), head, table)], () => undefined, t('cmd.close'), false)
  dlg.classList.add('print-dialog', 'totals-dialog')
  saveBtn.style.marginRight = 'auto'
  dlg.querySelector('.dlg-buttons')?.prepend(saveBtn)
  dlg.showModal()
  return true
}
