import { describe, expect, it } from 'vitest'
import { strFromU8, unzipSync, unzlibSync, zipSync, strToU8 } from 'fflate'

import { buildXlsx, colIndex, colName } from '../src/core/xlsx'
import { fillXlsx, openXlsx, readSheet, XlsxError } from '../src/core/xlsxRead'
import { parseXml, XmlError } from '../src/core/xml'
import { projectXlsx, REPORT_DEFAULTS, reportOptions } from '../src/core/report'
import { autoLinks, boqRows, boqValues, guessColumns } from '../src/core/boq'
import { buildPdf, pdfString, upFiltered } from '../src/core/pdf'
import { invertLightness, rgbOf, toPaper } from '../src/core/paper'
import { buildPackage, readPackage } from '../src/core/package'
import { emptyProject, ProjectStore } from '../src/core/project'
import { Calc } from '../src/core/workbook'
import type { Project } from '../src/core/model'

const sheetOf = (bytes: Uint8Array, name: string) => readSheet(openXlsx(bytes), name)

describe('xlsx writer and reader', () => {
  it('column names', () => {
    expect([0, 25, 26, 701, 702].map(colName)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA'])
    expect(['A', 'Z', 'AA', 'ZZ', 'AAA'].map(colIndex)).toEqual([0, 25, 26, 701, 702])
  })
  it('numbers stay numbers, text stays text (even when it looks like a formula), formulas are marked', () => {
    const bytes = buildXlsx([{ name: 'S', rows: [['Name', 'Qty'], ['=cmd|calc <&> "x"', 1.5], [{ v: 3, f: 'B2*2' }, null, 'end']] }])
    const s = sheetOf(bytes, 'S')
    expect(s.rows.get(2)!.get('A')!.text).toBe('=cmd|calc <&> "x"')
    expect(s.rows.get(2)!.get('A')!.num).toBeUndefined()
    expect(s.rows.get(2)!.get('B')!.num).toBe(1.5)
    expect(s.rows.get(3)!.get('A')).toMatchObject({ num: 3, formula: true })
    expect(s.rows.get(3)!.get('C')!.text).toBe('end')
    expect(s.cols).toEqual(['A', 'B', 'C'])
  })
  it('fill: only the cells written change; formulas are left; missing cells and rows are added in order', () => {
    const src = buildXlsx([
      { name: 'BOQ', rows: [['Code', 'Item', 'Qty'], ['1', 'Walls', null], ['2', 'Doors', { v: 0, f: 'C2*0' }], [], ['4', 'Floors']] },
      { name: 'Other', rows: [['keep me']] }
    ])
    const book = openXlsx(src)
    const res = fillXlsx(book, 'BOQ', [
      { ref: 'C2', value: 12.5 },
      { ref: 'C3', value: 7 },
      { ref: 'C5', value: 99 },
      { ref: 'C4', value: 1 }
    ])
    expect(res.written).toBe(3)
    expect(res.skipped).toEqual(['C3'])
    const s = sheetOf(res.bytes, 'BOQ')
    expect(s.rows.get(2)!.get('C')!.num).toBe(12.5)
    expect(s.rows.get(3)!.get('C')!.formula).toBe(true)
    expect(s.rows.get(4)!.get('C')!.num).toBe(1)
    expect(s.rows.get(5)!.get('C')!.num).toBe(99)
    expect(s.rows.get(5)!.get('B')!.text).toBe('Floors')
    // every other entry is byte for byte the same, in the same order
    const a = unzipSync(src)
    const b = unzipSync(res.bytes)
    expect(Object.keys(b)).toEqual(Object.keys(a))
    const sheetPath = book.sheets.find(x => x.name === 'BOQ')!.path
    for (const k of Object.keys(a)) if (k !== sheetPath && k !== book.workbookPath) expect(b[k]).toEqual(a[k])
    expect(strFromU8(b[book.workbookPath])).toContain('fullCalcOnLoad="1"')
  })
  it('fill: a new row before a row rewritten, a new cell before a cell replaced — none is lost', () => {
    const files = unzipSync(buildXlsx([{ name: 'S', rows: [['a']] }]))
    const path = Object.keys(files).find(k => k.startsWith('xl/worksheets/'))!
    const xml = strFromU8(files[path]).replace(/<sheetData>.*<\/sheetData>/s, '<sheetData><row r="1"><c r="A1"><v>0</v></c></row><row r="3" spans="1:3"/><row r="4"><c r="D4"><v>5</v></c></row></sheetData>')
    files[path] = strToU8(xml)
    const res = fillXlsx(openXlsx(zipSync(files)), 'S', [
      { ref: 'A2', value: 1 },
      { ref: 'C3', value: 2 },
      { ref: 'C4', value: 3 },
      { ref: 'D4', value: 4 }
    ])
    expect(res.written).toBe(4)
    const s = sheetOf(res.bytes, 'S')
    expect([s.rows.get(2)?.get('A')?.num, s.rows.get(3)?.get('C')?.num, s.rows.get(4)?.get('C')?.num, s.rows.get(4)?.get('D')?.num]).toEqual([1, 2, 3, 4])
  })
  it('a sheet of 200 000 rows is written (no spread of the rows into one call)', () => {
    const rows = Array.from({ length: 200000 }, (_, i) => [i])
    rows[7] = [1, 2, 3]
    const xml = strFromU8(unzipSync(buildXlsx([{ name: 'Big', rows }]))['xl/worksheets/sheet1.xml'])
    expect(xml).toContain('<dimension ref="A1:C200000"/>')
  })
  it('refuses what is not a workbook', () => {
    expect(() => openXlsx(strToU8('hello'))).toThrow(XlsxError)
    expect(() => openXlsx(zipSync({ 'a.txt': strToU8('x') }))).toThrow(XlsxError)
  })
  it('the XML parser refuses a DOCTYPE (no entity tricks)', () => {
    expect(() => parseXml('<!DOCTYPE x [<!ENTITY a "b">]><x>&a;</x>', 100)).toThrow(XmlError)
  })
})

function boqProject() {
  const st = new ProjectStore(emptyProject('b'))
  const d = st.addDrawing({ name: 'a.dxf', fileId: 'f', size: 1, insUnits: 6 })
  const walls = st.addGroup('length', 'Walls')
  const doors = st.addGroup('count', 'Doors')
  st.addLine({ drawingId: d.id, layoutId: 'M', layoutName: 'Model', groupId: walls.id, method: 'points', points: [], rawValue: 12 })
  st.addLine({ drawingId: d.id, layoutId: 'M', layoutName: 'Model', groupId: doors.id, method: 'count', points: [{ x: 0, y: 0 }], rawValue: 1 })
  const row = st.addWorkbookRow({ code: 'A.1', description: 'Masonry', groupIds: [walls.id], qty: 'qty * 2' })
  return { st, walls, doors, row }
}

describe('BOQ from Excel', () => {
  it('finds the header, matches rows by code then by description, fills quantities', () => {
    const { st, doors, row } = boqProject()
    const file = buildXlsx([{ name: 'Bill', rows: [['Client bill'], [], ['№', 'Наименование', 'Ед.', 'Кол-во', 'Цена'], ['a.1', 'Кладка', 'm', null, 10], ['', 'DOORS', 'pcs', null], ['9', 'Other']] }])
    const sheet = sheetOf(file, 'Bill')
    const g = guessColumns(sheet)
    expect(g).toEqual({ headerRow: 3, cols: { codeCol: 'A', descCol: 'B', qtyCol: 'D', rateCol: 'E' } })
    const cols = { ...g.cols, qtyCol: g.cols.qtyCol! }
    const rows = boqRows(sheet, cols, g.headerRow)
    expect(rows.map(r => r.row)).toEqual([4, 5, 6])
    const links = autoLinks(st.project, rows)
    expect(links).toEqual([
      { row: 4, rowId: row.id },
      { row: 5, groupId: doors.id }
    ])
    const values = boqValues(st.project, new Calc(st.project as Project), { qtyCol: 'D', links })
    expect(values).toEqual([
      { ref: 'D4', value: 24 },
      { ref: 'D5', value: 1 }
    ])
    const out = sheetOf(fillXlsx(openXlsx(file), 'Bill', values).bytes, 'Bill')
    expect(out.rows.get(4)!.get('D')!.num).toBe(24)
    expect(out.rows.get(4)!.get('E')!.num).toBe(10)
  })
  it('a BOQ template is kept in the project; links follow deleted rows and groups', () => {
    const { st, doors, row } = boqProject()
    const b = st.addBoq({ name: 'bill.xlsx', fileId: 'a'.repeat(64), size: 10, sheet: 'Bill', qtyCol: 'D' })
    st.setBoqLinks(b.id, [{ row: 4, rowId: row.id }, { row: 5, groupId: doors.id }, { row: 6, groupId: 'nope' }])
    expect(st.project.boqs![0].links.length).toBe(2)
    st.removeWorkbookRows([row.id])
    st.removeGroup(doors.id)
    expect(st.project.boqs![0].links).toEqual([])
  })
})

/** A sheet of a report as rows of numbers and texts (empty cells as undefined). */
function grid(bytes: Uint8Array, name: string): (string | number | undefined)[][] {
  const s = readSheet(openXlsx(bytes), name)
  const last = Math.max(...s.rows.keys())
  return Array.from({ length: last }, (_, i) => {
    const r = s.rows.get(i + 1)
    if (!r) return []
    const width = Math.max(...[...r.keys()].map(colIndex)) + 1
    return Array.from({ length: width }, (_, c) => {
      const cell = r.get(colName(c))
      return cell ? (cell.num ?? (cell.text || undefined)) : undefined
    })
  })
}

/** Walls (length 12 m, zone L1) and Doors (count 1, no zone) in a folder "Shell"; a priced workbook in two levels. */
function reportProject() {
  const { st, walls, doors, row } = boqProject()
  const cat = st.addZoneCategory('Floor')
  const l1 = st.addZone(cat.id, 'L1')
  st.addZone(cat.id, 'L2')
  st.setLineZones(st.linesOf(walls.id).map(l => l.id), cat.id, l1)
  const shell = st.addFolder('group', 'Shell')
  st.moveToFolder('group', [{ item: walls.id }, { item: doors.id }], shell.id)
  st.updateWorkbookRow(row.id, { rate: '10' })
  const head = st.addWorkbookRow({ code: 'A', description: 'Shell' })
  st.updateWorkbookRow(row.id, {})
  st.apply('move', p => {
    p.workbook = [p.workbook!.find(r => r.id === head.id)!, { ...p.workbook!.find(r => r.id === row.id)!, parentId: head.id }]
  })
  return { st, walls, doors, cat }
}

describe('Excel report', () => {
  it('reportOptions: anything unknown falls back to the default', () => {
    expect(reportOptions(null)).toEqual(REPORT_DEFAULTS)
    expect(reportOptions({ kind: 'nope', levels: 99, prices: 'yes', zoneCategoryId: 5 })).toEqual(REPORT_DEFAULTS)
    expect(reportOptions({ kind: 'lines', levels: 2, how: true }).kind).toBe('lines')
  })
  it('the workbook: one sheet with code, description, quantity, unit, rate and amount; headings summed by formulas', () => {
    const { st } = reportProject()
    const bytes = projectXlsx(st.project as Project, REPORT_DEFAULTS)
    expect(openXlsx(bytes).sheets.map(s => s.name)).toEqual(['Workbook'])
    const g = grid(bytes, 'Workbook')
    expect(g[3]).toEqual(['Code', 'Description', 'Quantity', 'Unit', 'Rate', 'Amount'])
    expect(g[4]).toEqual(['A', 'Shell', undefined, undefined, undefined, 240])
    expect(g[5]).toEqual(['A.1', '    Masonry', 24, 'm', 10, 240])
    expect(g.at(-1)).toEqual(['Total', undefined, undefined, undefined, undefined, 240])
    const xml = strFromU8(unzipSync(bytes)['xl/worksheets/sheet1.xml'])
    // the heading and the total: SUBTOTAL over a range (nested SUBTOTALs left out); an item: quantity × rate
    expect(xml).toContain('<f>SUBTOTAL(9,F6:F6)</f>')
    expect(xml).toContain('<f>C6*E6</f>')
    expect(xml).toContain('<f>SUBTOTAL(9,F5:F6)</f>')
  })
  it('the workbook: formulas stay short with thousands of rows under one heading', () => {
    const { st } = reportProject()
    const head = st.addWorkbookRow({ description: 'Many' })
    st.apply('many', p => {
      for (let i = 0; i < 3000; i++) p.workbook!.push({ id: `r${i}`, parentId: head.id, description: `Item ${i}`, qty: '1', rate: '2' })
    })
    const xml = strFromU8(unzipSync(projectXlsx(st.project as Project, REPORT_DEFAULTS))['xl/worksheets/sheet1.xml'])
    const formulas = [...xml.matchAll(/<f>([^<]*)<\/f>/g)].map(m => m[1])
    expect(Math.max(...formulas.map(f => f.length))).toBeLessThan(40)
    expect(formulas).toContain('SUBTOTAL(9,F8:F3007)')
  })
  it('the workbook without prices, to one level, with source and notes', () => {
    const { st } = reportProject()
    const g = grid(projectXlsx(st.project as Project, { ...REPORT_DEFAULTS, prices: false }), 'Workbook')
    expect(g[3]).toEqual(['Code', 'Description', 'Quantity', 'Unit'])
    expect(g.flat()).not.toContain('Total')
    const one = grid(projectXlsx(st.project as Project, { ...REPORT_DEFAULTS, levels: 1, source: true, notes: true }), 'Workbook')
    expect(one[3]).toEqual(['Code', 'Description', 'Quantity', 'Unit', 'Rate', 'Amount', 'Source', 'Note'])
    expect(one[4].slice(0, 6)).toEqual(['A', 'Shell', undefined, undefined, undefined, 240])
    expect(one.flat()).not.toContain('    Masonry')
  })
  it('quantities by groups: folders as headings, columns by zones, empty columns left out; extra sheets on request', () => {
    const { st, cat } = reportProject()
    st.setVariable({ name: 'k', expr: '2' })
    const bytes = projectXlsx(st.project as Project, { ...REPORT_DEFAULTS, kind: 'groups', zoneCategoryId: cat.id, drawings: true, variables: true })
    expect(openXlsx(bytes).sheets.map(s => s.name)).toEqual(['Groups', 'Drawings', 'Variables'])
    const g = grid(bytes, 'Groups')
    // "Up": the project rounds by default; the zone L2, where nothing was measured, is left out
    expect(g[3]).toEqual(['Group', 'Quantity', 'Up', 'Unit', 'L1', '(without a zone)'])
    expect(g[4][0]).toBe('Shell')
    expect(g.slice(5).map(r => r.filter((_, i) => i !== 2))).toEqual([
      ['    Walls', 12, 'm', 12],
      ['    Doors', 1, 'pcs', undefined, 1]
    ])
    const plain = grid(projectXlsx(st.project as Project, { ...REPORT_DEFAULTS, kind: 'groups', details: true }), 'Groups')
    // details: only the columns with something in them (no formulas, heights, manual parts here)
    expect(plain[3]).toEqual(['Group', 'Quantity', 'Up', 'Unit', 'Measurements'])
  })
  it('measurements: the base columns, how and who on request, the ID last', () => {
    const { st } = reportProject()
    const base = grid(projectXlsx(st.project as Project, { ...REPORT_DEFAULTS, kind: 'lines' }), 'Measurements')
    expect(base[0]).toEqual(['Group', 'Drawing', 'Sheet', 'Floor', 'Quantity', 'Up', 'Unit', 'Line ID'])
    expect(base[1].slice(0, 5)).toEqual(['Walls', 'a.dxf', 'Model', 'L1', 12])
    const full = grid(projectXlsx(st.project as Project, { ...REPORT_DEFAULTS, kind: 'lines', how: true, who: true }), 'Measurements')
    expect(full[0]).toEqual(expect.arrayContaining(['Method', 'Measured', 'Created']))
    expect(full[0].at(-1)).toBe('Line ID')
  })
  it('a description of several lines keeps its lines, indented, in a wrapping cell', () => {
    const { st } = boqProject()
    const head = st.addWorkbookRow({ description: 'Walls\nexternal' })
    st.addWorkbookRow({ description: 'Brick\nM100 mortar', parentId: head.id })
    const bytes = projectXlsx(st.project as Project, REPORT_DEFAULTS, 'me')
    const texts = [...readSheet(openXlsx(bytes), 'Workbook').rows.values()].flatMap(r => [...r.values()]).map(c => c.text)
    expect(texts).toContain('Walls\nexternal')
    expect(texts).toContain('    Brick\n    M100 mortar')
    const xml = strFromU8(unzipSync(bytes)['xl/worksheets/sheet1.xml'])
    const styleOf = (text: string) => new RegExp(`<c [^>/]*s="(\\d+)"[^>/]*>(?:(?!</c>).)*${text}`, 's').exec(xml)?.[1]
    expect(styleOf('external')).toBe('15')
    expect(styleOf('M100 mortar')).toBe('9')
  })
})

describe('PDF of raster pages', () => {
  it('a valid structure: header, objects where the xref says, the picture inflates back', () => {
    const w = 3
    const hgt = 2
    const rgb = new Uint8Array(w * hgt * 3).map((_, i) => (i * 37) & 255)
    const pdf = buildPdf([{ widthPt: 595.28, heightPt: 841.89, width: w, height: hgt, rgb }], { title: 'План этажа', creator: 'QuantLibre' })
    const text = new TextDecoder('latin1').decode(pdf)
    expect(text.startsWith('%PDF-1.4\n')).toBe(true)
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true)
    const startxref = Number(/startxref\n(\d+)/.exec(text)![1])
    expect(text.slice(startxref, startxref + 4)).toBe('xref')
    const offsets = [...text.slice(startxref).matchAll(/^(\d{10}) 00000 n $/gm)].map(m => Number(m[1]))
    expect(offsets.length).toBe(6)
    offsets.forEach((o, i) => expect(text.slice(o, o + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`))
    expect(text).toContain(`/Title ${pdfString('План этажа')}`)
    // the image stream: inflate and undo the "Up" predictor
    const img = text.indexOf('/Subtype /Image')
    const len = Number(/\/Length (\d+)/.exec(text.slice(img))![1])
    const start = text.indexOf('stream\n', img) + 7
    const raw = unzlibSync(pdf.slice(start, start + len))
    expect(raw).toEqual(upFiltered(rgb, w, hgt))
    const back = new Uint8Array(rgb.length)
    for (let y = 0; y < hgt; y++)
      for (let x = 0; x < w * 3; x++) back[y * w * 3 + x] = (raw[y * (w * 3 + 1) + 1 + x] + (y ? back[(y - 1) * w * 3 + x] : 0)) & 255
    expect(back).toEqual(rgb)
  })
  it('text strings: ASCII escaped, anything else UTF-16BE', () => {
    expect(pdfString('a(b)\\c')).toBe('(a\\(b\\)\\\\c)')
    expect(pdfString('Ж')).toBe('<FEFF0416>')
  })
})

describe('drawing on paper', () => {
  const px = (...v: number[]) => new Uint8ClampedArray(v)
  it('a dark background turns white, white lines black, colours keep their hue', () => {
    const d = px(0, 0, 0, 255, 255, 255, 255, 255, 255, 0, 0, 255, 0, 0, 0, 0)
    toPaper(d, [0, 0, 0], 'colour')
    expect([...d.slice(0, 4)]).toEqual([255, 255, 255, 255])
    expect([...d.slice(4, 8)]).toEqual([0, 0, 0, 255])
    expect([...d.slice(8, 12)]).toEqual([255, 0, 0, 255]) // pure red keeps its lightness of one half
    expect([...d.slice(12, 16)]).toEqual([255, 255, 255, 255]) // transparent: paper
    expect(invertLightness(200, 100, 100)).toEqual([155, 55, 55])
  })
  it('on a light background only the background changes; monochrome makes lines black', () => {
    const d = px(250, 250, 250, 255, 30, 120, 200, 255)
    toPaper(d, [250, 250, 250], 'colour')
    expect([...d]).toEqual([255, 255, 255, 255, 30, 120, 200, 255])
    const m = px(0, 0, 0, 255, 255, 255, 0, 255, 20, 20, 20, 255)
    toPaper(m, [0, 0, 0], 'mono')
    expect([...m.slice(4, 7)]).toEqual([0, 0, 0])
    expect(m[8]).toBeGreaterThan(100) // a faint edge stays grey
    expect([...rgbOf(px(0, 0, 0, 0))]).toEqual([255, 255, 255])
  })
})

describe('package with BOQ templates and quantities', () => {
  it('carries BOQ files (checked by hash) and quantities.json, which opening ignores', async () => {
    const { st } = boqProject()
    const xlsx = buildXlsx([{ name: 'S', rows: [['x']] }])
    const h = await crypto.subtle.digest('SHA-256', xlsx as Uint8Array<ArrayBuffer>)
    const sha = [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('')
    const zip = buildPackage(JSON.stringify(st.project), [{ sha256: sha, name: 'bill.xlsx', data: xlsx, kind: 'boq' }], '{"format":"quantlibre-quantities"}')
    expect(Object.keys(unzipSync(zip))).toContain('quantities.json')
    const back = await readPackage(zip)
    expect(back.files).toEqual([{ sha256: sha, name: 'bill.xlsx', data: xlsx, kind: 'boq' }])
    // a changed file is refused
    const entries = unzipSync(zip)
    entries[`boq/${sha}.xlsx`] = strToU8('tampered')
    await expect(readPackage(zipSync(entries))).rejects.toThrow()
  })
})
