// The workbook: headings and items whose quantities come from measurement groups (with a zone filter), formulas
// and project variables; rates and amounts. Everything is computed from the project on demand — nothing here is
// stored, so a new measurement, a scale or a multiplier changes the workbook by itself. Pure: no DOM, no engine.
import { t } from '../i18n'
import { type DimensionGroup, type Folder, isCounted, type Project, type Variable, type WorkbookRow } from './model'
import { CONTEXT_NAMES, type ContextName, evaluate, type FormulaEnv, type FormulaError, FormulaFail } from './formula'
import { type DerivedKind, derivedOf } from './derived'
import { factorOf } from './multiplier'
import { matchesZones, type ZoneFilter } from './project'
import { groupName, groupNamesForFormulas } from './names'
import { buildTree, folderPathText, type TreeNode } from './tree'

/** Deepest nesting of workbook rows, and most rows. */
export const MAX_ROW_DEPTH = 8
export const MAX_ROWS = 5000
/** A row's description may have several lines (a specification); this many characters at most. */
export const MAX_DESCRIPTION = 2000

/** A description as kept: line breaks as \n, no spaces at line ends, at most one empty line in a row, trimmed. */
export function cleanDescription(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_DESCRIPTION)
}

/** The first line of a description: where a row is named in one line (messages, lists). */
export function firstLine(s: string): string {
  const i = s.indexOf('\n')
  return i < 0 ? s : `${s.slice(0, i).trimEnd()} …`
}

/** What the measurements of groups add up to (accepted ones, multipliers applied, through the zone filter). */
export interface Measured {
  qty: number
  /** Measurements counted. */
  n: number
  derived: Partial<Record<DerivedKind, number>>
}

export interface CalcError {
  error: FormulaError
  detail?: string
}

export interface RowResult {
  /** A row with sub-lines: its amount is theirs, it has no quantity of its own. */
  heading: boolean
  qty?: number
  rate?: number
  amount?: number
  /** Unit shown: the row's own, else that of its groups (when they agree). */
  unit?: string
  /** Its groups do not share one unit: their quantities should not be added. */
  mixedUnits?: boolean
  qtyError?: CalcError
  rateError?: CalcError
  /** Of the linked groups (for the quantity formula's `qty`, `n`, derived names). */
  measured?: Measured
}

const zoneKey = (z: ZoneFilter | undefined) => (z && Object.keys(z).length ? JSON.stringify(Object.entries(z).sort()) : '')

/** The unit of a group's quantity: its formula's, else that of its kind. */
export function groupUnit(g: Pick<DimensionGroup, 'kind' | 'formula'>): string {
  return g.formula?.unit?.trim() || t(`unit.${g.kind}`)
}

/**
 * Calculation over one state of a project. Caches what it computed (the project is immutable: make a new one
 * after a change). Cycles between variables and group formulas are found and reported, not followed.
 */
export class Calc {
  private readonly q: ReturnType<typeof factorOf>
  private readonly varsByName: Map<string, Variable>
  private readonly groupsByName = new Map<string, DimensionGroup[]>()
  private readonly groupById: Map<string, DimensionGroup>
  private readonly cache = new Map<string, number | FormulaFail>()
  private readonly measuredCache = new Map<string, Measured>()
  private readonly visiting = new Set<string>()
  private rowCache: Map<string, RowResult> | undefined

  constructor(readonly p: Project) {
    this.q = factorOf(p)
    this.varsByName = new Map((p.variables ?? []).map(v => [v.name.toLowerCase(), v]))
    this.groupById = new Map(p.groups.map(g => [g.id, g]))
    for (const g of p.groups) {
      // by its name in any language: a formula keeps its meaning when the interface language changes
      for (const name of groupNamesForFormulas(g)) {
        const list = this.groupsByName.get(name) ?? []
        list.push(g)
        this.groupsByName.set(name, list)
      }
    }
  }

  /** Measured total of groups through a zone filter. */
  measured(groupIds: readonly string[], zones: ZoneFilter = {}): Measured {
    const key = `${groupIds.join(',')}|${zoneKey(zones)}`
    const known = this.measuredCache.get(key)
    if (known) return known
    const ids = new Set(groupIds)
    const out: Measured = { qty: 0, n: 0, derived: {} }
    for (const l of this.p.lines) {
      if (!ids.has(l.groupId) || !isCounted(l) || !matchesZones(l, zones)) continue
      const f = this.q(l)
      out.qty += l.value * f
      out.n++
      const d = derivedOf(this.p, l, this.groupById.get(l.groupId))
      for (const [k, v] of Object.entries(d) as [DerivedKind, number][]) out.derived[k] = (out.derived[k] ?? 0) + v * f
    }
    this.measuredCache.set(key, out)
    return out
  }

  /** A value computed once per state; a formula that comes back to itself is a cycle. Throws `FormulaFail`. */
  private memo(key: string, label: string, fn: () => number): number {
    const known = this.cache.get(key)
    if (known instanceof FormulaFail) throw known
    if (known !== undefined) return known
    if (this.visiting.has(key)) throw new FormulaFail('cycle', label)
    this.visiting.add(key)
    try {
      const v = fn()
      this.cache.set(key, v)
      return v
    } catch (e) {
      if (e instanceof FormulaFail) this.cache.set(key, e)
      throw e
    } finally {
      this.visiting.delete(key)
    }
  }

  /** What a formula sees: the place names of `m` (when given), variables, groups through `zones`. */
  env(zones: ZoneFilter = {}, m?: Measured): FormulaEnv {
    return {
      name: name => {
        const k = name.toLowerCase()
        if (m) {
          const ctx = CONTEXT_NAMES.find(c => c.toLowerCase() === k) as ContextName | undefined
          if (ctx === 'qty') return m.qty
          if (ctx === 'n') return m.n
          if (ctx) return m.derived[ctx as DerivedKind] ?? 0
        }
        return this.variable(name)
      },
      group: name => {
        const list = this.groupsByName.get(name.trim().toLowerCase())
        if (!list?.length) return undefined
        if (new Set(list.map(g => g.id)).size > 1) throw new FormulaFail('group', `${name} ×${list.length}`)
        return this.groupQty(list[0], zones)
      }
    }
  }

  /** The value of a variable (undefined — no such variable). Throws `FormulaFail` for an error in it. */
  variable(name: string): number | undefined {
    const v = this.varsByName.get(name.toLowerCase())
    if (!v) return undefined
    return this.memo(`v:${v.name.toLowerCase()}`, v.name, () => evaluate(v.expr, this.env()))
  }

  variableResult(v: Variable): { value?: number; error?: CalcError } {
    try {
      return { value: this.variable(v.name) }
    } catch (e) {
      return { error: failOf(e) }
    }
  }

  /** A group's quantity through a zone filter: its formula of its measured total, else that total. Throws `FormulaFail`. */
  groupQty(g: DimensionGroup, zones: ZoneFilter = {}): number {
    if (!g.formula?.expr.trim()) return this.measured([g.id], zones).qty
    return this.memo(`g:${g.id}|${zoneKey(zones)}`, groupName(g), () => evaluate(g.formula!.expr, this.env(zones, this.measured([g.id], zones))))
  }

  groupResult(g: DimensionGroup, zones: ZoneFilter = {}): { value?: number; error?: CalcError } {
    try {
      return { value: this.groupQty(g, zones) }
    } catch (e) {
      return { error: failOf(e) }
    }
  }

  /** The result of every workbook row (headings sum their sub-lines). */
  rows(): Map<string, RowResult> {
    if (this.rowCache) return this.rowCache
    const rows = this.p.workbook ?? []
    const kids = childrenOf(rows)
    const out = new Map<string, RowResult>()
    const visit = (r: WorkbookRow, depth: number): RowResult => {
      const children = kids.get(r.id) ?? []
      if (children.length && depth < MAX_ROW_DEPTH) {
        let amount: number | undefined
        for (const c of children) {
          const a = visit(c, depth + 1).amount
          if (a !== undefined) amount = (amount ?? 0) + a
        }
        const res: RowResult = { heading: true, amount, unit: r.unit }
        out.set(r.id, res)
        return res
      }
      const res = this.item(r)
      out.set(r.id, res)
      return res
    }
    for (const r of kids.get('') ?? []) visit(r, 1)
    this.rowCache = out
    return out
  }

  private item(r: WorkbookRow): RowResult {
    const groups = (r.groupIds ?? []).map(id => this.groupById.get(id)).filter((g): g is DimensionGroup => !!g)
    const zones = r.zones ?? {}
    const res: RowResult = { heading: false }
    let m: Measured | undefined
    if (groups.length) {
      const raw = this.measured(groups.map(g => g.id), zones)
      m = { ...raw, qty: 0 }
      try {
        for (const g of groups) m.qty += this.groupQty(g, zones)
      } catch (e) {
        res.qtyError = failOf(e)
      }
      res.measured = m
      const units = new Set(groups.map(groupUnit))
      if (units.size > 1) res.mixedUnits = true
      res.unit = r.unit?.trim() || (units.size === 1 ? [...units][0] : undefined)
    } else res.unit = r.unit?.trim() || undefined
    if (!res.qtyError) {
      if (r.qty?.trim()) {
        try {
          res.qty = evaluate(r.qty, this.env(zones, m ?? { qty: 0, n: 0, derived: {} }))
        } catch (e) {
          res.qtyError = failOf(e)
        }
      } else if (m) res.qty = m.qty
    }
    if (r.rate?.trim()) {
      try {
        res.rate = evaluate(r.rate, this.env(zones, m))
      } catch (e) {
        res.rateError = failOf(e)
      }
    }
    if (res.qty !== undefined && res.rate !== undefined) res.amount = res.qty * res.rate
    return res
  }

  /** Sum of the amounts of the top-level rows. */
  total(): number | undefined {
    const rows = this.rows()
    let s: number | undefined
    for (const r of this.p.workbook ?? []) {
      if (r.parentId && rows.has(r.parentId)) continue
      const a = rows.get(r.id)?.amount
      if (a !== undefined) s = (s ?? 0) + a
    }
    return s
  }
}

function failOf(e: unknown): CalcError {
  if (e instanceof FormulaFail) return { error: e.error, detail: e.detail }
  throw e
}

/** Rows by parent id ('' — the top level), in list order. A row whose parent is unknown is at the top level. */
export function childrenOf(rows: readonly WorkbookRow[]): Map<string, WorkbookRow[]> {
  const ids = new Set(rows.map(r => r.id))
  const out = new Map<string, WorkbookRow[]>()
  for (const r of rows) {
    const k = r.parentId && ids.has(r.parentId) ? r.parentId : ''
    const list = out.get(k) ?? []
    list.push(r)
    out.set(k, list)
  }
  return out
}

/**
 * Rows in tree order (each followed by its sub-lines), with their depth (1 — top level). Unknown parents become
 * the top level; cycles and rows deeper than `MAX_ROW_DEPTH` are cut loose to the top level.
 */
export function rowTree(rows: readonly WorkbookRow[]): { row: WorkbookRow; depth: number }[] {
  const kids = childrenOf(rows)
  const out: { row: WorkbookRow; depth: number }[] = []
  const seen = new Set<string>()
  const walk = (r: WorkbookRow, depth: number) => {
    if (seen.has(r.id)) return
    seen.add(r.id)
    out.push({ row: r, depth })
    if (depth < MAX_ROW_DEPTH) for (const c of kids.get(r.id) ?? []) walk(c, depth + 1)
  }
  for (const r of kids.get('') ?? []) walk(r, 1)
  // rows on a cycle (A under B under A) were never reached from the top
  for (const r of rows) if (!seen.has(r.id)) walk(r, 1)
  return out
}

/**
 * The list in tree order with consistent parents (what the store keeps): a row cut loose by `rowTree` loses its
 * parent. Returns the same rows (objects) where nothing changes.
 */
export function normalizeRows(rows: readonly WorkbookRow[]): WorkbookRow[] {
  const tree = rowTree(rows)
  const parentAt = new Map<number, string>()
  return tree.map(({ row, depth }) => {
    parentAt.set(depth, row.id)
    const parent = depth > 1 ? parentAt.get(depth - 1) : undefined
    if ((row.parentId ?? undefined) === parent) return row
    const { parentId: _p, ...rest } = row
    return parent ? { ...rest, parentId: parent } : rest
  })
}

/** The row and all its sub-lines (ids). */
export function rowSubtree(rows: readonly WorkbookRow[], id: string): Set<string> {
  const out = new Set([id])
  let grew = true
  while (grew) {
    grew = false
    for (const r of rows)
      if (r.parentId && out.has(r.parentId) && !out.has(r.id)) {
        out.add(r.id)
        grew = true
      }
  }
  return out
}

/** Depth of a row (1 — top level). */
export function rowDepth(rows: readonly WorkbookRow[], id: string): number {
  const byId = new Map(rows.map(r => [r.id, r]))
  let d = 0
  let cur = byId.get(id)
  const seen = new Set<string>()
  while (cur && !seen.has(cur.id) && d <= MAX_ROW_DEPTH) {
    seen.add(cur.id)
    d++
    cur = cur.parentId ? byId.get(cur.parentId) : undefined
  }
  return d
}

/**
 * Rows for the groups no row takes yet, in two levels: a heading per top-level group folder (a heading with the
 * same description is used again) with an item per group of the folder (groups of its sub-folders too, their
 * path in the description), and an item per group at the root. Codes go on from the rows there are.
 */
export function rowsFromGroups(p: Project, newId: () => string): WorkbookRow[] {
  const rows = p.workbook ?? []
  const linked = new Set(rows.flatMap(r => r.groupIds ?? []))
  const kids = childrenOf(rows)
  const top = kids.get('') ?? []
  const out: WorkbookRow[] = []
  let topN = top.length
  const item = (g: DimensionGroup, parent: WorkbookRow | undefined, code: string | undefined, path: string): WorkbookRow => ({
    id: newId(),
    ...(parent ? { parentId: parent.id } : {}),
    ...(code ? { code } : {}),
    description: path ? `${path} \\ ${groupName(g)}` : groupName(g),
    groupIds: [g.id]
  })
  const tree = buildTree<DimensionGroup>(p.groupFolders, p.groups, g => g.parentId)
  const groupsUnder = (node: TreeNode<DimensionGroup>, folders: Folder[]): { g: DimensionGroup; path: string }[] => {
    const res: { g: DimensionGroup; path: string }[] = []
    const walk = (n: TreeNode<DimensionGroup>) => {
      if (n.item) {
        if (!linked.has(n.item.id)) res.push({ g: n.item, path: n.item.parentId && n.item.parentId !== node.folder?.id ? subPath(folders, node.folder!.id, n.item.parentId) : '' })
        return
      }
      n.children.forEach(walk)
    }
    node.children.forEach(walk)
    return res
  }
  for (const node of tree) {
    if (node.item) {
      if (linked.has(node.item.id)) continue
      out.push(item(node.item, undefined, String(++topN), ''))
      continue
    }
    const groups = groupsUnder(node, p.groupFolders)
    if (!groups.length) continue
    const name = node.folder!.name
    let heading = top.find(r => !r.groupIds?.length && r.description.trim().toLowerCase() === name.trim().toLowerCase())
    if (!heading) {
      heading = { id: newId(), code: String(++topN), description: name }
      out.push(heading)
    }
    let k = (kids.get(heading.id) ?? []).length
    for (const { g, path } of groups) out.push(item(g, heading, heading.code ? `${heading.code}.${++k}` : String(++k), path))
  }
  return out
}

/** "B \ C": the folders from below `from` down to `to`. */
function subPath(folders: readonly Folder[], from: string, to: string): string {
  const full = folderPathText(folders, to)
  const head = folderPathText(folders, from)
  return full.startsWith(head + ' \\ ') ? full.slice(head.length + 3) : full
}

const calcs = new WeakMap<object, Calc>()
/** The calculation of a project state, shared by everything that shows it (a state is immutable). */
export function calcFor(p: Project): Calc {
  let c = calcs.get(p)
  if (!c) calcs.set(p, (c = new Calc(p)))
  return c
}
