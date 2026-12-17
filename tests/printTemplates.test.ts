import { describe, expect, it } from 'vitest'
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString } from 'pdf-lib'

import { pdfPlacement, PDF_PAGE_PADDING } from '../src/cad/mlightcad/pdfLayout'
import type { PdfPageRequest } from '../src/cad/engine'
import { printSheets, type PrintOptions, type SheetJob } from '../src/app/printSheet'
import { projectFromJson, projectToJson } from '../src/core/exchange'
import type { Box } from '../src/core/geometry'
import type { PrintTemplate } from '../src/core/model'
import { buildPackage, readPackage } from '../src/core/package'
import { blankLayout, pageSize, PT_PER_MM, ptPerUnitAt, scaleLabel, scaleOf, templateLayout } from '../src/core/printLayout'
import { fillFields, fieldsOf, newTemplate, readPrintTemplate, readTemplateFile, standardTemplate, templateFileJson } from '../src/core/printTemplate'
import { emptyProject, ProjectStore } from '../src/core/project'

const MM = PT_PER_MM
const box = (minX: number, minY: number, maxX: number, maxY: number): Box => ({ minX, minY, maxX, maxY })
/** A 1×1 PNG. */
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), c => c.charCodeAt(0))
const fail = (path: string, what: string): never => {
  throw new Error(`${path}: ${what}`)
}
async function sha(data: Uint8Array) {
  const h = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>)
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('')
}

describe('print template layout', () => {
  it('legend at the right, header and footer, logo in the title block', () => {
    const { w, h } = pageSize('A3', true)
    const L = templateLayout(w, h, { margin: 10, legend: 'right', titleHeight: 20, title: true, logo: true, logoAspect: 3, header: true, footer: true }, 5)
    expect(L.header!.y).toBeCloseTo(10 * MM, 6)
    expect(L.drawing.y).toBeCloseTo(L.header!.y + L.header!.h, 6)
    expect(L.footer!.y + L.footer!.h).toBeCloseTo(h - 10 * MM, 6)
    expect(L.title.y + L.title.h).toBeCloseTo(L.footer!.y, 6)
    // the legend is a column at the right of the drawing, one group per row
    expect(L.legend.cols).toBe(1)
    expect(L.legend.rows).toBe(5)
    expect(L.legend.x).toBeGreaterThan(L.drawing.x + L.drawing.w)
    expect(L.legend.x + L.legend.w).toBeCloseTo(w - 10 * MM, 6)
    // the logo keeps its proportions inside the title block
    expect(L.logo!.w / L.logo!.h).toBeCloseTo(3, 6)
    expect(L.logo!.y).toBeGreaterThan(L.title.y)
    // no title block and no legend: the drawing takes the page within the margins
    const bare = templateLayout(w, h, { margin: 5, legend: 'none', titleHeight: 20, title: false }, 5)
    expect(bare.legend.rows).toBe(0)
    expect(bare.drawing.h).toBeCloseTo(h - 10 * MM, 6)
  })

  it('a blank: its window and legend box, in points', () => {
    const tpl = blankTemplate('f'.repeat(64))
    const L = blankLayout(tpl.blank!, 3)
    expect(L.w).toBeCloseTo(420 * MM, 6)
    expect(L.drawing).toEqual({ x: 10 * MM, y: 10 * MM, w: 400 * MM, h: 230 * MM })
    expect(L.legend.cols).toBe(4) // 200 mm: cells of at least 50 mm
    expect(L.legend.rows).toBe(1)
    expect(L.title.h).toBe(0)
  })

  it('scales: points per unit and back, written as a ratio', () => {
    // a plan in millimetres (1 unit = 1 mm) at 1:100: a metre of the building is 10 mm of paper
    const k = ptPerUnitAt(100, 0.001)
    expect(1000 * k).toBeCloseTo(10 * MM, 9)
    expect(scaleOf(k, 0.001)).toBeCloseTo(100, 9)
    expect(scaleLabel(100)).toBe('1:100')
    expect(scaleLabel(99.95)).toBe('1:100')
    expect(scaleLabel(137.4)).toBe('≈1:137')
    expect(scaleLabel(0.5)).toBe('2:1')
    expect(scaleLabel(NaN)).toBe('')
  })
})

describe('print template fields and checks', () => {
  it('fields are replaced, unknown ones kept, {{ writes a brace', () => {
    expect(fillFields('{project} · {sheet} · {page}/{pages}', { project: 'P', sheet: 'A-101', page: '1', pages: '3' })).toBe('P · A-101 · 1/3')
    expect(fillFields('{nope} {{scale}}', { scale: '1:50' })).toBe('{nope} {scale}')
    expect(fieldsOf('{date} {x} {scale} {date}')).toEqual(['date', 'scale'])
  })

  it('a template from a file: numbers kept in their limits, bad values rejected', () => {
    const tpl = readPrintTemplate(
      { id: 't', name: ' Mine ', paper: 'A1', landscape: true, margin: 500, legend: 'right', titleHeight: 1, cells: [{ label: 'a', value: '{date}', width: 1 }, { label: 'b', value: 'x'.repeat(1000), width: 99 }], createdAt: '', extra: 1 },
      'tpl',
      fail
    )
    expect(tpl.name).toBe('Mine')
    expect(tpl.margin).toBe(50)
    expect(tpl.titleHeight).toBe(6)
    expect(tpl.cells[0].width).toBeUndefined()
    expect(tpl.cells[1].width).toBe(10)
    expect(tpl.cells[1].value).toHaveLength(300)
    expect('extra' in tpl).toBe(false)
    expect(() => readPrintTemplate({ ...tpl, paper: 'B5' }, 'tpl', fail)).toThrow()
    expect(() => readPrintTemplate({ ...tpl, logo: { fileId: 'nothex', name: 'a', size: 1 } }, 'tpl', fail)).toThrow()
    const b = blankTemplate('a'.repeat(64))
    // a window past the page is cut to it; a window too small is rejected
    const back = readPrintTemplate({ ...b, blank: { ...b.blank!, drawing: { x: 400, y: 10, w: 400, h: 100 } } }, 'tpl', fail)
    expect(back.blank!.drawing.w).toBe(20)
    expect(() => readPrintTemplate({ ...b, blank: { ...b.blank!, drawing: { x: 419, y: 10, w: 10, h: 100 } } }, 'tpl', fail)).toThrow()
  })

  it('kept in the project: saved, changed, removed, undone; read back from the project file', () => {
    const st = new ProjectStore(emptyProject('T'))
    const tpl = st.savePrintTemplate(newTemplate('Company', 'c1', '2026-12-16T00:00:00Z'))
    expect(st.project.printTemplates).toHaveLength(1)
    st.savePrintTemplate({ ...tpl, name: 'Company 2' })
    expect(st.project.printTemplates![0].name).toBe('Company 2')
    expect(() => st.savePrintTemplate({ ...tpl, id: 'standard' })).toThrow()
    const back = projectFromJson(projectToJson(st.project))
    expect(back.printTemplates![0]).toEqual(st.project.printTemplates![0])
    st.removePrintTemplate('c1')
    expect(st.project.printTemplates).toBeUndefined()
    st.undo()
    expect(st.project.printTemplates![0].name).toBe('Company 2')
  })

  it('a template file carries its files, checked by hash and kind', async () => {
    const tpl = { ...newTemplate('Logo', 'l1', ''), logo: { fileId: await sha(PNG), name: 'logo.png', size: PNG.length } }
    const text = templateFileJson(tpl, new Map([[tpl.logo.fileId, PNG]]))
    const back = await readTemplateFile(text)
    expect(back.template.logo!.fileId).toBe(tpl.logo.fileId)
    expect([...back.files[0].data]).toEqual([...PNG])
    // another picture under the same name: rejected
    const o = JSON.parse(text)
    o.files[0].data = btoa(String.fromCharCode(...PNG.slice(0, -1), 0))
    await expect(readTemplateFile(JSON.stringify(o))).rejects.toThrow()
    // without its file
    await expect(readTemplateFile(JSON.stringify({ ...JSON.parse(text), files: [] }))).rejects.toThrow()
    await expect(readTemplateFile('{"format":"other"}')).rejects.toThrow()
  })

  it('a package carries the files of the print templates', async () => {
    const h = await sha(PNG)
    const zip = buildPackage('{}', [{ sha256: h, name: 'logo.png', data: PNG, kind: 'print' }])
    const back = await readPackage(zip)
    expect(back.files[0].kind).toBe('print')
    expect([...back.files[0].data]).toEqual([...PNG])
  })
})

function blankTemplate(fileId: string, size = 10): PrintTemplate {
  return {
    ...standardTemplate(),
    id: 'b1',
    name: 'Blank',
    blank: {
      fileId,
      name: 'frame.pdf',
      size,
      page: 0,
      widthMm: 420,
      heightMm: 297,
      drawing: { x: 10, y: 10, w: 400, h: 230 },
      legend: { x: 10, y: 245, w: 200, h: 40 },
      texts: [{ x: 410, y: 260, size: 9, text: '{sheet} {scale}', align: 'right', bold: true }]
    }
  }
}

/** An engine page with one layer "WALLS" (an optional content group, as the engine writes the drawing's layers). */
async function enginePage(r: PdfPageRequest, asked: PdfPageRequest[]) {
  asked.push(r)
  // as MlightcadEngine: past 1:1 of the units (mm) a smaller page, drawn larger by the caller
  const grow = r.ptPerUnit ? 1 / (1 - 2 * PDF_PAGE_PADDING) : 1
  const enlarge = r.ptPerUnit && r.ptPerUnit > PT_PER_MM ? r.ptPerUnit / PT_PER_MM : 1
  const w = r.widthPt * grow
  const h = r.heightPt * grow
  const doc = await PDFDocument.create()
  const page = doc.addPage([w / enlarge, h / enlarge])
  const ocg = doc.context.register(doc.context.obj({ Type: 'OCG', Name: PDFString.of('WALLS') }))
  page.node.Resources()!.set(PDFName.of('Properties'), doc.context.obj({ L0: ocg }))
  doc.catalog.set(PDFName.of('OCProperties'), doc.context.obj({ OCGs: [ocg], D: { Order: [ocg], ON: [], OFF: [ocg] } }))
  page.drawRectangle({ x: 10, y: 10, width: 20, height: 20 })
  const at = pdfPlacement(r.box, w / enlarge, h / enlarge, PT_PER_MM)
  const ix = (w - r.widthPt) / 2
  const iy = (h - r.heightPt) / 2
  return { data: await doc.save(), scale: at.scale * enlarge, offsetX: at.offsetX * enlarge - ix, offsetY: at.offsetY * enlarge - iy, ...(r.ptPerUnit ? { insetX: ix, insetY: iy } : {}) }
}

describe('printing several sheets by a template', () => {
  const options: PrintOptions = { paper: 'A3', landscape: true, area: 'view', mono: false, labels: true, names: false, legend: true, scale: 100 }

  function project() {
    const st = new ProjectStore(emptyProject('Tower'))
    const d = st.addDrawing({ name: 'plans.dwg', fileId: 'f1', size: 1, insUnits: 4 })
    const a = { drawingId: d.id, layoutId: 'M', layoutName: 'Model' }
    const b = { drawingId: d.id, layoutId: 'L1', layoutName: 'Level 1' }
    const floor = st.addGroup('area', 'Floor')
    st.addLine({ groupId: floor.id, ...a, method: 'points', points: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }], rawValue: 6e6 })
    st.addLine({ groupId: floor.id, ...b, method: 'points', points: [{ x: 0, y: 0 }, { x: 2000, y: 0 }, { x: 2000, y: 3000 }], rawValue: 3e6 })
    return { st, a, b }
  }

  it('one page per sheet at 1:100: layers, page scale, fields', async () => {
    const { st, a, b } = project()
    const asked: PdfPageRequest[] = []
    const pictures: string[] = []
    const jobs: SheetJob[] = [a, b].map(s => ({ sheet: s, lines: st.project.lines.filter(l => l.layoutId === s.layoutId), prepare: async () => box(0, 0, 4000, 3000) }))
    // and a sheet with nothing to print: left out
    jobs.push({ sheet: { ...a, layoutId: 'L2', layoutName: 'Empty' }, lines: [], prepare: async () => undefined })
    const tpl: PrintTemplate = { ...newTemplate('Co', 't1', ''), header: 'HEAD {project}', logo: { fileId: 'c'.repeat(64), name: 'l.png', size: PNG.length } }
    const res = await printSheets(
      {
        engine: { exportPdfPage: r => enginePage(r, asked) },
        project: st.project,
        options,
        template: tpl,
        files: { logo: PNG },
        date: new Date(2026, 11, 16),
        rasterText: async (text, size) => {
          pictures.push(text)
          return { png: PNG, widthPt: text.length * size * 0.6, heightPt: size * 1.4 }
        }
      },
      jobs
    )
    expect(res.pages).toBe(2)
    expect(res.skipped).toEqual(['Empty'])
    // the engine was asked for the exact scale: 1 mm of the plan is 1/100 mm of paper
    expect(asked[0].ptPerUnit).toBeCloseTo(ptPerUnitAt(100, 0.001), 12)
    expect((asked[0].box.maxX - asked[0].box.minX) * asked[0].ptPerUnit!).toBeCloseTo(asked[0].widthPt, 6)

    const doc = await PDFDocument.load(res.pdf)
    expect(doc.getPageCount()).toBe(2)
    expect(doc.getTitle()).toBe('Tower')
    // layers: the drawing's WALLS once for both pages (off, as in the drawing), one per group of measurements
    const oc = doc.catalog.lookup(PDFName.of('OCProperties'), PDFDict)
    const ocgs = oc.lookup(PDFName.of('OCGs'), PDFArray)
    const names = ocgs.asArray().map(r => (doc.context.lookup(r, PDFDict).get(PDFName.of('Name')) as PDFHexString | PDFString).decodeText())
    expect(names.filter(n => n === 'WALLS')).toHaveLength(1)
    expect(names).toContain('Measurements - Floor')
    const off = oc.lookup(PDFName.of('D'), PDFDict).lookup(PDFName.of('OFF'), PDFArray)
    expect(off.size()).toBe(1)
    // each page measures in metres at 1:100 inside its drawing area
    for (const page of doc.getPages()) {
      const vp = page.node.lookup(PDFName.of('VP'), PDFArray).lookup(0, PDFDict)
      const m = vp.lookup(PDFName.of('Measure'), PDFDict)
      expect(m.lookup(PDFName.of('R'), PDFString).decodeText()).toBe('1:100')
      const x = m.lookup(PDFName.of('X'), PDFArray).lookup(0, PDFDict)
      expect(x.lookup(PDFName.of('U'), PDFString).decodeText()).toBe('m')
      // a point of paper is 100 points of the real thing
      expect(x.lookup(PDFName.of('C'), PDFNumber).asNumber()).toBeCloseTo(0.0254 / 72 * 100, 9)
    }
    // the scale field filled (as text the test font cannot write: written as pictures)
    expect(pictures.join(' ')).not.toContain('{')
  })

  it('a paper sheet at 1:100 takes the scale of the viewport under the middle, the page measures both', async () => {
    const st = new ProjectStore(emptyProject('Site'))
    const d = st.addDrawing({ name: 'site.pdf', fileId: 'f2', size: 1, insUnits: 4 })
    const sheet = { drawingId: d.id, layoutId: 'P1', layoutName: 'Page 1' }
    // the paper in millimetres; a viewport drawn at 1:200 (0.2 m per mm of paper)
    st.addScaleRegion(d.id, 'P1', [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 250 }, { x: 0, y: 250 }], { metresPerUnit: 0.2, source: 'manual' })
    const asked: PdfPageRequest[] = []
    const res = await printSheets(
      { engine: { exportPdfPage: r => enginePage(r, asked) }, project: st.project, options, template: standardTemplate() },
      [{ sheet, lines: [], prepare: async () => box(0, 0, 400, 250) }]
    )
    // 1:100 of a 1:200 viewport: twice the paper
    expect(asked[0].ptPerUnit).toBeCloseTo(2 * MM, 9)
    const doc = await PDFDocument.load(res.pdf)
    const vps = doc.getPage(0).node.lookup(PDFName.of('VP'), PDFArray)
    const ratios = vps.asArray().map((_, i) => vps.lookup(i, PDFDict).lookup(PDFName.of('Measure'), PDFDict).lookup(PDFName.of('R'), PDFString).decodeText())
    // the area at the paper's scale (paper printed at 2:1), the viewport over it at 1:100
    expect(ratios).toEqual(['2:1', '1:100'])
  })

  it('on a blank: the page is the blank, its texts written', async () => {
    const { st, a } = project()
    const blank = await PDFDocument.create()
    blank.addPage([420 * MM, 297 * MM]).drawRectangle({ x: 5, y: 5, width: 400, height: 280, borderWidth: 1 })
    const bytes = await blank.save()
    const tpl = blankTemplate(await sha(bytes), bytes.length)
    const asked: PdfPageRequest[] = []
    const res = await printSheets(
      { engine: { exportPdfPage: r => enginePage(r, asked) }, project: st.project, options: { ...options, scale: 0 }, template: tpl, files: { blank: bytes } },
      [{ sheet: a, lines: st.project.lines.filter(l => l.layoutId === 'M'), prepare: async () => box(0, 0, 4000, 3000) }]
    )
    const doc = await PDFDocument.load(res.pdf)
    expect(doc.getPage(0).getWidth()).toBeCloseTo(420 * MM, 3)
    // the drawing goes into the blank's window
    expect(asked[0].widthPt).toBeCloseTo(400 * MM, 6)
    expect(asked[0].heightPt).toBeCloseTo(230 * MM, 6)
    expect(asked[0].ptPerUnit).toBeUndefined()
    // without the blank's file the print stops with a message
    await expect(printSheets({ engine: { exportPdfPage: r => enginePage(r, asked) }, project: st.project, options, template: tpl }, [])).rejects.toThrow('frame.pdf')
  })
})

describe('the result of a print in the status bar', () => {
  it('shows every warning with the result and logs each, so none hides another', async () => {
    const { printResult } = await import('../src/ui/printDialog')
    const calls: [string, string | undefined, string | undefined][] = []
    const d = { status: (msg: string, kind?: string, _a?: unknown, area?: string) => void calls.push([msg, kind, area]) }
    printResult(d as never, 'Saved; nothing on: Sheet 2', true, ['No logo', 'Not PDF/A'])
    // the skipped sheets and each warning in the log
    expect(calls.filter(c => c[2] === 'export').map(c => c[0])).toEqual(['Saved; nothing on: Sheet 2', 'No logo', 'Not PDF/A'])
    // the last (shown) message has them all
    expect(calls.at(-1)).toEqual(['Saved; nothing on: Sheet 2 · No logo · Not PDF/A', 'warn', undefined])
    calls.length = 0
    printResult(d as never, 'Saved', false, [])
    expect(calls).toEqual([['Saved', 'info', undefined]])
  })
})

describe('the template editor checks before it closes', () => {
  it('names the field that cannot be kept; a new blank window fits small pages', async () => {
    const { templateProblem, defaultWindow } = await import('../src/ui/printTemplateDialog')
    const { t } = await import('../src/i18n')
    const base = newTemplate('T', 'x', '')
    expect(templateProblem(base)).toBeUndefined()
    const blank = { fileId: 'a'.repeat(64), name: 'f.pdf', size: 1, page: 0, widthMm: 100, heightMm: 60, drawing: { x: 5, y: 5, w: 80, h: 40 }, texts: [] }
    expect(templateProblem({ ...base, blank: { ...blank, legend: { x: 10, y: 10, w: 3, h: 20 } } })).toBe(t('print.tpl.invalid', { field: t('print.tpl.place.legend'), what: t('print.tpl.tooSmall') }))
    for (const [w, h] of [[297, 210], [100, 60], [40, 30]]) {
      const r = defaultWindow(w, h)
      expect(r.w).toBeGreaterThanOrEqual(5)
      expect(r.h).toBeGreaterThanOrEqual(5)
      expect(r.x + r.w).toBeLessThanOrEqual(w)
      expect(r.y + r.h).toBeLessThanOrEqual(h)
      expect(templateProblem({ ...base, blank: { ...blank, widthMm: w, heightMm: h, drawing: r } })).toBeUndefined()
    }
  })
})
