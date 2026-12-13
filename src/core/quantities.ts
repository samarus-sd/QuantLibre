// Quantities of a project for other programs (format `quantlibre-quantities`, described by
// docs/format/quantities.schema.json): what the project file only implies — every measurement's quantity with
// all its multipliers, the totals of the groups that count (accepted measurements), group formulas and the
// workbook — computed once, with stable ids. Language-neutral: kinds and units as codes, names as typed.
import { statusName, statusOf } from './lineStatus'
import { GROUP_KIND_LIST, type GroupKind, isCounted, isPending, type Project } from './model'
import { factorOf } from './multiplier'
import { DERIVED_KINDS, type DerivedKind } from './derived'
import { Calc, groupUnit, rowTree } from './workbook'
import { folderPathText } from './tree'
import { drawingTitle } from './names'

export const QUANTITIES_FORMAT = 'quantlibre-quantities'
export const QUANTITIES_VERSION = 1

/** Unit codes of the group kinds. */
export const KIND_UNIT: Record<GroupKind, string> = { count: 'pcs', length: 'm', area: 'm2', volume: 'm3' }

const r6 = (v: number) => Math.round(v * 1e6) / 1e6

export interface QuantitiesDoc {
  format: typeof QUANTITIES_FORMAT
  version: typeof QUANTITIES_VERSION
  generatedAt: string
  generator: string
  project: { id: string; name: string; schema: number; rev: number; currency?: string }
  groups: {
    id: string
    name: string
    folder: string
    kind: GroupKind
    unit: string
    lines: number
    total: number
    manual: number
    pending: number
    /** Left out of the totals by the user; absent when none is. */
    excluded?: number
    derived: Partial<Record<DerivedKind, number>>
    formula?: { expr: string; unit?: string; value?: number; error?: string }
  }[]
  workbook: {
    id: string
    parentId?: string
    level: number
    code?: string
    description: string
    unit?: string
    heading: boolean
    groupIds: string[]
    quantity?: number
    rate?: number
    amount?: number
    error?: string
  }[]
  workbookTotal?: number
  lines: {
    id: string
    groupId: string
    drawingId: string
    drawing: string
    sheet: string
    method: string
    value: number
    multiplier: number
    quantity: number
    counted: boolean
    excluded?: true
    review?: string
    /** Check status: its id and name. */
    status: { id: string; name: string }
    zones: Record<string, string>
    note?: string
  }[]
  drawings: { id: string; name: string; file: string; revision?: string }[]
  zoneCategories: { id: string; name: string; zones: { id: string; name: string }[] }[]
  variables: { name: string; expr: string; unit?: string; value?: number; error?: string }[]
}

/** The computed quantities of a project. */
export function quantitiesDoc(p: Project, generator: string, now = new Date()): QuantitiesDoc {
  const f = factorOf(p)
  const calc = new Calc(p)
  const rows = calc.rows()
  return {
    format: QUANTITIES_FORMAT,
    version: QUANTITIES_VERSION,
    generatedAt: now.toISOString(),
    generator,
    project: { id: p.id, name: p.name, schema: p.schema, rev: p.rev ?? 0, ...(p.currency ? { currency: p.currency } : {}) },
    groups: p.groups.map(g => {
      const lines = p.lines.filter(l => l.groupId === g.id)
      const sum = (pred: (l: (typeof lines)[number]) => boolean) => r6(lines.filter(pred).reduce((a, l) => a + l.value * f(l), 0))
      const m = calc.measured([g.id])
      const derived: Partial<Record<DerivedKind, number>> = {}
      for (const k of DERIVED_KINDS) if (m.derived[k] !== undefined) derived[k] = r6(m.derived[k]!)
      const fr = g.formula ? calc.groupResult(g) : undefined
      return {
        id: g.id,
        name: g.name,
        folder: folderPathText(p.groupFolders, g.parentId),
        kind: g.kind,
        unit: KIND_UNIT[g.kind],
        lines: lines.length,
        total: sum(isCounted),
        manual: sum(l => isCounted(l) && l.method === 'manual'),
        pending: sum(isPending),
        ...(lines.some(l => l.excluded) ? { excluded: sum(l => !!l.excluded) } : {}),
        derived,
        ...(g.formula
          ? { formula: { expr: g.formula.expr, ...(g.formula.unit ? { unit: groupUnit(g) } : {}), ...(fr?.value !== undefined ? { value: r6(fr.value) } : {}), ...(fr?.error ? { error: fr.error.error } : {}) } }
          : {})
      }
    }),
    workbook: rowTree(p.workbook ?? []).map(({ row, depth }) => {
      const r = rows.get(row.id)!
      const err = r.qtyError ?? r.rateError
      return {
        id: row.id,
        ...(row.parentId ? { parentId: row.parentId } : {}),
        level: depth,
        ...(row.code ? { code: row.code } : {}),
        description: row.description,
        ...(r.unit ? { unit: r.unit } : {}),
        heading: r.heading,
        groupIds: row.groupIds ?? [],
        ...(r.qty !== undefined ? { quantity: r6(r.qty) } : {}),
        ...(r.rate !== undefined ? { rate: r6(r.rate) } : {}),
        ...(r.amount !== undefined ? { amount: r6(r.amount) } : {}),
        ...(err ? { error: err.error } : {})
      }
    }),
    ...(p.workbook?.length && calc.total() !== undefined ? { workbookTotal: r6(calc.total()!) } : {}),
    lines: p.lines.map(l => {
      const d = p.drawings.find(x => x.id === l.drawingId)
      return {
        id: l.id,
        groupId: l.groupId,
        drawingId: l.drawingId,
        drawing: d ? drawingTitle(d) : '',
        sheet: l.layoutName,
        method: l.method,
        value: r6(l.value),
        multiplier: f(l),
        quantity: r6(l.value * f(l)),
        counted: isCounted(l),
        ...(l.excluded ? { excluded: true } : {}),
        ...(l.review ? { review: l.review } : {}),
        status: (st => ({ id: st.id, name: statusName(st) }))(statusOf(p, l)),
        zones: { ...l.zones },
        ...(l.note ? { note: l.note } : {})
      }
    }),
    drawings: p.drawings.map(d => ({ id: d.id, name: drawingTitle(d), file: d.name, ...(d.revisions?.length ? { revision: d.revisions.find(r => r.id === d.currentRevisionId)?.label ?? d.revisions.at(-1)!.label } : {}) })),
    zoneCategories: p.zoneCategories.map(c => ({ id: c.id, name: c.name, zones: c.zones.map(z => ({ id: z.id, name: z.name })) })),
    variables: (p.variables ?? []).map(v => {
      const r = calc.variableResult(v)
      return { name: v.name, expr: v.expr, ...(v.unit ? { unit: v.unit } : {}), ...(r.value !== undefined ? { value: r6(r.value) } : {}), ...(r.error ? { error: r.error.error } : {}) }
    })
  }
}

export function quantitiesJson(p: Project, generator: string): string {
  return JSON.stringify(quantitiesDoc(p, generator), null, 1)
}

/**
 * Totals of a folder of groups, one per unit (kind), in the order of `GROUP_KIND_LIST`: the groups in it and
 * in its sub-folders added up. A folder of one kind has one total; areas and lengths are never added together.
 */
export function folderKindTotals(
  groups: readonly { id: string; kind: GroupKind }[],
  totals: ReadonlyMap<string, number>
): { kind: GroupKind; total: number; groups: number }[] {
  const by = new Map<GroupKind, { total: number; groups: number }>()
  for (const g of groups) {
    const x = by.get(g.kind) ?? { total: 0, groups: 0 }
    x.total += totals.get(g.id) ?? 0
    x.groups++
    by.set(g.kind, x)
  }
  return GROUP_KIND_LIST.filter(k => by.has(k)).map(k => ({ kind: k, ...by.get(k)! }))
}
