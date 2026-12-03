// Writing .xlsx workbooks (Office Open XML spreadsheets): sheets of text, numbers and simple formulas with a few
// styles, frozen header rows and filters. Written directly as the XML parts of the format and zipped with fflate,
// so no spreadsheet library is needed. Pure: no DOM.
import { strToU8, zipSync, type Zippable } from 'fflate'
import { encodeXml } from './xml'

/** Cell styles (indexes of `cellXfs` below). */
export const XS = {
  normal: 0,
  header: 1,
  num2: 2,
  num3: 3,
  int: 4,
  bold: 5,
  boldNum2: 6,
  boldNum3: 7,
  muted: 8,
  wrap: 9,
  heading: 10,
  headingNum2: 11,
  title: 12,
  exact: 13,
  boldExact: 14,
  headingWrap: 15
} as const
export type XStyle = (typeof XS)[keyof typeof XS]

export interface XCell {
  v: string | number | null
  s?: XStyle
  /** A formula (without "="); `v` is its value as computed now. */
  f?: string
}
export type XValue = XCell | string | number | null | undefined

export interface XSheet {
  name: string
  rows: XValue[][]
  /** Column widths in characters. */
  cols?: number[]
  /** Rows (and columns) kept on screen when scrolling. */
  freeze?: { rows: number; cols?: number }
  /** A filter on the header row (the first frozen row's last line) over the used columns. */
  filterRow?: number
}

export interface XProps {
  title?: string
  creator?: string
  created?: Date
}

/** The number of columns used, at least 1 (a loop: spreading a sheet of 100 000 rows into Math.max overflows the stack). */
function widest(rows: readonly unknown[][]): number {
  let w = 1
  for (const r of rows) if (r.length > w) w = r.length
  return w
}

/** "A", "B", … "Z", "AA", … for a zero-based column index. */
export function colName(i: number): string {
  let s = ''
  let n = i + 1
  while (n > 0) {
    const m = (n - 1) % 26
    s = String.fromCharCode(65 + m) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

/** Zero-based column index of "A" … "XFD"; -1 for anything else. */
export function colIndex(name: string): number {
  if (!/^[A-Z]{1,3}$/.test(name)) return -1
  let n = 0
  for (const c of name) n = n * 26 + (c.charCodeAt(0) - 64)
  return n - 1
}

/** A sheet name Excel accepts: no []:*?/\, at most 31 characters, unique in the book. */
export function sheetName(name: string, taken: Set<string>): string {
  let base = name.replace(/[[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').trim().slice(0, 31) || 'Sheet'
  let s = base
  for (let k = 2; taken.has(s.toLowerCase()); k++) {
    const suffix = ` (${k})`
    base = base.slice(0, 31 - suffix.length)
    s = base + suffix
  }
  taken.add(s.toLowerCase())
  return s
}

const NUM_FMTS = [
  { id: 164, code: '#,##0.00' },
  { id: 165, code: '#,##0.000' },
  { id: 166, code: '#,##0' },
  { id: 167, code: '0.######' }
]

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="${NUM_FMTS.length}">${NUM_FMTS.map(f => `<numFmt numFmtId="${f.id}" formatCode="${encodeXml(f.code)}"/>`).join('')}</numFmts>
<fonts count="5"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><sz val="11"/><color rgb="FF6B7280"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="14"/><name val="Calibri"/><family val="2"/></font><font><i/><sz val="11"/><color rgb="FF6B7280"/><name val="Calibri"/><family val="2"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EAF0"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF3F4F6"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FF9CA3AF"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="16">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>
<xf numFmtId="165" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>
<xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="1" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
<xf numFmtId="164" fontId="1" fillId="3" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="167" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="167" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>
<xf numFmtId="0" fontId="1" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`

function cellXml(ref: string, c: XValue): string {
  if (c === null || c === undefined) return ''
  const cell: XCell = typeof c === 'object' ? c : { v: c }
  const s = cell.s ? ` s="${cell.s}"` : ''
  const v = cell.v
  if (cell.f) {
    const val = typeof v === 'number' && Number.isFinite(v) ? `<v>${num(v)}</v>` : ''
    return `<c r="${ref}"${s}><f>${encodeXml(cell.f)}</f>${val}</c>`
  }
  if (typeof v === 'number') return Number.isFinite(v) ? `<c r="${ref}"${s}><v>${num(v)}</v></c>` : s ? `<c r="${ref}"${s}/>` : ''
  if (v === null || v === '') return s ? `<c r="${ref}"${s}/>` : ''
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${encodeXml(String(v).slice(0, 32767))}</t></is></c>`
}

/** A number as XML holds it: no exponent noise for ordinary values, 15 significant digits. */
function num(v: number): string {
  const r = Number(v.toPrecision(15))
  return String(Object.is(r, -0) ? 0 : r)
}

function sheetXml(sh: XSheet, index: number): string {
  const width = widest(sh.rows)
  const rows = sh.rows
    .map((r, i) => {
      const cells = r.map((c, j) => cellXml(`${colName(j)}${i + 1}`, c)).join('')
      return cells ? `<row r="${i + 1}">${cells}</row>` : ''
    })
    .join('')
  const dim = `A1:${colName(width - 1)}${Math.max(1, sh.rows.length)}`
  const fr = sh.freeze
  const pane = fr && (fr.rows || fr.cols)
    ? `<pane${fr.cols ? ` xSplit="${fr.cols}"` : ''}${fr.rows ? ` ySplit="${fr.rows}"` : ''} topLeftCell="${colName(fr.cols ?? 0)}${(fr.rows ?? 0) + 1}" activePane="${fr.rows && fr.cols ? 'bottomRight' : fr.rows ? 'bottomLeft' : 'topRight'}" state="frozen"/>`
    : ''
  const cols = sh.cols?.length ? `<cols>${sh.cols.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.max(2, Math.min(120, w))}" customWidth="1"/>`).join('')}</cols>` : ''
  const filter = sh.filterRow && sh.rows.length > sh.filterRow ? `<autoFilter ref="A${sh.filterRow}:${colName(width - 1)}${sh.rows.length}"/>` : ''
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<dimension ref="${dim}"/>` +
    `<sheetViews><sheetView workbookViewId="0"${index === 0 ? ' tabSelected="1"' : ''}>${pane}</sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="15"/>${cols}<sheetData>${rows}</sheetData>${filter}` +
    `<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>` +
    `</worksheet>`
  )
}

/** Build an .xlsx file. */
export function buildXlsx(sheets: XSheet[], props: XProps = {}): Uint8Array {
  const taken = new Set<string>()
  const list = (sheets.length ? sheets : [{ name: 'Sheet', rows: [] }]).map(s => ({ ...s, name: sheetName(s.name, taken) }))
  const created = (props.created ?? new Date()).toISOString().replace(/\.\d+Z$/, 'Z')
  const zip: Zippable = {}
  const put = (path: string, xml: string) => (zip[path] = [strToU8(xml), { level: 6 }])
  put(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      list.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
      `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
      `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`
  )
  put(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
      `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
      `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`
  )
  put(
    'docProps/core.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
      (props.title ? `<dc:title>${encodeXml(props.title.slice(0, 250))}</dc:title>` : '') +
      (props.creator ? `<dc:creator>${encodeXml(props.creator.slice(0, 100))}</dc:creator>` : '') +
      `<dcterms:created xsi:type="dcterms:W3CDTF">${created}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${created}</dcterms:modified></cp:coreProperties>`
  )
  put('docProps/app.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>QuantLibre</Application></Properties>`)
  const filters = list
    .map((s, i) => {
      if (!s.filterRow || s.rows.length <= s.filterRow) return ''
      const width = widest(s.rows)
      return `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${s.name.replace(/'/g, "''")}'!$A$${s.filterRow}:$${colName(width - 1)}$${s.rows.length}</definedName>`
    })
    .join('')
  put(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<bookViews><workbookView/></bookViews><sheets>${list.map((s, i) => `<sheet name="${encodeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>` +
      (filters ? `<definedNames>${filters}</definedNames>` : '') +
      `<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`
  )
  put(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      list.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
      `<Relationship Id="rId${list.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`
  )
  put('xl/styles.xml', STYLES)
  list.forEach((s, i) => put(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s, i)))
  return zipSync(zip)
}
