// The project as an Excel file, one report at a time, each for its reader:
// - the workbook: the bill as it is priced (or only quantities, to be priced by others), headings summed by Excel;
// - quantities by groups: the groups in their folders with what they give, optionally by zones;
// - measurements: one row per measurement to check the quantities (with the revision of its drawing and its ID, to
//   find it in the app), with how and by whom when asked.
// Each report is a snapshot: the project name and when it was made are on top of its sheet.
// Columns with nothing in them are left out. Drawings and variables are extra sheets on request.
// Numbers stay numbers (formatted by the cell style), headers are in the interface language. Pure: no DOM.
import { statusName, statusOf, usesStatuses } from './lineStatus'
import { intlLocale, t } from '../i18n'
import { type DimensionGroup, isCounted, isPending, type MeasureLine, type Project } from './model'
import { drawingTitle, groupName, lineStateText, projectName, scaleRegionName, zoneCategoryName } from './names'
import { buildTree, folderPathText, type TreeNode } from './tree'
import { factorOf } from './multiplier'
import { roundQty } from './units'
import { manualText } from './manualInput'
import { DERIVED_KINDS, DERIVED_UNIT, derivedOf, lineHeight, lineWidth } from './derived'
import { calcFor, groupUnit, rowTree } from './workbook'
import { formulaErrorText, NO_ZONE } from './project'
import { buildXlsx, XS, type XSheet, type XValue } from './xlsx'

const r6 = (v: number) => Math.round(v * 1e6) / 1e6

export type ReportKind = 'workbook' | 'groups' | 'lines'
export const REPORT_KINDS: ReportKind[] = ['workbook', 'groups', 'lines']

export interface ReportOptions {
  kind: ReportKind
  /** Workbook: the levels shown, 0 — all of them. */
  levels: number
  /** Workbook: rates and amounts; without them it is a bill of quantities for others to price. */
  prices: boolean
  /** Workbook: where each quantity comes from (groups, formula). */
  source: boolean
  /** Workbook: the rows' notes. */
  notes: boolean
  /** Groups: a column per zone of this category. */
  zoneCategoryId?: string
  /** Groups: what was measured in detail (measurements, manual and not accepted parts, heights, derived, formulas). */
  details: boolean
  /** Measurements: how each one was measured (method, input, multiplier, revision, scale region, derived). */
  how: boolean
  /** Measurements: who made and changed it, when. */
  who: boolean
  /** Extra sheets. */
  drawings: boolean
  variables: boolean
}

export const REPORT_DEFAULTS: ReportOptions = { kind: 'workbook', levels: 0, prices: true, source: false, notes: false, details: false, how: false, who: false, drawings: false, variables: false }

/** Options read back from storage: anything unknown falls back to the default. */
export function reportOptions(raw: unknown): ReportOptions {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const bool = (k: keyof ReportOptions) => (typeof o[k] === 'boolean' ? (o[k] as boolean) : (REPORT_DEFAULTS[k] as boolean))
  return {
    kind: REPORT_KINDS.includes(o.kind as ReportKind) ? (o.kind as ReportKind) : REPORT_DEFAULTS.kind,
    levels: typeof o.levels === 'number' && Number.isInteger(o.levels) && o.levels >= 0 && o.levels <= 8 ? o.levels : 0,
    prices: bool('prices'),
    source: bool('source'),
    notes: bool('notes'),
    zoneCategoryId: typeof o.zoneCategoryId === 'string' && o.zoneCategoryId ? o.zoneCategoryId.slice(0, 100) : undefined,
    details: bool('details'),
    how: bool('how'),
    who: bool('who'),
    drawings: bool('drawings'),
    variables: bool('variables')
  }
}

const isEmpty = (c: XValue) => c === null || c === undefined || c === '' || (typeof c === 'object' && (c.v === null || c.v === '') && !c.f)

/** A table with a header: the columns not in `keep` that have nothing below the header are left out. */
function table(head: string[], rows: XValue[][], widths: number[], keep: number[]): { rows: XValue[][]; cols: number[] } {
  const used = head.map((_, i) => keep.includes(i) || rows.some(r => !isEmpty(r[i])))
  const pick = <T>(xs: T[]) => xs.filter((_, i) => used[i])
  return { rows: [pick(head).map(v => ({ v, s: XS.header })), ...rows.map(pick)], cols: pick(widths) }
}

/** The groups in the order of their tree: folders (by name) first, each with its depth. */
function groupsInTree(p: Project): { folder?: string; group?: DimensionGroup; depth: number }[] {
  const out: { folder?: string; group?: DimensionGroup; depth: number }[] = []
  const walk = (nodes: TreeNode<DimensionGroup>[], depth: number) => {
    for (const n of nodes) {
      if (n.folder) {
        out.push({ folder: n.folder.name, depth })
        walk(n.children, depth + 1)
      } else if (n.item) out.push({ group: n.item, depth })
    }
  }
  walk(buildTree(p.groupFolders ?? [], p.groups, g => g.parentId), 0)
  return out
}

/** The sheets of a report. */
export function reportSheets(p: Project, opts: ReportOptions = REPORT_DEFAULTS, now = new Date()): XSheet[] {
  const kind = opts.kind === 'workbook' && !p.workbook?.length ? 'groups' : opts.kind
  const title = (): XValue[][] => [[{ v: projectName(p), s: XS.title }], [{ v: t('xlsx.generated', { date: now.toLocaleString(intlLocale()) }), s: XS.muted }], []]
  const sheets: XSheet[] = [kind === 'workbook' ? workbookSheet(p, opts, title()) : kind === 'groups' ? groupsSheet(p, opts, title()) : linesSheet(p, opts, title())]
  if (opts.drawings && p.drawings.length) sheets.push(drawingsSheet(p))
  if (opts.variables && p.variables?.length) sheets.push(variablesSheet(p))
  return sheets
}

// ---------------------------------------------------------------- workbook
function workbookSheet(p: Project, o: ReportOptions, out: XValue[][]): XSheet {
  const calc = calcFor(p)
  const res = calc.rows()
  const cur = p.currency ? `, ${p.currency}` : ''
  const tree = rowTree(p.workbook ?? []).filter(x => !o.levels || x.depth <= o.levels)
  // columns: code, description, quantity, unit, [rate, amount], [source], [note]
  const head = [t('wb.col.code'), t('wb.col.description'), t('wb.col.qty'), t('wb.col.unit')]
  const widths = [10, 56, 14, 8]
  if (o.prices) head.push(`${t('wb.col.rate')}${cur}`, `${t('wb.col.amount')}${cur}`), widths.push(12, 16)
  if (o.source) head.push(t('wb.col.source')), widths.push(36)
  if (o.notes) head.push(t('col.note')), widths.push(30)
  out.push(head.map(v => ({ v, s: XS.header })))
  // sums by SUBTOTAL over a range: short whatever the number of rows (a formula holds at most 8192 characters), and
  // a SUBTOTAL leaves out the SUBTOTALs inside its range, so every item is counted once — in its heading and the total
  const first = out.length + 1
  const last = first + tree.length - 1
  const sum = (from: number, to: number) => `SUBTOTAL(9,F${from}:F${to})`
  for (let i = 0; i < tree.length; i++) {
    const { row, depth } = tree[i]
    const n = first + i
    const r = res.get(row.id)!
    const indent = '    '.repeat(depth - 1)
    // a description of several lines: every line indented, the cell wraps
    const desc = indent + row.description.replace(/\n/g, `\n${indent}`)
    const multi = row.description.includes('\n')
    const err = r.qtyError ?? r.rateError
    const cells: XValue[] = []
    if (r.heading) {
      // the rows shown under it: the next ones deeper than it
      let end = i
      while (end + 1 < tree.length && tree[end + 1].depth > depth) end++
      cells.push({ v: row.code ?? '', s: XS.heading }, { v: desc, s: multi ? XS.headingWrap : XS.heading }, { v: null, s: XS.heading }, { v: row.unit ?? '', s: XS.heading })
      if (o.prices) {
        // the sub-rows shown are summed by Excel; a heading at the last level shown carries its amount
        const amount = r.amount ?? 0
        cells.push({ v: null, s: XS.heading }, end > i ? { v: amount, f: sum(n + 1, first + end), s: XS.headingNum2 } : r.amount !== undefined ? { v: amount, s: XS.headingNum2 } : { v: null, s: XS.heading })
      }
      if (o.source) cells.push({ v: '', s: XS.heading })
      if (o.notes) cells.push({ v: row.note ?? '', s: XS.heading })
      out.push(cells)
      continue
    }
    cells.push(row.code ?? '', multi ? { v: desc, s: XS.wrap } : desc, r.qty !== undefined ? { v: r6(r.qty), s: XS.num3 } : err ? { v: t('wb.error'), s: XS.muted } : null, r.unit ?? '')
    if (o.prices) cells.push(r.rate !== undefined ? { v: r6(r.rate), s: XS.num2 } : null, r.qty !== undefined && r.rate !== undefined ? { v: r.amount!, f: `C${n}*E${n}`, s: XS.num2 } : null)
    if (o.source) {
      const source = (row.groupIds ?? []).map(id => p.groups.find(g => g.id === id)).filter(Boolean).map(g => groupName(g!)).join('; ')
      cells.push(err ? `${source}${source ? ' — ' : ''}${formulaErrorText(err.error, err.detail)}` : [source, row.qty ? `= ${row.qty}` : ''].filter(Boolean).join(' '))
    }
    if (o.notes) cells.push(row.note ?? '')
    out.push(cells)
  }
  if (o.prices) {
    out.push([], [{ v: t('wb.total'), s: XS.bold }, null, null, null, null, { v: calc.total() ?? 0, f: tree.length ? sum(first, last) : undefined, s: XS.boldNum2 }])
  }
  return { name: t('xlsx.sheet.workbook'), rows: out, cols: widths, freeze: { rows: 4 } }
}

// ---------------------------------------------------------------- quantities by groups
function groupsSheet(p: Project, o: ReportOptions, out: XValue[][]): XSheet {
  const calc = calcFor(p)
  const q = factorOf(p)
  const rounds = p.rounding !== 'none'
  const cat = o.zoneCategoryId ? p.zoneCategories.find(c => c.id === o.zoneCategoryId) : undefined
  const zones = cat ? [...cat.zones.map(z => ({ id: z.id, name: z.name })), { id: NO_ZONE, name: t('zones.without') }] : []
  const derivedOfLine = o.details ? new Map(p.lines.map(l => [l.id, derivedOf(p, l, p.groups.find(g => g.id === l.groupId))])) : new Map()
  const head = [
    t('col.group'),
    t('wb.col.qty'),
    ...(rounds ? [t(p.rounding === 'cent' ? 'col.upCent' : 'col.up')] : []),
    t('col.unit'),
    ...zones.map(z => z.name),
    ...(o.details
      ? [
          t('xlsx.col.lines'),
          t('col.measured'),
          t('xlsx.col.measuredUnit'),
          t('xlsx.col.manual'),
          t('xlsx.col.pending'),
          t('xlsx.col.excluded'),
          t('col.height'),
          t('col.width'),
          ...DERIVED_KINDS.map(k => `${t(`derived.${k}`)}, ${t(`unit.${DERIVED_UNIT[k]}`)}`),
          t('xlsx.col.formula')
        ]
      : [])
  ]
  const widths = head.map((_, i) => (i === 0 ? 44 : 13))
  const rows: XValue[][] = []
  const width = head.length
  for (const it of groupsInTree(p)) {
    const indent = '    '.repeat(it.depth)
    if (it.folder !== undefined) {
      rows.push([{ v: indent + it.folder, s: XS.heading }, ...Array.from({ length: width - 1 }, () => ({ v: null, s: XS.heading }))])
      continue
    }
    const g = it.group!
    const lines = p.lines.filter(l => l.groupId === g.id)
    const ok = lines.filter(isCounted)
    const r = calc.groupResult(g)
    const qty: XValue = r.value !== undefined ? { v: r6(r.value), s: XS.exact } : r.error ? { v: formulaErrorText(r.error.error, r.error.detail), s: XS.muted } : null
    const row: XValue[] = [indent + groupName(g), qty]
    if (rounds) row.push(r.value !== undefined ? { v: roundQty(r.value, p.rounding) ?? null, s: p.rounding === 'cent' ? XS.num2 : XS.int } : null)
    row.push(groupUnit(g))
    for (const z of zones) {
      // a zone without measurements of the group stays empty, not 0
      const any = ok.some(l => (l.zones[cat!.id] ?? NO_ZONE) === z.id)
      const zr = any ? calc.groupResult(g, { [cat!.id]: [z.id] }) : undefined
      row.push(zr?.value !== undefined ? { v: r6(zr.value), s: XS.exact } : null)
    }
    if (o.details) {
      const sum = (ls: MeasureLine[]) => r6(ls.reduce((a, l) => a + l.value * q(l), 0))
      const manual = ok.filter(l => l.method === 'manual')
      const pend = lines.filter(isPending)
      const excl = lines.filter(l => l.excluded)
      row.push(
        { v: lines.length, s: XS.int },
        g.formula ? { v: sum(ok), s: XS.exact } : null,
        g.formula ? t(`unit.${g.kind}`) : '',
        manual.length ? { v: sum(manual), s: XS.exact } : null,
        pend.length ? { v: sum(pend), s: XS.exact } : null,
        excl.length ? { v: sum(excl), s: XS.exact } : null,
        g.height ?? null,
        g.width ?? null,
        ...DERIVED_KINDS.map(k => {
          const has = ok.filter(l => derivedOfLine.get(l.id)?.[k] !== undefined)
          return has.length ? { v: r6(has.reduce((a, l) => a + derivedOfLine.get(l.id)![k]! * q(l), 0)), s: XS.exact } : null
        }),
        g.formula?.expr ?? ''
      )
    }
    rows.push(row)
  }
  const tb = table(head, rows, widths, [0, 1, 2, 3].slice(0, rounds ? 4 : 3))
  out.push(...tb.rows)
  return { name: t('xlsx.sheet.groups'), rows: out, cols: tb.cols, freeze: { rows: 4, cols: 1 }, filterRow: 4 }
}

// ---------------------------------------------------------------- measurements
function linesSheet(p: Project, o: ReportOptions, out: XValue[][]): XSheet {
  const q = factorOf(p)
  const rounds = p.rounding !== 'none'
  const cats = p.zoneCategories
  const zoneOf = (catId: string, zoneId?: string) => {
    return cats.find(c => c.id === catId)?.zones.find(x => x.id === zoneId)?.name ?? ''
  }
  const revLabel = (l: MeasureLine) => {
    const revs = p.drawings.find(x => x.id === l.drawingId)?.revisions
    if (!revs?.length) return ''
    return revs.find(r => r.id === (l.revisionId ?? revs[0].id))?.label ?? ''
  }
  const head = [
    t('col.group'),
    t('col.drawing'),
    t('col.sheet'),
    ...cats.map(c => zoneCategoryName(c)),
    t('wb.col.qty'),
    ...(rounds ? [t(p.rounding === 'cent' ? 'col.upCent' : 'col.up')] : []),
    t('col.unit'),
    t('xlsx.col.revision'),
    t('col.status'),
    t('col.checkStatus'),
    t('col.note'),
    ...(o.how
      ? [
          t('col.method'),
          t('col.input'),
          t('col.measured'),
          t('col.factor'),
          t('xlsx.col.scaleRegion'),
          t('col.height'),
          t('col.width'),
          ...DERIVED_KINDS.map(k => `${t(`derived.${k}`)}, ${t(`unit.${DERIVED_UNIT[k]}`)}`)
        ]
      : []),
    ...(o.who ? [t('xlsx.col.created'), t('col.author'), t('col.updated'), t('xlsx.col.updatedBy')] : []),
    t('col.lineId')
  ]
  // approval statuses nobody uses: the column stays empty and is left out
  const withStatus = usesStatuses(p)
  const rows: XValue[][] = []
  for (const it of groupsInTree(p)) {
    const g = it.group
    if (!g) continue
    for (const l of p.lines.filter(x => x.groupId === g.id)) {
      const d = p.drawings.find(x => x.id === l.drawingId)
      const f = q(l)
      const qty = l.value * f
      const row: XValue[] = [groupName(g), d ? drawingTitle(d) : '', l.layoutName, ...cats.map(c => zoneOf(c.id, l.zones[c.id])), { v: r6(qty), s: XS.exact }]
      if (rounds) row.push({ v: roundQty(qty, p.rounding) ?? null, s: p.rounding === 'cent' ? XS.num2 : XS.int })
      row.push(t(`unit.${g.kind}`), revLabel(l), lineStateText(l), withStatus ? statusName(statusOf(p, l)) : '', l.note ?? '')
      if (o.how) {
        const dv = derivedOf(p, l, g)
        const region = l.scaleRegionId ? p.scaleRegions?.find(r => r.id === l.scaleRegionId) : undefined
        row.push(
          t(`method.${l.method}`),
          l.manual ? manualText(l.manual.input) : '',
          { v: r6(l.value), s: XS.exact },
          f !== 1 ? { v: f, s: XS.exact } : null,
          region ? scaleRegionName(region) : '',
          lineHeight(g, l) ?? null,
          lineWidth(g, l) ?? null,
          ...DERIVED_KINDS.map(k => (dv[k] !== undefined ? { v: r6(dv[k]! * f), s: XS.exact } : null))
        )
      }
      if (o.who) row.push(l.createdAt, l.author ?? '', l.updatedAt ?? '', l.updatedBy ?? '')
      row.push(l.id)
      rows.push(row)
    }
  }
  const qtyAt = 3 + cats.length
  const widths = head.map((_, i) => (i === 0 ? 30 : i === head.length - 1 ? 38 : 14))
  const tb = table(head, rows, widths, [0, 1, 2, qtyAt, qtyAt + (rounds ? 2 : 1), head.length - 1])
  out.push(...tb.rows)
  return { name: t('xlsx.sheet.lines'), rows: out, cols: tb.cols, freeze: { rows: 4, cols: 1 }, filterRow: 4 }
}

// ---------------------------------------------------------------- drawings and revisions
function drawingsSheet(p: Project): XSheet {
  const head = [t('col.drawing'), t('xlsx.col.file'), t('col.folder'), t('xlsx.col.revision'), t('xlsx.col.current'), t('xlsx.col.added'), t('xlsx.col.size'), t('xlsx.col.changes'), t('col.note'), t('xlsx.col.lines'), t('col.factor')]
  const rows: XValue[][] = []
  for (const d of p.drawings) {
    const revs = d.revisions?.length ? d.revisions : [{ id: '', label: '', fileId: d.fileId, name: d.name, size: d.size, addedAt: d.addedAt }]
    const curId = d.currentRevisionId ?? revs.at(-1)!.id
    const n = p.lines.filter(l => l.drawingId === d.id).length
    for (const r of revs) {
      const s = 'summary' in r ? r.summary : undefined
      const isCur = r.id === curId
      rows.push([
        drawingTitle(d),
        r.name,
        folderPathText(p.drawingFolders, d.folderId),
        r.label,
        isCur ? '✓' : '',
        r.addedAt,
        { v: Math.round((r.size / 1048576) * 100) / 100, s: XS.num2 },
        s ? t('xlsx.changes', { added: s.added, modified: s.modified, deleted: s.deleted }) : '',
        ('note' in r ? r.note : undefined) ?? '',
        isCur ? { v: n, s: XS.int } : null,
        isCur && (d.multiplier ?? 1) !== 1 ? { v: d.multiplier!, s: XS.exact } : null
      ])
    }
  }
  const tb = table(head, rows, [24, 36, 18, 9, 8, 22, 10, 28, 24, 9, 6], [0, 1])
  return { name: t('xlsx.sheet.drawings'), rows: tb.rows, cols: tb.cols, freeze: { rows: 1 }, filterRow: 1 }
}

// ---------------------------------------------------------------- variables
function variablesSheet(p: Project): XSheet {
  const calc = calcFor(p)
  const rows: XValue[][] = (p.variables ?? []).map(v => {
    const r = calc.variableResult(v)
    return [v.name, v.expr, r.value !== undefined ? { v: r6(r.value), s: XS.exact } : r.error ? formulaErrorText(r.error.error, r.error.detail) : null, v.unit ?? '', v.note ?? '']
  })
  const tb = table([t('var.col.name'), t('var.col.expr'), t('var.col.value'), t('col.unit'), t('col.note')], rows, [20, 30, 14, 8, 30], [0, 1, 2])
  return { name: t('xlsx.sheet.variables'), rows: tb.rows, cols: tb.cols, freeze: { rows: 1 } }
}

/** A report as an .xlsx file. */
export function projectXlsx(p: Project, opts: ReportOptions = REPORT_DEFAULTS, author?: string): Uint8Array {
  return buildXlsx(reportSheets(p, opts), { title: projectName(p), creator: author || undefined })
}
