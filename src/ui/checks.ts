// The "Check" tab: what to look at before the quantities are used (core/checks.ts) — each item says what is
// wrong and where; a click takes the user there (the sheet, the measurements, the group, the workbook row).
import type { Project } from '../core/model'
import { type CheckIssue, type CheckSeverity } from '../core/checks'
import { formulaErrorText } from '../core/project'
import { firstLine } from '../core/workbook'
import { drawingTitle, groupName, scaleRegionName, sheetName, zoneCategoryName } from '../core/names'
import { t } from '../i18n'
import { h, replace } from './dom'
import { icon, type IconName } from './icons'

export interface ChecksDeps {
  project(): Readonly<Project>
  issues(): CheckIssue[]
  go(issue: CheckIssue): void
}

const SEV_ICON: Record<CheckSeverity, IconName> = { error: 'warning', warning: 'warning', info: 'info' }

/** What an issue says, in the interface language. */
export function issueText(p: Readonly<Project>, i: CheckIssue): string {
  const drawing = (() => {
    const d = p.drawings.find(x => x.id === i.drawingId)
    return d ? drawingTitle(d) : ''
  })()
  const g = i.groupId ? p.groups.find(x => x.id === i.groupId) : undefined
  const row = i.rowId ? p.workbook?.find(x => x.id === i.rowId) : undefined
  const rowName = row ? [row.code, firstLine(row.description)].filter(Boolean).join(' ') || '…' : ''
  const n = i.lineIds?.length ?? 0
  switch (i.kind) {
    case 'scaleUnchecked':
      return t('chk.scaleUnchecked', { drawing, sheet: sheetName(i.layoutName ?? ''), n })
    case 'notToScale': {
      const r = p.scaleRegions?.find(x => x.id === i.regionId)
      return t('chk.notToScale', { region: r ? scaleRegionName(r) : '', drawing, sheet: sheetName(i.layoutName ?? ''), n })
    }
    case 'invalid':
      return t('chk.invalid', { drawing, n })
    case 'pending':
      return t('chk.pending', { drawing, n })
    case 'missingDrawing':
      return t('chk.missingDrawing', { drawing, n })
    case 'missingZone': {
      const c = p.zoneCategories.find(x => x.id === i.categoryId)
      return t('chk.missingZone', { category: c ? zoneCategoryName(c) : '', n })
    }
    case 'excluded':
      return t('chk.excluded', { drawing, n })
    case 'noRate':
      return t('chk.noRate', { name: rowName })
    case 'formula': {
      const err = formulaErrorText(i.error!, i.detail)
      if (i.field === 'variable') return t('chk.formula.variable', { name: p.variables?.find(v => v.id === i.variableId)?.name ?? '', error: err })
      if (i.field === 'group') return t('chk.formula.group', { name: g ? groupName(g) : '', error: err })
      return t(i.field === 'rate' ? 'chk.formula.rate' : 'chk.formula.qty', { name: rowName, error: err })
    }
    case 'mixedUnits':
      return t('chk.mixedUnits', { name: rowName })
    case 'emptyRow':
      return t('chk.emptyRow', { name: rowName })
    case 'emptyGroup':
      return t('chk.emptyGroup', { name: g ? groupName(g) : '' })
    case 'unlinkedGroup':
      return t('chk.unlinkedGroup', { name: g ? groupName(g) : '' })
  }
}

export function renderChecks(box: HTMLElement, d: ChecksDeps): void {
  const issues = d.issues()
  const p = d.project()
  const counts = { error: 0, warning: 0, info: 0 }
  for (const i of issues) counts[i.severity]++
  if (!issues.length) {
    replace(box, h('div', { class: 'chk-ok' }, icon('check', 'ico sm'), h('span', null, p.lines.length || p.workbook?.length ? t('chk.none') : t('chk.nothing'))))
    return
  }
  replace(
    box,
    h(
      'p',
      { class: 'chk-sum muted small' },
      t('chk.summary', {
        counts: [counts.error ? t('chk.count.error', { n: counts.error }) : '', counts.warning ? t('chk.count.warning', { n: counts.warning }) : '', counts.info ? t('chk.count.info', { n: counts.info }) : ''].filter(Boolean).join(', ')
      })
    ),
    h(
      'ul',
      { class: 'chk-list' },
      ...issues.map(i =>
        h(
          'li',
          { class: `chk ${i.severity}`, tabindex: '0', role: 'button', dataset: { tip: t(`chk.sev.${i.severity}`) }, onclick: () => d.go(i), onkeydown: (e: KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              d.go(i)
            }
          } },
          icon(SEV_ICON[i.severity], 'ico xs'),
          h('span', null, issueText(p, i))
        )
      )
    )
  )
}
