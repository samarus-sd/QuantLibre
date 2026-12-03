// Reading .xlsx files (a cost plan / bill of quantities from Excel) and writing a copy of one with quantities in
// some of its cells. Everything else in the file — formulas, styles, other sheets, pictures — is kept byte for
// byte: only the cells written and the "calculate on open" flag of the workbook change. The file is untrusted:
// limited sizes and counts, unzipped with a byte budget, XML without DTDs (core/xml.ts). Pure: no DOM.
import { strFromU8, strToU8, Unzip, UnzipInflate, zipSync, type Zippable } from 'fflate'
import { attr, kid, kids, parseXml, textOf, type XmlEl, XmlError } from './xml'
import { colIndex, colName } from './xlsx'

export const XLSX_LIMITS = { file: 50 * 1048576, entries: 5000, entry: 200 * 1048576, total: 400 * 1048576 }

export class XlsxError extends Error {
  constructor(readonly code: 'notXlsx' | 'tooBig' | 'broken' | 'noSheet') {
    super(code)
  }
}

export interface XlsxBook {
  /** Every entry of the zip, in order. */
  entries: [string, Uint8Array][]
  workbookPath: string
  sheets: { name: string; path: string }[]
  shared: string[]
}

export interface CellInfo {
  /** As shown (numbers as written in the file, shared strings resolved). */
  text: string
  num?: number
  /** The cell holds a formula: it is not overwritten. */
  formula?: boolean
}

export interface SheetData {
  /** Row number (1-based) → column letter → cell. */
  rows: Map<number, Map<string, CellInfo>>
  maxRow: number
  /** Columns used, in order. */
  cols: string[]
  /** More rows than were read. */
  cut?: boolean
}

function unpack(bytes: Uint8Array): [string, Uint8Array][] {
  if (bytes.length > XLSX_LIMITS.file) throw new XlsxError('tooBig')
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new XlsxError('notXlsx')
  const out: [string, Uint8Array][] = []
  const names = new Set<string>()
  let total = 0
  let error: unknown
  const unzip = new Unzip()
  unzip.register(UnzipInflate)
  unzip.onfile = f => {
    if (error) return
    if (out.length + 1 > XLSX_LIMITS.entries || names.has(f.name)) {
      error = new XlsxError('broken')
      return f.terminate()
    }
    names.add(f.name)
    const chunks: Uint8Array[] = []
    let size = 0
    f.ondata = (err, chunk, final) => {
      if (error) return
      if (err) {
        error = err
        return
      }
      size += chunk.length
      total += chunk.length
      if (size > XLSX_LIMITS.entry || total > XLSX_LIMITS.total) {
        error = new XlsxError('tooBig')
        return f.terminate()
      }
      chunks.push(chunk)
      if (final) {
        const data = new Uint8Array(size)
        let at = 0
        for (const c of chunks) {
          data.set(c, at)
          at += c.length
        }
        out.push([f.name, data])
      }
    }
    f.start()
  }
  try {
    unzip.push(bytes, true)
  } catch (e) {
    error ??= e
  }
  if (error instanceof XlsxError) throw error
  if (error) throw new XlsxError('notXlsx')
  return out
}

function xmlOf(book: Pick<XlsxBook, 'entries'>, path: string): XmlEl | undefined {
  const e = book.entries.find(([n]) => n === path)
  if (!e) return undefined
  try {
    return parseXml(strFromU8(e[1]))
  } catch (err) {
    if (err instanceof XmlError) throw new XlsxError('broken')
    throw err
  }
}

/** "xl/" + "worksheets/sheet1.xml"; absolute targets ("/xl/…") from the package root. */
function resolve(base: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1)
  const parts = base.split('/').slice(0, -1)
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop()
    else if (seg && seg !== '.') parts.push(seg)
  }
  return parts.join('/')
}

function relsOf(book: Pick<XlsxBook, 'entries'>, part: string): Map<string, { type: string; target: string }> {
  const slash = part.lastIndexOf('/')
  const relPath = `${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`
  const doc = xmlOf(book, relPath)
  const out = new Map<string, { type: string; target: string }>()
  const root = doc ? kid(doc, 'Relationships') : undefined
  for (const r of root ? kids(root, 'Relationship') : []) {
    const id = attr(r, 'Id')
    const target = attr(r, 'Target')
    if (id && target && attr(r, 'TargetMode') !== 'External') out.set(id, { type: attr(r, 'Type') ?? '', target: resolve(part, target) })
  }
  return out
}

/** Open an .xlsx file: its sheets and shared strings. Throws `XlsxError`. */
export function openXlsx(bytes: Uint8Array): XlsxBook {
  const entries = unpack(bytes)
  const book = { entries }
  const rootRels = relsOf(book, '')
  const wb = [...rootRels.values()].find(r => r.type.endsWith('/officeDocument'))
  if (!wb) throw new XlsxError('notXlsx')
  const doc = xmlOf(book, wb.target)
  const root = doc ? kid(doc, 'workbook') : undefined
  if (!root) throw new XlsxError('notXlsx')
  const rels = relsOf(book, wb.target)
  const sheets: XlsxBook['sheets'] = []
  for (const s of kids(kid(root, 'sheets') ?? root, 'sheet')) {
    const rel = rels.get(attr(s, 'id') ?? '')
    const name = attr(s, 'name')
    if (rel && name && rel.type.endsWith('/worksheet') && entries.some(([n]) => n === rel.target)) sheets.push({ name, path: rel.target })
  }
  if (!sheets.length) throw new XlsxError('noSheet')
  const sst = [...rels.values()].find(r => r.type.endsWith('/sharedStrings'))
  const shared: string[] = []
  const sstDoc = sst ? xmlOf(book, sst.target) : undefined
  const sstRoot = sstDoc ? kid(sstDoc, 'sst') : undefined
  for (const si of sstRoot ? kids(sstRoot, 'si') : []) shared.push(stringItem(si))
  return { entries, workbookPath: wb.target, sheets, shared }
}

/** Text of a shared or inline string: its runs, without phonetic guides. */
function stringItem(si: XmlEl): string {
  let s = ''
  for (const c of kids(si)) {
    if (c.local === 't') s += textOf(c)
    else if (c.local === 'r') for (const t of kids(c, 't')) s += textOf(t)
  }
  return s
}

const REF = /^([A-Z]{1,3})(\d+)$/

/** Read the cells of a sheet (at most `maxRows` rows with content). */
export function readSheet(book: XlsxBook, name: string, maxRows = 5000): SheetData {
  const sheet = book.sheets.find(s => s.name === name)
  if (!sheet) throw new XlsxError('noSheet')
  const doc = xmlOf(book, sheet.path)
  const ws = doc ? kid(doc, 'worksheet') : undefined
  const data = ws ? kid(ws, 'sheetData') : undefined
  const rows = new Map<number, Map<string, CellInfo>>()
  const cols = new Set<number>()
  let maxRow = 0
  let cut = false
  let prevRow = 0
  for (const row of data ? kids(data, 'row') : []) {
    const r = Number(attr(row, 'r') ?? prevRow + 1)
    prevRow = r
    if (!Number.isInteger(r) || r < 1) continue
    let prevCol = -1
    const cells = new Map<string, CellInfo>()
    for (const c of kids(row, 'c')) {
      const m = REF.exec(attr(c, 'r') ?? '')
      const ci = m ? colIndex(m[1]) : prevCol + 1
      prevCol = ci
      const info = cellInfo(c, book.shared)
      if (!info) continue
      cells.set(colName(ci), info)
      cols.add(ci)
    }
    if (!cells.size) continue
    if (rows.size >= maxRows) {
      cut = true
      break
    }
    rows.set(r, cells)
    maxRow = Math.max(maxRow, r)
  }
  return { rows, maxRow, cols: [...cols].sort((a, b) => a - b).map(colName), cut }
}

function cellInfo(c: XmlEl, shared: string[]): CellInfo | undefined {
  const t = attr(c, 't')
  const f = kid(c, 'f')
  const v = kid(c, 'v')
  const raw = v ? textOf(v) : ''
  let text = raw
  let num: number | undefined
  if (t === 's') text = shared[Number(raw)] ?? ''
  else if (t === 'inlineStr') {
    const is = kid(c, 'is')
    text = is ? stringItem(is) : ''
  } else if (t === 'b') text = raw === '1' ? 'TRUE' : 'FALSE'
  else if (t !== 'str' && t !== 'e' && raw !== '') {
    const n = Number(raw)
    if (Number.isFinite(n)) num = n
  }
  if (!text && !f) return undefined
  return { text, ...(num !== undefined ? { num } : {}), ...(f ? { formula: true } : {}) }
}

export interface FillResult {
  bytes: Uint8Array
  written: number
  /** Cells that hold a formula: left as they are. */
  skipped: string[]
}

/**
 * A copy of the file with numbers in cells of one sheet ("E12" → 34.5). A cell keeps its style; a cell with a
 * formula is not touched (reported). Missing cells and rows are added in order. The workbook is marked to be
 * calculated when it opens, so totals over the cells follow.
 */
export function fillXlsx(book: XlsxBook, sheetName: string, values: { ref: string; value: number }[]): FillResult {
  const sheet = book.sheets.find(s => s.name === sheetName)
  if (!sheet) throw new XlsxError('noSheet')
  const entry = book.entries.find(([n]) => n === sheet.path)!
  const src = strFromU8(entry[1])
  let doc: XmlEl
  try {
    doc = parseXml(src)
  } catch {
    throw new XlsxError('broken')
  }
  const ws = kid(doc, 'worksheet')
  const data = ws ? kid(ws, 'sheetData') : undefined
  if (!ws || !data) throw new XlsxError('broken')
  const prefix = data.name.includes(':') ? data.name.slice(0, data.name.indexOf(':') + 1) : ''
  // the wanted values by row, then column
  const want = new Map<number, Map<number, number>>()
  for (const { ref, value } of values) {
    const m = REF.exec(ref)
    if (!m || !Number.isFinite(value)) continue
    const r = Number(m[2])
    const ci = colIndex(m[1])
    if (!want.has(r)) want.set(r, new Map())
    want.get(r)!.set(ci, value)
  }
  const edits: { at: number; end: number; text: string }[] = []
  const skipped: string[] = []
  let written = 0
  const newCell = (ci: number, r: number, v: number, style?: string) => {
    written++
    return `<${prefix}c r="${colName(ci)}${r}"${style ? ` s="${style}"` : ''}><${prefix}v>${numText(v)}</${prefix}v></${prefix}c>`
  }
  const rowEls = kids(data, 'row')
  let prevRow = 0
  const seenRows = new Set<number>()
  for (const row of rowEls) {
    const r = Number(attr(row, 'r') ?? prevRow + 1)
    prevRow = r
    const w = want.get(r)
    if (!w) continue
    seenRows.add(r)
    const cells = kids(row, 'c')
    let prevCol = -1
    const byCol = new Map<number, XmlEl>()
    for (const c of cells) {
      const m = REF.exec(attr(c, 'r') ?? '')
      const ci = m ? colIndex(m[1]) : prevCol + 1
      prevCol = ci
      byCol.set(ci, c)
    }
    // cells there: replaced in place (keeping the style); new ones: before the first cell to their right
    const inserts = new Map<number, string[]>()
    const tail: string[] = []
    for (const [ci, v] of [...w].sort((a, b) => a[0] - b[0])) {
      const c = byCol.get(ci)
      if (c) {
        if (kid(c, 'f')) {
          skipped.push(`${colName(ci)}${r}`)
          continue
        }
        edits.push({ at: c.start, end: c.end, text: newCell(ci, r, v, attr(c, 's')) })
        continue
      }
      const right = cells.find(x => {
        const m = REF.exec(attr(x, 'r') ?? '')
        return m && colIndex(m[1]) > ci
      })
      const text = newCell(ci, r, v, attr(row, 'customFormat') === '1' ? attr(row, 's') : undefined)
      if (right) inserts.set(right.start, [...(inserts.get(right.start) ?? []), text])
      else tail.push(text)
    }
    for (const [at, list] of inserts) edits.push({ at, end: at, text: list.join('') })
    if (tail.length) {
      if (row.selfClosing) {
        // <row r="5"/> → <row r="5">…</row>
        const open = src.slice(row.start, row.end - 2).replace(/\s+spans="[^"]*"/, '')
        edits.push({ at: row.start, end: row.end, text: `${open}>${tail.join('')}</${row.name}>` })
      } else edits.push({ at: row.innerEnd, end: row.innerEnd, text: tail.join('') })
    }
  }
  // rows not there: before the first row below them, else at the end of the sheet data
  const missing = [...want.keys()].filter(r => !seenRows.has(r)).sort((a, b) => a - b)
  for (const r of missing) {
    const cells = [...want.get(r)!].sort((a, b) => a[0] - b[0]).map(([ci, v]) => newCell(ci, r, v))
    const text = `<${prefix}row r="${r}">${cells.join('')}</${prefix}row>`
    let below: XmlEl | undefined
    let pr = 0
    for (const row of rowEls) {
      const rr = Number(attr(row, 'r') ?? pr + 1)
      pr = rr
      if (rr > r) {
        below = row
        break
      }
    }
    if (below) edits.push({ at: below.start, end: below.start, text })
    else if (data.selfClosing) edits.push({ at: data.start, end: data.end, text: `<${data.name}>${text}</${data.name}>` })
    else edits.push({ at: data.innerEnd, end: data.innerEnd, text })
  }
  const out = splice(src, edits)
  const entries = new Map(book.entries)
  entries.set(sheet.path, strToU8(out))
  const wbPath = book.workbookPath
  const wb = entries.get(wbPath)
  if (wb && written) entries.set(wbPath, strToU8(calcOnLoad(strFromU8(wb))))
  const zip: Zippable = {}
  for (const [name] of book.entries) zip[name] = [entries.get(name)!, { level: 6 }]
  return { bytes: zipSync(zip), written, skipped }
}

/**
 * Apply edits (offsets of the original text; inserts at one place keep their order). At one place an insert goes
 * before a replacement starting there (a new row before a row rewritten, a new cell before a cell replaced): the
 * other way round the replacement would cover it and the insert would be lost.
 */
function splice(src: string, edits: { at: number; end: number; text: string }[]): string {
  const sorted = edits.map((e, i) => ({ ...e, i })).sort((a, b) => a.at - b.at || Number(a.end > a.at) - Number(b.end > b.at) || a.i - b.i)
  let out = ''
  let pos = 0
  for (const e of sorted) {
    if (e.at < pos) continue
    out += src.slice(pos, e.at) + e.text
    pos = e.end
  }
  return out + src.slice(pos)
}

function numText(v: number): string {
  const r = Number(v.toPrecision(15))
  return String(Object.is(r, -0) ? 0 : r)
}

/** Ask the spreadsheet to calculate everything when the file opens (cached results of formulas are stale). */
function calcOnLoad(xml: string): string {
  const calc = /<((?:\w+:)?calcPr)\b([^>]*?)(\/?)>/.exec(xml)
  if (calc) {
    if (/\bfullCalcOnLoad=/.test(calc[2])) return xml.replace(calc[0], calc[0].replace(/fullCalcOnLoad="[^"]*"/, 'fullCalcOnLoad="1"'))
    return xml.replace(calc[0], `<${calc[1]}${calc[2]} fullCalcOnLoad="1"${calc[3]}>`)
  }
  // calcPr goes before these, if there are any, else at the end
  const m = /<((?:\w+:)?)(oleSize|customWorkbookViews|pivotCaches|smartTagPr|smartTagTypes|webPublishing|fileRecoveryPr|webPublishObjects|extLst)\b/.exec(xml)
  const end = /<\/((?:\w+:)?)workbook>/.exec(xml)
  if (!end) return xml
  const prefix = (m ?? end)[1]
  const at = m ? m.index : end.index
  return xml.slice(0, at) + `<${prefix}calcPr fullCalcOnLoad="1"/>` + xml.slice(at)
}
