// The print read back: a drawing database built here, printed as the app prints it (mlightcad's renderer with our
// patch, then printSheets), and the PDF read by our PDFium build and page decoder as an imported drawing is.
import { beforeAll, describe, expect, it } from 'vitest'
import { AcDbBlockReference, AcDbBlockTableRecord, AcDbCircle, AcDbDatabase, AcDbLayerTableRecord, AcDbLine, AcDbPolyline, AcGePoint2d, AcGePoint3d } from '@mlightcad/data-model'
import { exportDatabaseToPdf } from '@mlightcad/pdf-renderer'
import { cmyk, degrees, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFOperator, PDFOperatorNames, PDFRawStream, PDFStream, rgb, StandardFonts } from 'pdf-lib'
import { unzlibSync } from 'fflate'

import { printSheets, type PrintOptions, regionScales } from '../src/app/printSheet'
import { exportDrawingPage } from '../src/cad/mlightcad/pdfExport'
import { configurePdfium, close, open, page, render } from '../src/cad/pdfium/session'
import type { PdfDocJson, PdfPageJson } from '../src/core/pdfPage'
import { pdfPageContent } from '../src/core/pdfPage'
import { newTemplate } from '../src/core/printTemplate'
import { emptyProject, ProjectStore } from '../src/core/project'
import { srgbIccProfile } from '../src/core/srgbIcc'
import { t } from '../src/i18n'

beforeAll(async () => {
  // node:fs through a dynamic import: the project has no Node type declarations
  const fs = 'node:fs'
  const { readFileSync } = (await import(/* @vite-ignore */ fs)) as { readFileSync(path: URL): Uint8Array }
  configurePdfium({ wasmBinary: new Uint8Array(readFileSync(new URL('../src/cad/pdfium/vendor/pdfium-ql.wasm', import.meta.url))) })
})

/** A plan in millimetres: walls on WALLS, doors (a block) on DOORS turned, mirrored and scaled. */
export function planDatabase(): AcDbDatabase {
  const db = new AcDbDatabase()
  db.createDefaultData()
  db.insunits = 4
  for (const [name, color] of [['WALLS', 7], ['DOORS', 3]] as const) {
    const l = new AcDbLayerTableRecord({ name })
    l.color.colorIndex = color
    db.tables.layerTable.add(l)
  }
  const ms = db.tables.blockTable.modelSpace
  const wall = new AcDbPolyline()
  ;[[0, 0], [12000, 0], [12000, 8000], [0, 8000]].forEach(([x, y], i) => wall.addVertexAt(i, new AcGePoint2d(x, y)))
  wall.closed = true
  wall.layer = 'WALLS'
  ms.appendEntity(wall)
  const door = new AcDbBlockTableRecord()
  door.name = 'DOOR'
  db.tables.blockTable.add(door)
  door.appendEntity(new AcDbLine(new AcGePoint3d(0, 0, 0), new AcGePoint3d(900, 0, 0)))
  door.appendEntity(new AcDbLine(new AcGePoint3d(0, 0, 0), new AcGePoint3d(0, 900, 0)))
  door.appendEntity(new AcDbCircle(new AcGePoint3d(450, 450, 0), 120))
  const places: [number, number, number, number, number][] = [
    [1000, 1000, 0, 1, 1],
    [3000, 1000, Math.PI / 2, 1, 1],
    [5000, 1000, Math.PI, 1, 1],
    [7000, 1000, 0, -1, 1], // mirrored
    [9000, 1000, 0.3, 1.5, 1.5], // turned and scaled
    [1000, 5000, 0, 1, 1],
    [3000, 5000, 0, 2, 1] // stretched: drawn in place
  ]
  for (const [x, y, rot, sx, sy] of places) {
    const r = new AcDbBlockReference('DOOR')
    r.position = new AcGePoint3d(x, y, 0)
    r.rotation = rot
    r.scaleFactors = new AcGePoint3d(sx, sy, 1)
    r.layer = 'DOORS'
    ms.appendEntity(r)
  }
  return db
}

async function pixels(pdf: Uint8Array, widthPx = 900) {
  const d = await open(pdf.slice().buffer, 10)
  try {
    return (await render(d.doc, 0, widthPx))!
  } finally {
    await close(d.doc)
  }
}

describe('blocks as forms', () => {
  it('a block drawn once and placed by its transform looks the same as drawn in place', async () => {
    const db = planDatabase()
    const opts = { paper: { widthMm: 420, heightMm: 297 }, blockId: db.tables.blockTable.modelSpace.objectId } as const
    const inPlace = await exportDatabaseToPdf(db, { ...opts })
    const forms = await exportDatabaseToPdf(db, { ...opts, blockForms: true })
    const text = (b: Uint8Array) => new TextDecoder('latin1').decode(b)
    expect(text(inPlace)).not.toContain('/Subtype /Form')
    expect(text(forms)).toContain('/Subtype /Form')
    expect(forms.length).toBeLessThan(inPlace.length)
    const a = await pixels(inPlace)
    const b = await pixels(forms)
    expect([b.width, b.height]).toEqual([a.width, a.height])
    let differ = 0
    let ink = 0
    for (let i = 0; i < a.rgba.length; i += 4) {
      if (a.rgba[i] < 250 || a.rgba[i + 1] < 250 || a.rgba[i + 2] < 250) ink++
      if (Math.abs(a.rgba[i] - b.rgba[i]) + Math.abs(a.rgba[i + 1] - b.rgba[i + 1]) + Math.abs(a.rgba[i + 2] - b.rgba[i + 2]) > 24) differ++
    }
    expect(ink).toBeGreaterThan(1000)
    expect(differ).toBeLessThan(ink * 0.01)
  })
})

/** Every content stream of the file, inflated, as text. */
function contents(doc: PDFDocument): string {
  let out = ''
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    if (!(o instanceof PDFRawStream)) continue
    const subtype = String(o.dict.get(PDFName.of('Subtype')) ?? '')
    if (subtype && subtype !== '/Form') continue
    if (o.dict.has(PDFName.of('Length1')) || o.dict.has(PDFName.of('N'))) continue // fonts, colour profiles
    const raw = o.dict.get(PDFName.of('Filter')) ? unzlibSync(o.contents) : o.contents
    out += new TextDecoder('latin1').decode(raw) + '\n'
  }
  return out
}

/** The plan printed at 1:100 on A3 with a measurement group, as printSheets does it. */
async function printPlan(o: Partial<PrintOptions> = {}, extra: { rasterText?: boolean } = {}) {
  const db = planDatabase()
  const blockId = db.tables.blockTable.modelSpace.objectId
  const st = new ProjectStore(emptyProject('Tower'))
  const d = st.addDrawing({ name: 'plan.dwg', fileId: 'f1', size: 1, insUnits: 4 })
  const sheet = { drawingId: d.id, layoutId: 'M', layoutName: 'Model' }
  const floor = st.addGroup('area', 'Floor')
  st.addLine({ groupId: floor.id, ...sheet, method: 'points', points: [{ x: 500, y: 500 }, { x: 11500, y: 500 }, { x: 11500, y: 7500 }, { x: 500, y: 7500 }], rawValue: 77e6 })
  const options: PrintOptions = { paper: 'A3', landscape: true, area: 'view', mono: false, labels: true, names: false, legend: true, scale: 100, ...o }
  const res = await printSheets(
    {
      engine: { exportPdfPage: r => exportDrawingPage(db, r, { blockId }) },
      project: st.project,
      options,
      template: { ...newTemplate('Co', 't1', ''), header: '{project} {scale}' },
      date: new Date(Date.UTC(2026, 11, 16, 9, 30, 0)),
      ...(extra.rasterText
        ? { rasterText: async (text: string, size: number) => ({ png: PNG, widthPt: text.length * size * 0.6, heightPt: size * 1.4 }) }
        : {})
    },
    [{ sheet, lines: st.project.lines, prepare: async () => ({ minX: 0, minY: 0, maxX: 12000, maxY: 8000 }) }]
  )
  return res
}

const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), c => c.charCodeAt(0))

async function readBack(pdf: Uint8Array) {
  const d = await open(pdf.slice().buffer, 10)
  try {
    const x = await page(d.doc, 0, true, false)
    return pdfPageContent(x.words, JSON.parse(x.json) as PdfPageJson, JSON.parse(d.json) as PdfDocJson)
  } finally {
    await close(d.doc)
  }
}

describe('print, then import: what comes back', () => {
  it('layers with their tree, the scale of the drawing area, the blocks, the text', async () => {
    const res = await printPlan()
    const back = await readBack(res.pdf)
    const names = back.layers.map(l => l.name)
    expect(names).toEqual(expect.arrayContaining(['WALLS', 'DOORS', 'Measurements - Floor']))
    // the tree: the drawing's layers under one branch, the measurement groups under another
    const branch = (label: string) => back.tree.find(n => n.label === label)
    expect(branch(t('print.layer.drawing'))!.children.map(c => c.layer)).toEqual(expect.arrayContaining(['WALLS', 'DOORS']))
    expect(branch(t('print.layer.measurements'))!.children.map(c => c.layer)).toEqual(['Measurements - Floor'])
    // the drawing area measures at 1:100: a millimetre of paper is a tenth of a metre
    const vp = back.viewports.find(v => v.ratio === '1:100')!
    expect(vp.metresPerUnit).toBeCloseTo(0.1, 6)
    expect(vp.unit).toBe('m')
    // the doors are forms inside the drawing's form: 5 placings of one, 1 of the scaled one (the stretched one is
    // drawn in place). The import takes only the outermost form as a block candidate (blocks: PLAN-PDF P2)
    expect(back.stats.forms).toBe(1 + 6)
    expect(back.content.formInstances).toHaveLength(1)
    // our text is text
    expect(back.content.texts.map(r => r.text).join(' ')).toContain('Tower')
    // walls and doors drawn: paths on their layers
    expect(back.content.subpaths.some(s => s.layerName === 'WALLS')).toBe(true)
    expect(back.content.subpaths.some(s => s.layerName === 'DOORS')).toBe(true)
  })

  it('object marks on request: handle, type, block and layer of each object', async () => {
    const plain = contents(await PDFDocument.load((await printPlan()).pdf))
    expect(plain).not.toContain('/Entity')
    const marked = contents(await PDFDocument.load((await printPlan({ entityMarks: true })).pdf))
    expect(marked).toContain('/Entity <<')
    expect(marked).toContain('/EntityType <FEFF0049004E0053004500520054>') // INSERT
    expect(marked.match(/\/Entity <</g)!.length).toBeGreaterThanOrEqual(8)
  })
})

describe('PDF/A-2b', () => {
  it('metadata, output intent, identifier; no font without its program', async () => {
    const res = await printPlan({ pdfa: true }, { rasterText: true })
    expect(res.fontsNotEmbedded).toBeUndefined()
    expect(res.pdfaBreaks).toBeUndefined()
    expect(res.textsLeftOut).toBeUndefined()
    const doc = await PDFDocument.load(res.pdf, { updateMetadata: false })
    const meta = doc.catalog.lookup(PDFName.of('Metadata'), PDFStream) as PDFRawStream
    expect(meta.dict.has(PDFName.of('Filter'))).toBe(false)
    const xmp = new TextDecoder().decode(meta.contents)
    expect(xmp).toContain('<pdfaid:part>2</pdfaid:part>')
    expect(xmp).toContain('<pdfaid:conformance>B</pdfaid:conformance>')
    expect(xmp).toContain('<xmp:CreateDate>2026-12-16T09:30:00Z</xmp:CreateDate>')
    // the same title and dates in the document information
    expect(doc.getTitle()).toBe('Tower — plan.dwg — Model')
    expect(xmp).toContain('>Tower — plan.dwg — Model</rdf:li>')
    expect(doc.getCreationDate()!.toISOString()).toBe('2026-12-16T09:30:00.000Z')
    expect(doc.getProducer()).toBe('QuantLibre')
    const intent = doc.catalog.lookup(PDFName.of('OutputIntents'), PDFArray).lookup(0, PDFDict)
    expect(String(intent.get(PDFName.of('S')))).toBe('/GTS_PDFA1')
    expect(intent.lookup(PDFName.of('DestOutputProfile'))).toBeInstanceOf(PDFStream)
    expect(doc.context.trailerInfo.ID).toBeDefined()
    // with no font program found, no standard font either: the text went as pictures
    expect(contents(doc)).not.toMatch(/\/Helvetica/)
    const fonts = [...doc.context.enumerateIndirectObjects()].filter(([, o]) => o instanceof PDFDict && String(o.get(PDFName.of('Type'))) === '/Font')
    expect(fonts).toHaveLength(0)
    // and the layers' configuration has a name (required)
    const D = doc.catalog.lookup(PDFName.of('OCProperties'), PDFDict).lookup(PDFName.of('D'), PDFDict)
    expect(D.has(PDFName.of('Name'))).toBe(true)
    expect(D.has(PDFName.of('AS'))).toBe(false)
  })

  it('a blank with a font not embedded is reported', async () => {
    const blank = await PDFDocument.create()
    const pg = blank.addPage([420 * 72 / 25.4, 297 * 72 / 25.4])
    pg.drawText('ACME', { x: 30, y: 30, size: 20, font: await blank.embedFont(StandardFonts.Helvetica) })
    const bytes = await blank.save()
    const db = planDatabase()
    const st = new ProjectStore(emptyProject('Tower'))
    const d = st.addDrawing({ name: 'plan.dwg', fileId: 'f1', size: 1, insUnits: 4 })
    const tpl = { ...newTemplate('B', 'b', ''), blank: { fileId: 'a'.repeat(64), name: 'frame.pdf', size: bytes.length, page: 0, widthMm: 420, heightMm: 297, drawing: { x: 10, y: 10, w: 400, h: 240 }, texts: [] } }
    const res = await printSheets(
      { engine: { exportPdfPage: r => exportDrawingPage(db, r, { blockId: db.tables.blockTable.modelSpace.objectId }) }, project: st.project, options: { paper: 'A3', landscape: true, area: 'view', mono: false, labels: false, names: false, legend: false, pdfa: true }, template: tpl, files: { blank: bytes }, rasterText: async (text, size) => ({ png: PNG, widthPt: text.length * size * 0.6, heightPt: size * 1.4 }) },
      [{ sheet: { drawingId: d.id, layoutId: 'M', layoutName: 'Model' }, lines: [], prepare: async () => ({ minX: 0, minY: 0, maxX: 12000, maxY: 8000 }) }]
    )
    expect(res.fontsNotEmbedded).toEqual(['Helvetica'])
  })

  it('the colour profile: an ICC display profile in RGB, its size as stated', () => {
    const icc = srgbIccProfile()
    const v = new DataView(icc.buffer)
    expect(v.getUint32(0)).toBe(icc.length)
    const sig = (at: number) => String.fromCharCode(...icc.slice(at, at + 4))
    expect([sig(12), sig(16), sig(20), sig(36)]).toEqual(['mntr', 'RGB ', 'XYZ ', 'acsp'])
    const count = v.getUint32(128)
    expect(count).toBe(9)
    for (let k = 0; k < count; k++) {
      const off = v.getUint32(132 + 12 * k + 4)
      const size = v.getUint32(132 + 12 * k + 8)
      expect(off % 4).toBe(0)
      expect(off + size).toBeLessThanOrEqual(icc.length)
    }
  })
})

describe('blanks and page numbers', () => {
  const MMPT = 72 / 25.4
  /** One or more sheets of the plan printed on `tpl` (a sheet whose box is undefined is left out). */
  async function printOn(tpl: ReturnType<typeof newTemplate>, files: { blank?: Uint8Array }, boxes: (undefined | { minX: number; minY: number; maxX: number; maxY: number })[], pdfa = false) {
    const db = planDatabase()
    const st = new ProjectStore(emptyProject('Tower'))
    const d = st.addDrawing({ name: 'plan.dwg', fileId: 'f1', size: 1, insUnits: 4 })
    return printSheets(
      {
        engine: { exportPdfPage: r => exportDrawingPage(db, r, { blockId: db.tables.blockTable.modelSpace.objectId }) },
        project: st.project,
        options: { paper: 'A4', landscape: true, area: 'view', mono: false, labels: false, names: false, legend: false, pdfa },
        template: tpl,
        files,
        rasterText: async (text, size) => ({ png: PNG, widthPt: text.length * size * 0.6, heightPt: size * 1.4 })
      },
      boxes.map((box, n) => ({ sheet: { drawingId: d.id, layoutId: `L${n}`, layoutName: `Sheet ${n + 1}` }, lines: [], prepare: async () => box }))
    )
  }
  const blankTpl = (widthMm: number, heightMm: number, drawing = { x: 2, y: 2, w: 20, h: 15 }) => ({
    ...newTemplate('B', 'b', ''),
    blank: { fileId: 'a'.repeat(64), name: 'frame.pdf', size: 1, page: 0, widthMm, heightMm, drawing, texts: [] }
  })
  const PLAN = { minX: 0, minY: 0, maxX: 12000, maxY: 8000 }

  it('{page} and {pages} count the pages printed, not the sheets chosen', async () => {
    const res = await printOn({ ...newTemplate('C', 'c', ''), header: 'P{page}/{pages}' }, {}, [PLAN, undefined, PLAN])
    expect(res.pages).toBe(2)
    expect(res.skipped).toEqual(['Sheet 2'])
    const d = await open(res.pdf.slice().buffer, 10)
    try {
      const texts = async (n: number) => {
        const x = await page(d.doc, n, true, false)
        return pdfPageContent(x.words, JSON.parse(x.json) as PdfPageJson, JSON.parse(d.json) as PdfDocJson).content.texts.map(r => r.text).join(' ')
      }
      expect(await texts(0)).toContain('P1/2')
      expect(await texts(1)).toContain('P2/2')
    } finally {
      await close(d.doc)
    }
  })

  it('a blank with a crop box and /Rotate 90 is placed as a reader shows it, as the preview draws it', async () => {
    const b = await PDFDocument.create()
    const pg = b.addPage([200, 300])
    pg.drawRectangle({ x: 20, y: 230, width: 40, height: 40, color: rgb(0, 0, 0) }) // near the top left, unturned
    pg.setCropBox(10, 10, 180, 280)
    pg.setRotation(degrees(90))
    const bytes = await b.save()
    // shown: 280 × 180 pt
    const res = await printOn(blankTpl(280 / MMPT, 180 / MMPT), { blank: bytes }, [PLAN])
    const out = await PDFDocument.load(res.pdf)
    expect(out.getPage(0).getSize()).toEqual({ width: expect.closeTo(280, 3), height: expect.closeTo(180, 3) })
    // the same picture as the blank itself (PDFium turns and crops it), outside the drawing window
    const W = 280
    const a = await pixels(bytes, W)
    const c = await pixels(res.pdf, W)
    expect([c.width, c.height]).toEqual([a.width, a.height])
    let ink = 0
    let differ = 0
    for (let y = 0; y < a.height; y++) {
      for (let x = 0; x < a.width; x++) {
        if (x < 25 * MMPT && y < 20 * MMPT) continue // the drawing window (top left)
        const i = (y * a.width + x) * 4
        const da = a.rgba[i] < 128
        if (da) ink++
        if (da !== c.rgba[i] < 128) differ++
      }
    }
    expect(ink).toBeGreaterThan(1000)
    expect(differ).toBeLessThan(ink * 0.02)
  })

  it("a blank's layers are listed (its off ones off); CMYK in it is reported for PDF/A", async () => {
    const b = await PDFDocument.create()
    const pg = b.addPage([300, 200])
    const ocg = b.context.register(b.context.obj({ Type: 'OCG', Name: PDFHexString.fromText('Notes') }))
    b.catalog.set(PDFName.of('OCProperties'), b.context.obj({ OCGs: [ocg], D: { OFF: [ocg], Order: [ocg] } }))
    pg.node.Resources()!.set(PDFName.of('Properties'), b.context.obj({ oc1: ocg }))
    pg.pushOperators(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [PDFName.of('OC'), PDFName.of('oc1')]))
    pg.drawRectangle({ x: 200, y: 20, width: 50, height: 50, color: cmyk(0, 0, 0, 1) })
    pg.pushOperators(PDFOperator.of(PDFOperatorNames.EndMarkedContent))
    const res = await printOn(blankTpl(300 / MMPT, 200 / MMPT), { blank: await b.save() }, [PLAN], true)
    expect(res.pdfaBreaks).toEqual(['cmyk'])
    expect(res.pdfaOther).toBeUndefined()
    const doc = await PDFDocument.load(res.pdf)
    const oc = doc.catalog.lookup(PDFName.of('OCProperties'), PDFDict)
    const ocgs = oc.lookup(PDFName.of('OCGs'), PDFArray).asArray().map(r => doc.context.lookup(r, PDFDict))
    const notes = ocgs.find(o => (o.get(PDFName.of('Name')) as PDFHexString | undefined)?.decodeText() === 'Notes')
    expect(notes).toBeDefined()
    const D = oc.lookup(PDFName.of('D'), PDFDict)
    const ref = oc.lookup(PDFName.of('OCGs'), PDFArray).asArray()[ocgs.indexOf(notes!)]
    expect(D.lookup(PDFName.of('OFF'), PDFArray).asArray().map(String)).toContain(String(ref))
    const back = await readBack(res.pdf)
    expect(back.tree.find(n => n.label === t('print.layer.blank'))).toBeDefined()
  })

  it('a blank missing from the browser and one that cannot be read are told apart', async () => {
    const tpl = blankTpl(297, 210)
    await expect(printOn(tpl, {}, [PLAN])).rejects.toThrow(t('print.blankMissing', { name: 'frame.pdf' }))
    await expect(printOn(tpl, { blank: new TextEncoder().encode('%PDF-1.7\nnot really') }, [PLAN])).rejects.toThrow(t('print.blankBad', { name: 'frame.pdf' }))
  })
})

describe('review: layers by state, scale on a sheet, PDF/A by source', () => {
  it('a layer frozen in one drawing and on in another is two layers, named with their drawings', async () => {
    const st = new ProjectStore(emptyProject('Tower'))
    const a = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 1, insUnits: 4 })
    const b = st.addDrawing({ name: 'b.dwg', fileId: 'f2', size: 1, insUnits: 4 })
    const dbs = [planDatabase(), planDatabase()]
    // DOORS frozen in the first drawing only (the renderer writes it, off)
    for (const l of dbs[0].tables.layerTable.newIterator()) if (l.name === 'DOORS') l.isFrozen = true
    let n = 0
    const res = await printSheets(
      {
        engine: { exportPdfPage: r => { const db = dbs[n++]; return exportDrawingPage(db, r, { blockId: db.tables.blockTable.modelSpace.objectId }) } },
        project: st.project,
        options: { paper: 'A4', landscape: true, area: 'view', mono: false, labels: false, names: false, legend: false },
        template: newTemplate('C', 'c', '')
      },
      [a, b].map(d => ({ sheet: { drawingId: d.id, layoutId: 'M', layoutName: 'Model' }, lines: [], prepare: async () => ({ minX: 0, minY: 0, maxX: 12000, maxY: 8000 }) }))
    )
    const doc = await PDFDocument.load(res.pdf)
    const oc = doc.catalog.lookup(PDFName.of('OCProperties'), PDFDict)
    const refs = oc.lookup(PDFName.of('OCGs'), PDFArray).asArray()
    const name = (r: unknown) => (doc.context.lookup(r as never, PDFDict).get(PDFName.of('Name')) as PDFHexString).decodeText()
    const off = oc.lookup(PDFName.of('D'), PDFDict).lookup(PDFName.of('OFF'), PDFArray).asArray().map(name)
    const all = refs.map(name)
    expect(all.filter(x => x.startsWith('DOORS'))).toEqual(['DOORS (a.dwg)', 'DOORS (b.dwg)'])
    expect(off).toEqual(['DOORS (a.dwg)'])
    // a layer the same in both stays one
    expect(all.filter(x => x === 'WALLS')).toHaveLength(1)
  })

  it('the scale of a print: one for the viewports it overlaps, none when they differ', () => {
    const p = emptyProject('S')
    const reg = (x0: number, mpu: number) => ({ id: `r${x0}`, drawingId: 'd', layoutId: 'L', n: 1, source: 'manual' as const, createdAt: '', metresPerUnit: mpu, polygon: [{ x: x0, y: 0 }, { x: x0 + 100, y: 0 }, { x: x0 + 100, y: 100 }, { x: x0, y: 100 }] })
    const two = [reg(0, 0.1), reg(200, 0.1)]
    // the middle of the box (150) falls between them: still their one scale
    expect(regionScales(p, two, { minX: 0, minY: 0, maxX: 300, maxY: 100 })).toEqual([0.1])
    expect(regionScales(p, [reg(0, 0.1), reg(200, 0.05)], { minX: 0, minY: 0, maxX: 300, maxY: 100 })).toEqual([0.1, 0.05])
    expect(regionScales(p, [reg(0, 0.1), reg(200, 0.05)], { minX: 0, minY: 0, maxX: 90, maxY: 100 })).toEqual([0.1])
    expect(regionScales(p, two, { minX: 400, minY: 0, maxX: 500, maxY: 100 })).toEqual([])
  })

  it("PDF/A: what is not PDF/A is told by where it is — the drawing's, not a blank's", async () => {
    const db = planDatabase()
    const st = new ProjectStore(emptyProject('Tower'))
    const d = st.addDrawing({ name: 'plan.dwg', fileId: 'f1', size: 1, insUnits: 4 })
    const res = await printSheets(
      {
        engine: {
          exportPdfPage: async r => {
            const out = (await exportDrawingPage(db, r, { blockId: db.tables.blockTable.modelSpace.objectId }))!
            const src = await PDFDocument.load(out.data)
            src.getPage(0).drawRectangle({ x: 10, y: 10, width: 20, height: 20, color: cmyk(0, 1, 0, 0) })
            return { ...out, data: await src.save() }
          }
        },
        project: st.project,
        options: { paper: 'A4', landscape: true, area: 'view', mono: false, labels: false, names: false, legend: false, pdfa: true },
        template: newTemplate('C', 'c', ''),
        rasterText: async (text, size) => ({ png: PNG, widthPt: text.length * size * 0.6, heightPt: size * 1.4 })
      },
      [{ sheet: { drawingId: d.id, layoutId: 'M', layoutName: 'Model' }, lines: [], prepare: async () => ({ minX: 0, minY: 0, maxX: 12000, maxY: 8000 }) }]
    )
    expect(res.pdfaBreaks).toBeUndefined()
    expect(res.pdfaOther).toEqual({ fonts: [], breaks: ['cmyk'] })
  })
})

describe('review 3: the revision printed, a sheet with no scale', () => {
  async function run(o: { revisionId?: string; insUnits?: number; scale?: number; entered?: boolean }) {
    const db = planDatabase()
    const st = new ProjectStore(emptyProject('Tower'))
    const d = st.addDrawing({ name: 'plan.dwg', fileId: 'f1', size: 1, ...(o.insUnits ? { insUnits: o.insUnits } : {}) })
    if (o.entered) st.setScale(d.id, 'M', 0.001, 'manual')
    const rev = (id: string, label: string) => ({ id, label, fileId: 'f1', name: 'plan.dwg', size: 1, addedAt: '' })
    const project = { ...st.project, drawings: st.project.drawings.map(x => (x.id === d.id ? { ...x, revisions: [rev('r1', 'A'), rev('r2', 'B')], currentRevisionId: 'r2' } : x)) }
    const res = await printSheets(
      {
        engine: { exportPdfPage: r => exportDrawingPage(db, r, { blockId: db.tables.blockTable.modelSpace.objectId }) },
        project,
        options: { paper: 'A4', landscape: true, area: 'view', mono: false, labels: false, names: false, legend: false, ...(o.scale ? { scale: o.scale } : {}) },
        template: { ...newTemplate('C', 'c', ''), header: 'REV{revision}' }
      },
      [{ sheet: { drawingId: d.id, layoutId: 'M', layoutName: 'Model' }, lines: [], prepare: async () => ({ minX: 0, minY: 0, maxX: 12000, maxY: 8000 }), ...(o.revisionId ? { revisionId: o.revisionId } : {}) }]
    )
    const back = await readBack(res.pdf)
    return { res, text: back.content.texts.map(r => r.text).join(' ') }
  }

  it('{revision} is the revision printed: an older one shown, else the current one', async () => {
    expect((await run({ insUnits: 4, revisionId: 'r1' })).text).toContain('REVA')
    expect((await run({ insUnits: 4 })).text).toContain('REVB')
  })

  it('a print at a scale nobody checked (from the drawing units) is said so', async () => {
    const from = await run({ scale: 100, insUnits: 4 })
    expect(from.res.uncheckedScale).toHaveLength(1)
    expect((await run({ scale: 100, insUnits: 4, entered: true })).res.uncheckedScale).toBeUndefined()
    // fitted to the paper: no scale asked, nothing to say
    expect((await run({ insUnits: 4 })).res.uncheckedScale).toBeUndefined()
  })
})
