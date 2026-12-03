// A bill of quantities from Excel filled from the project: which columns hold codes, descriptions and
// quantities (guessed from the header), which rows are matched to which workbook rows or groups (by code, then
// by description), and the numbers written into the quantity column. Pure: no DOM.
import type { BoqLink, BoqTemplate, Project } from './model'
import type { CellInfo, SheetData } from './xlsxRead'
import { type Calc } from './workbook'
import { groupName } from './names'

/** Header words of the columns, in the supported languages and common variants (lower case). */
const HEADS = {
  code: ['code', 'item', 'ref', 'no', 'no.', '№', '#', 'pos', 'pos.', 'código', 'codigo', 'partida', 'код', 'шифр', 'поз', 'поз.', '№ п/п', 'п/п', 'номер'],
  desc: ['description', 'item description', 'descripción', 'descripcion', 'concepto', 'описание', 'наименование', 'наименование работ', 'наименование работ и затрат'],
  qty: ['qty', 'qty.', 'quantity', 'quant', 'cantidad', 'cant.', 'medición', 'количество', 'кол-во', 'кол.', 'объём', 'объем'],
  rate: ['rate', 'price', 'unit price', 'precio', 'precio unitario', 'цена', 'расценка', 'стоимость единицы']
} as const

export type BoqColumns = Pick<BoqTemplate, 'codeCol' | 'descCol' | 'qtyCol' | 'rateCol'>

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ')

/** The header row and the columns it names (first 30 rows); the quantity column is the one that matters. */
export function guessColumns(sheet: SheetData): { headerRow?: number; cols: Partial<BoqColumns> } {
  let best: { row: number; cols: Partial<BoqColumns>; score: number } | undefined
  for (let r = 1; r <= Math.min(30, sheet.maxRow); r++) {
    const cells = sheet.rows.get(r)
    if (!cells) continue
    const cols: Partial<BoqColumns> = {}
    let score = 0
    for (const [col, c] of cells) {
      const v = norm(c.text)
      if (!v || c.num !== undefined) continue
      const is = (k: keyof typeof HEADS) => (HEADS[k] as readonly string[]).some(w => v === w || (w.length > 3 && v.startsWith(w)))
      for (const [k, field, weight] of [['qty', 'qtyCol', 3], ['desc', 'descCol', 2], ['code', 'codeCol', 1], ['rate', 'rateCol', 1]] as const) {
        if (cols[field] || !is(k)) continue
        cols[field] = col
        score += weight
        break
      }
    }
    if (score > (best?.score ?? 0)) best = { row: r, cols, score }
  }
  return best ? { headerRow: best.row, cols: best.cols } : { cols: {} }
}

export interface BoqRow {
  row: number
  code: string
  description: string
  /** What the quantity cell holds now. */
  qty?: CellInfo
}

/** The rows that are items: below the header, with a code or a description. */
export function boqRows(sheet: SheetData, cols: BoqColumns, headerRow = 0): BoqRow[] {
  const out: BoqRow[] = []
  for (let r = headerRow + 1; r <= sheet.maxRow; r++) {
    const cells = sheet.rows.get(r)
    if (!cells) continue
    const code = cols.codeCol ? (cells.get(cols.codeCol)?.text.trim() ?? '') : ''
    const description = cols.descCol ? (cells.get(cols.descCol)?.text.trim() ?? '') : ''
    if (!code && !description) continue
    out.push({ row: r, code, description, qty: cells.get(cols.qtyCol) })
  }
  return out
}

/**
 * Links for the rows not linked yet: a workbook row with the same code; else a workbook item or a group with the
 * same description / name (case and spacing ignored). Each target is used once. Existing links are kept.
 */
export function autoLinks(p: Readonly<Project>, rows: readonly BoqRow[], existing: readonly BoqLink[] = []): BoqLink[] {
  const out = new Map(existing.map(l => [l.row, l]))
  const used = new Set(existing.flatMap(l => [l.rowId, l.groupId]).filter(Boolean) as string[])
  const wb = p.workbook ?? []
  const parents = new Set(wb.map(r => r.parentId).filter(Boolean))
  const items = wb.filter(r => !parents.has(r.id))
  const byCode = new Map<string, string>()
  const byDesc = new Map<string, { rowId?: string; groupId?: string }>()
  for (const r of items) {
    if (r.code?.trim()) byCode.set(norm(r.code), r.id)
    if (r.description.trim() && !byDesc.has(norm(r.description))) byDesc.set(norm(r.description), { rowId: r.id })
  }
  for (const g of p.groups) if (!byDesc.has(norm(groupName(g)))) byDesc.set(norm(groupName(g)), { groupId: g.id })
  for (const r of rows) {
    if (out.has(r.row)) continue
    const id = r.code ? byCode.get(norm(r.code)) : undefined
    if (id && !used.has(id)) {
      out.set(r.row, { row: r.row, rowId: id })
      used.add(id)
      continue
    }
    const t = r.description ? byDesc.get(norm(r.description)) : undefined
    const tid = t?.rowId ?? t?.groupId
    if (t && tid && !used.has(tid)) {
      out.set(r.row, { row: r.row, ...t })
      used.add(tid)
    }
  }
  return [...out.values()].sort((a, b) => a.row - b.row)
}

/** The quantity a link gives (undefined — no value: an error, a heading, a target gone). */
export function linkValue(p: Readonly<Project>, calc: Calc, l: BoqLink): number | undefined {
  try {
    if (l.rowId) return calc.rows().get(l.rowId)?.qty
    const g = l.groupId ? p.groups.find(x => x.id === l.groupId) : undefined
    return g ? calc.groupQty(g) : undefined
  } catch {
    return undefined
  }
}

/** The cells to write: quantity column × linked rows, rounded to 6 decimals. */
export function boqValues(p: Readonly<Project>, calc: Calc, b: Pick<BoqTemplate, 'qtyCol' | 'links'>): { ref: string; value: number }[] {
  const out: { ref: string; value: number }[] = []
  for (const l of b.links) {
    const v = linkValue(p, calc, l)
    if (v !== undefined && Number.isFinite(v)) out.push({ ref: `${b.qtyCol}${l.row}`, value: Math.round(v * 1e6) / 1e6 })
  }
  return out
}
