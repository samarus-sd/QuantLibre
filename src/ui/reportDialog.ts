// "Excel report": which report (the workbook, quantities by groups, measurements) and what goes into it.
// The choice is remembered in this browser; the file is built by core/report.ts.
import type { Project } from '../core/model'
import { REPORT_KINDS, reportOptions, type ReportKind, type ReportOptions } from '../core/report'
import { zoneCategoryName } from '../core/names'
import { t } from '../i18n'
import { modal } from './dialogs'
import { h, replace } from './dom'
import { icon } from './icons'

const KEY = 'quantlibre.report'

function load(): ReportOptions {
  try {
    return reportOptions(JSON.parse(localStorage.getItem(KEY) ?? '{}'))
  } catch {
    return reportOptions({})
  }
}

/** What the Check panel finds now: said on top of the window, with a way to look at it before exporting. */
export interface ReportChecks {
  errors: number
  warnings: number
  open(): void
}

/** Asks for the report and its options; `save` gets them when the user confirms. */
export function reportDialog(p: Readonly<Project>, save: (o: ReportOptions) => void, kind?: ReportKind, checks?: ReportChecks): void {
  const o = load()
  const hasWorkbook = !!p.workbook?.length
  if (kind) o.kind = kind
  if (o.kind === 'workbook' && !hasWorkbook) o.kind = 'groups'
  if (o.zoneCategoryId && !p.zoneCategories.some(c => c.id === o.zoneCategoryId)) o.zoneCategoryId = undefined

  const section = (title: string, ...children: (Node | null)[]) => h('section', { class: 'pd-sec' }, h('h4', null, title), ...children)
  const field = (label: string, control: Node) => h('label', { class: 'pd-field' }, h('span', { class: 'pd-label' }, label), control)
  /** A box with its label; `note` — a quieter line under it saying what it changes. */
  const check = (key: 'prices' | 'source' | 'notes' | 'details' | 'how' | 'who' | 'drawings' | 'variables', label: string, opts: { note?: string; disabled?: boolean } = {}) => {
    const box = h('input', { type: 'checkbox', checked: o[key] && !opts.disabled, disabled: opts.disabled, onchange: (e: Event) => (o[key] = (e.target as HTMLInputElement).checked) })
    return opts.note
      ? h('label', { class: 'pd-check described' + (opts.disabled ? ' off' : '') }, box, h('span', null, h('span', null, label), h('span', { class: 'pd-check-note' }, opts.note)))
      : h('label', { class: 'pd-check' + (opts.disabled ? ' off' : '') }, box, h('span', null, label))
  }
  const options = h('div', null)
  const renderOptions = () => {
    if (o.kind === 'workbook') {
      const levels = h(
        'select',
        { onchange: (e: Event) => (o.levels = Number((e.target as HTMLSelectElement).value)) },
        ...[0, 1, 2, 3].map(n => h('option', { value: String(n), selected: o.levels === n }, n ? String(n) : t('report.levels.all')))
      )
      replace(options, field(t('report.levels'), levels), check('prices', t('report.prices'), { note: t('report.prices.hint') }), check('source', t('report.source')), check('notes', t('report.notes')))
    } else if (o.kind === 'groups') {
      const zones = h(
        'select',
        { onchange: (e: Event) => (o.zoneCategoryId = (e.target as HTMLSelectElement).value || undefined) },
        h('option', { value: '' }, t('report.zones.none')),
        ...p.zoneCategories.map(c => h('option', { value: c.id, selected: o.zoneCategoryId === c.id }, zoneCategoryName(c)))
      )
      replace(options, field(t('report.zones'), zones), check('details', t('report.details'), { note: t('report.details.hint') }))
    } else {
      replace(options, check('how', t('report.how'), { note: t('report.how.hint') }), check('who', t('report.who')))
    }
  }
  const kindRow = (k: ReportKind) => {
    const off = k === 'workbook' && !hasWorkbook
    const r = h('input', { type: 'radio', name: 'reportkind', value: k, checked: o.kind === k, disabled: off })
    r.addEventListener('change', () => {
      o.kind = k
      renderOptions()
    })
    return h(
      'label',
      { class: 'pd-check described' + (off ? ' off' : '') },
      r,
      h('span', null, h('span', null, t(`report.kind.${k}`)), h('span', { class: 'pd-check-note' }, off ? t('report.noWorkbook') : t(`report.kind.${k}.tip`)))
    )
  }
  renderOptions()
  let dlg: HTMLDialogElement | undefined
  const body = [
    h('div', { class: 'pd-wide' }, section(t('report.section.kind'), ...REPORT_KINDS.map(kindRow))),
    h(
      'div',
      { class: 'pd-cols' },
      h('div', { class: 'pd-col' }, section(t('report.section.options'), options)),
      h(
        'div',
        { class: 'pd-col' },
        section(t('report.sheets'), check('drawings', t('report.drawings')), check('variables', t('report.variables'), { disabled: !p.variables?.length }))
      )
    )
  ]
  dlg = modal(
    t('report.title'),
    body,
    ok => {
      if (!ok) return
      try {
        localStorage.setItem(KEY, JSON.stringify(o))
      } catch {
        // the choice is not kept
      }
      save({ ...o, variables: o.variables && !!p.variables?.length })
    },
    t('report.save')
  )
  dlg.classList.add('print-dialog', 'report-dialog', 'excel')
  // what the Check panel finds now, with a way to look at it before exporting
  if (checks && (checks.errors || checks.warnings))
    dlg.querySelector('.dlg-buttons')?.prepend(
      h(
        'span',
        { class: 'pd-foot-note' + (checks.errors ? ' err' : ' warn') },
        icon('warning', 'ico sm'),
        h('span', null, t('report.checks', { e: checks.errors, w: checks.warnings }), ' ', h('button', { type: 'button', class: 'linklike', onclick: () => (dlg?.close(), checks.open()) }, t('report.checks.open')))
      )
    )
  dlg.showModal()
}
