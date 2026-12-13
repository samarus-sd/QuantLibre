// Checks of a project before its quantities are used: sheets and scale regions measured with a scale nobody
// checked, measurements in regions not to scale, measurements not accepted after a revision, measurements without a
// zone of a required category, groups and workbook rows with nothing in them, priced rows without a rate, rows adding
// up different units, formulas that give no value, measurements of drawings this browser does not have, and those left
// out of the totals. Shown in the Check panel and summed up before an Excel report. Pure: no DOM.
import type { Project } from './model'
import { linesNotToScale } from './scaleRegions'
import { sheetScaleStatus } from './scaleCheck'
import { calcFor, rowTree } from './workbook'
import { formulaRefs, type FormulaError } from './formula'
import { groupNamesForFormulas } from './names'

export type CheckKind =
  | 'scaleUnchecked'
  | 'notToScale'
  | 'invalid'
  | 'pending'
  | 'formula'
  | 'mixedUnits'
  | 'missingDrawing'
  | 'missingZone'
  | 'emptyRow'
  | 'noRate'
  | 'excluded'
  | 'emptyGroup'
  | 'unlinkedGroup'

export type CheckSeverity = 'error' | 'warning' | 'info'

export const CHECK_SEVERITY: Record<CheckKind, CheckSeverity> = {
  notToScale: 'error',
  invalid: 'error',
  formula: 'error',
  scaleUnchecked: 'warning',
  pending: 'warning',
  mixedUnits: 'warning',
  missingDrawing: 'warning',
  missingZone: 'warning',
  emptyRow: 'warning',
  noRate: 'warning',
  excluded: 'info',
  emptyGroup: 'info',
  unlinkedGroup: 'info'
}

export interface CheckIssue {
  kind: CheckKind
  severity: CheckSeverity
  drawingId?: string
  layoutId?: string
  layoutName?: string
  regionId?: string
  groupId?: string
  rowId?: string
  variableId?: string
  /** Zone category (a required one the measurements have no zone of). */
  categoryId?: string
  /** The measurements concerned (to select them). */
  lineIds?: string[]
  /** What failed in a formula: the field and the error. */
  field?: 'qty' | 'rate' | 'group' | 'variable'
  error?: FormulaError
  detail?: string
}

const ORDER: CheckSeverity[] = ['error', 'warning', 'info']

/** How many errors and warnings there are (notes are not counted): the badge of the Check tab, the Excel report. */
export function checkCounts(issues: readonly CheckIssue[]): { errors: number; warnings: number } {
  return { errors: issues.filter(i => i.severity === 'error').length, warnings: issues.filter(i => i.severity === 'warning').length }
}

/** Everything to look at in a project. `missingDrawingIds` — drawings whose file this browser does not have. */
export function projectChecks(p: Project, opts: { missingDrawingIds?: ReadonlySet<string> } = {}): CheckIssue[] {
  const out: CheckIssue[] = []
  const add = (i: Omit<CheckIssue, 'severity'>) => out.push({ ...i, severity: CHECK_SEVERITY[i.kind] })
  const counts = new Set(p.groups.filter(g => g.kind === 'count').map(g => g.id))

  // sheets measured by a scale nobody checked (counts and manual values do not depend on it)
  const sheets = new Map<string, { drawingId: string; layoutId: string; layoutName: string; lineIds: string[] }>()
  for (const l of p.lines) {
    if (l.method === 'manual' || counts.has(l.groupId)) continue
    const k = `${l.drawingId}|${l.layoutId}`
    const s = sheets.get(k) ?? { drawingId: l.drawingId, layoutId: l.layoutId, layoutName: l.layoutName, lineIds: [] }
    s.lineIds.push(l.id)
    sheets.set(k, s)
  }
  for (const s of sheets.values()) if (!sheetScaleStatus(p, s.drawingId, s.layoutId).ok) add({ kind: 'scaleUnchecked', ...s })

  // measurements in regions not to scale, per region
  const nts = new Map<string, string[]>()
  // lists grow in place: tens of thousands of measurements after a revision must not be copied each time
  const push = (m: Map<string, string[]>, k: string, id: string) => {
    const list = m.get(k)
    if (list) list.push(id)
    else m.set(k, [id])
  }
  for (const l of linesNotToScale(p)) push(nts, l.scaleRegionId ?? '', l.id)
  for (const [regionId, lineIds] of nts) {
    const l = p.lines.find(x => x.id === lineIds[0])!
    add({ kind: 'notToScale', regionId, drawingId: l.drawingId, layoutId: l.layoutId, layoutName: l.layoutName, lineIds })
  }

  // not accepted after a revision, per drawing: broken ones apart
  for (const kind of ['invalid', 'pending'] as const) {
    const by = new Map<string, string[]>()
    for (const l of p.lines) {
      if (!l.review || (kind === 'invalid') !== (l.review === 'invalid')) continue
      push(by, l.drawingId, l.id)
    }
    for (const [drawingId, lineIds] of by) add({ kind, drawingId, lineIds })
  }

  // without a zone of a required category (made required after they were measured, or imported), per category
  for (const c of p.zoneCategories) {
    if (!c.required) continue
    const zones = new Set(c.zones.map(z => z.id))
    const lineIds = p.lines.filter(l => !zones.has(l.zones[c.id])).map(l => l.id)
    if (lineIds.length) add({ kind: 'missingZone', categoryId: c.id, lineIds })
  }

  // left out of the totals by the user, per drawing: kept on purpose, but easy to forget
  const excluded = new Map<string, string[]>()
  for (const l of p.lines) if (l.excluded) push(excluded, l.drawingId, l.id)
  for (const [drawingId, lineIds] of excluded) add({ kind: 'excluded', drawingId, lineIds })

  // measurements of drawings missing in this browser
  if (opts.missingDrawingIds?.size)
    for (const d of p.drawings) {
      if (!opts.missingDrawingIds.has(d.id)) continue
      const lineIds = p.lines.filter(l => l.drawingId === d.id).map(l => l.id)
      if (lineIds.length) add({ kind: 'missingDrawing', drawingId: d.id, lineIds })
    }

  // formulas: variables, groups, workbook rows
  const calc = calcFor(p)
  for (const v of p.variables ?? []) {
    const r = calc.variableResult(v)
    if (r.error) add({ kind: 'formula', field: 'variable', variableId: v.id, error: r.error.error, detail: r.error.detail })
  }
  for (const g of p.groups) {
    if (!g.formula) continue
    const r = calc.groupResult(g)
    if (r.error) add({ kind: 'formula', field: 'group', groupId: g.id, error: r.error.error, detail: r.error.detail })
  }
  const rows = calc.rows()
  // a priced bill (some item has a rate): an item with a quantity and no rate has no amount
  const priced = [...rows.values()].some(r => !r.heading && r.rate !== undefined)
  for (const { row } of rowTree(p.workbook ?? [])) {
    const r = rows.get(row.id)
    if (!r || r.heading) continue
    if (r.qtyError) add({ kind: 'formula', field: 'qty', rowId: row.id, error: r.qtyError.error, detail: r.qtyError.detail })
    if (r.rateError) add({ kind: 'formula', field: 'rate', rowId: row.id, error: r.rateError.error, detail: r.rateError.detail })
    if (r.mixedUnits) add({ kind: 'mixedUnits', rowId: row.id })
    if (priced && r.qty !== undefined && r.rate === undefined && !r.rateError) add({ kind: 'noRate', rowId: row.id })
    if (!r.qtyError && (r.qty === undefined || (row.groupIds?.length && !row.qty && r.measured?.n === 0))) add({ kind: 'emptyRow', rowId: row.id })
  }

  // groups: empty ones; with a workbook, those whose quantity no row takes
  const used = new Set<string>()
  if (p.workbook?.length) {
    for (const r of p.workbook) for (const id of r.groupIds ?? []) used.add(id)
    // groups named in formulas ({Walls}) are used too
    const named = new Set<string>()
    for (const f of [...p.workbook.flatMap(r => [r.qty, r.rate]), ...(p.variables ?? []).map(v => v.expr), ...p.groups.map(g => g.formula?.expr)]) if (f) for (const n of formulaRefs(f).groups) named.add(n.trim().toLowerCase())
    for (const g of p.groups) if (groupNamesForFormulas(g).some(n => named.has(n))) used.add(g.id)
  }
  const withLines = new Set(p.lines.map(l => l.groupId))
  for (const g of p.groups) {
    if (!withLines.has(g.id)) add({ kind: 'emptyGroup', groupId: g.id })
    else if (p.workbook?.length && !used.has(g.id)) add({ kind: 'unlinkedGroup', groupId: g.id })
  }
  return out.sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity))
}
