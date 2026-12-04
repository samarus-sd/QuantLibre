import { describe, expect, it } from 'vitest'
import { PDFDocument, PDFName, PDFDict, PDFRawStream } from 'pdf-lib'

// the page layout of mlightcad's PDF export, not exported by the package: our copy must give the same numbers
import { computePageLayout } from '../node_modules/@mlightcad/pdf-renderer/lib/pdf/AcPdfPageLayout.js'
import { pdfPlacement, PDF_PAGE_PADDING } from '../src/cad/mlightcad/pdfLayout'
import { fitBox, pageSize, parseRgb, PT_PER_MM, sheetLayout, LEGEND_MAX_ROWS } from '../src/core/printLayout'
import { printSheet, type PrintOptions } from '../src/app/printSheet'
import { emptyProject, ProjectStore } from '../src/core/project'
import type { Box } from '../src/core/geometry'
import type { PdfPageRequest } from '../src/cad/engine'
import { setLocale } from '../src/i18n'

const box = (minX: number, minY: number, maxX: number, maxY: number): Box => ({ minX, minY, maxX, maxY })
/** Just what computePageLayout reads of an AcGeBox2d. */
const bbox = (b: Box) => ({ isEmpty: () => false, min: { x: b.minX, y: b.minY }, max: { x: b.maxX, y: b.maxY } }) as unknown as Parameters<typeof computePageLayout>[0]

describe('where the engine puts the drawing on its page', () => {
  it('the same as pdf-renderer: centred, padded, never past 1:1', () => {
    const cases: [Box, number, number, number][] = [
      [box(0, 0, 40000, 30000), 1000, 700, PT_PER_MM], // a plan in mm, scaled down
      [box(-5e6, 2e6, -4.9e6, 2.05e6), 800, 600, PT_PER_MM], // far from the origin
      [box(0, 0, 50, 20), 1000, 700, PT_PER_MM], // small: kept at 1:1, centred
      [box(10, 10, 20, 40), 500, 900, 72] // inches
    ]
    for (const [b, w, h, k] of cases) {
      const ours = pdfPlacement(b, w, h, k)
      const theirs = computePageLayout(bbox(b), { insunits: k === 72 ? 1 : 4, paper: { widthMm: w / PT_PER_MM, heightMm: h / PT_PER_MM } })
      expect(theirs.pageWidth).toBeCloseTo(w, 6)
      expect(ours.scale).toBeCloseTo(theirs.scale, 9)
      expect(ours.offsetX).toBeCloseTo(theirs.offsetX, 4)
      expect(ours.offsetY).toBeCloseTo(theirs.offsetY, 4)
    }
    const small = pdfPlacement(box(0, 0, 50, 20), 1000, 700, PT_PER_MM)
    expect(small.scale).toBeCloseTo(PT_PER_MM, 12)
    const big = pdfPlacement(box(0, 0, 40000, 30000), 1000, 700, PT_PER_MM)
    // the height decides here: 30000 units fill the page height less its padding
    expect(30000 * big.scale).toBeCloseTo(700 * (1 - 2 * PDF_PAGE_PADDING), 6)
  })
})

describe('sheet layout', () => {
  it('paper, parts inside the page, a legend of limited rows', () => {
    const { w, h } = pageSize('A3', true)
    expect(w).toBeCloseTo(420 * PT_PER_MM, 6)
    expect(h).toBeCloseTo(297 * PT_PER_MM, 6)
    expect(pageSize('A4', false).h).toBeCloseTo(297 * PT_PER_MM, 6)
    const none = sheetLayout(w, h, 0)
    expect(none.legend.rows).toBe(0)
    const many = sheetLayout(w, h, 100)
    expect(many.legend.rows).toBe(LEGEND_MAX_ROWS)
    for (const L of [none, many]) {
      expect(L.drawing.y + L.drawing.h).toBeCloseTo(L.legend.y, 6)
      expect(L.legend.y + L.legend.h).toBeCloseTo(L.title.y, 6)
      expect(L.title.y + L.title.h).toBeCloseTo(h - L.margin, 6)
    }
    expect(many.drawing.h).toBeLessThan(none.drawing.h)
  })

  it('the box grows to the area proportions, centred', () => {
    const b = fitBox(box(0, 0, 10, 10), 2)
    expect(b).toEqual({ minX: -5, minY: 0, maxX: 15, maxY: 10 })
    expect(parseRgb('#0a0')).toEqual([0, 170, 0])
    expect(parseRgb('rgb(1, 2, 300)')).toEqual([1, 2, 255])
    expect(parseRgb('red')).toBeUndefined()
  })
})

/** A 1×1 PNG. */
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), c => c.charCodeAt(0))

describe('printed sheet', () => {
  it('one page of the paper size: the drawing page inside, the text written, the rest as pictures', async () => {
    const st = new ProjectStore(emptyProject('Print test'))
    const d = st.addDrawing({ name: 'plan.dwg', fileId: 'f1', size: 1, insUnits: 4 })
    const sheet = { drawingId: d.id, layoutId: 'M', layoutName: 'Model' }
    const floor = st.addGroup('area', 'Floor')
    const doors = st.addGroup('count', 'Двери')
    st.addLine({ groupId: floor.id, ...sheet, method: 'points', points: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }], rawValue: 12e6 })
    st.addLine({ groupId: doors.id, ...sheet, method: 'points', points: [{ x: 1000, y: 1000 }], rawValue: 1 })
    const asked: PdfPageRequest[] = []
    const engine = {
      async exportPdfPage(r: PdfPageRequest) {
        asked.push(r)
        const doc = await PDFDocument.create()
        doc.addPage([r.widthPt, r.heightPt]).drawRectangle({ x: 10, y: 10, width: 20, height: 20 })
        return { data: await doc.save(), ...pdfPlacement(r.box, r.widthPt, r.heightPt, PT_PER_MM) }
      }
    }
    const pictures: string[] = []
    const options: PrintOptions = { paper: 'A3', landscape: true, area: 'view', mono: true, labels: true, names: true, legend: true }
    const pdf = await printSheet({
      engine,
      project: st.project,
      sheet,
      lines: st.project.lines,
      box: box(-500, -500, 4500, 3500),
      options,
      date: new Date(2026, 11, 4),
      rasterText: async (text, size) => {
        pictures.push(text)
        return { png: PNG, widthPt: text.length * size * 0.6, heightPt: size * 1.4 }
      }
    })
    expect(asked).toHaveLength(1)
    expect(asked[0].mono).toBe(true)
    const L = sheetLayout(pageSize('A3', true).w, pageSize('A3', true).h, 2)
    expect(asked[0].widthPt).toBeCloseTo(L.drawing.w, 6)
    expect(asked[0].heightPt).toBeCloseTo(L.drawing.h, 6)
    // the box asked for has the drawing area's proportions
    expect((asked[0].box.maxX - asked[0].box.minX) / (asked[0].box.maxY - asked[0].box.minY)).toBeCloseTo(L.drawing.w / L.drawing.h, 9)

    const back = await PDFDocument.load(pdf)
    expect(back.getPageCount()).toBe(1)
    const page = back.getPage(0)
    expect(page.getWidth()).toBeCloseTo(420 * PT_PER_MM, 3)
    expect(page.getHeight()).toBeCloseTo(297 * PT_PER_MM, 3)
    expect(back.getTitle()).toBe('Print test — plan.dwg — Model')
    expect(back.getCreator()).toBe('QuantLibre')
    // the drawing went in as a form XObject; pictures for the Cyrillic text only (no font in a test)
    const xobjects = page.node.Resources()!.lookup(PDFName.of('XObject'), PDFDict)
    const kinds = xobjects.keys().map(k => (xobjects.lookup(k) as PDFRawStream).dict.get(PDFName.of('Subtype'))!.toString())
    expect(kinds).toContain('/Form')
    expect(pictures.length).toBeGreaterThan(0)
    expect(pictures.every(s => /[А-яЁё]/.test(s))).toBe(true)
    expect(pictures.some(s => s.startsWith('Двери'))).toBe(true)
  })

  it('without the legend: no legend rows (none over the title block), pictures in the colour of their text', async () => {
    setLocale('ru')
    try {
      const st = new ProjectStore(emptyProject('Печать'))
      const d = st.addDrawing({ name: 'plan.dwg', fileId: 'f1', size: 1, insUnits: 4 })
      const sheet = { drawingId: d.id, layoutId: 'M', layoutName: 'Model' }
      for (const name of ['Пол', 'Стены', 'Потолок']) {
        const g = st.addGroup('area', name)
        st.addLine({ groupId: g.id, ...sheet, method: 'points', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], rawValue: 50 })
      }
      const asked: PdfPageRequest[] = []
      const engine = {
        async exportPdfPage(r: PdfPageRequest) {
          asked.push(r)
          const doc = await PDFDocument.create()
          doc.addPage([r.widthPt, r.heightPt]).drawRectangle({ x: 10, y: 10, width: 20, height: 20 })
          return { data: await doc.save(), ...pdfPlacement(r.box, r.widthPt, r.heightPt, PT_PER_MM) }
        }
      }
      const pictures: { text: string; color: string }[] = []
      await printSheet({
        engine,
        project: st.project,
        sheet,
        lines: st.project.lines,
        box: box(0, 0, 10, 10),
        options: { paper: 'A4', landscape: false, area: 'view', mono: false, labels: false, names: false, legend: false },
        rasterText: async (text, size, _bold, color) => {
          pictures.push({ text, color })
          return { png: PNG, widthPt: text.length * size * 0.6, heightPt: size * 1.4 }
        }
      })
      // the drawing takes the room of the legend
      const L = sheetLayout(pageSize('A4', false).w, pageSize('A4', false).h, 0)
      expect(asked[0].heightPt).toBeCloseTo(L.drawing.h, 6)
      // no group written anywhere: neither a legend row nor a label
      expect(pictures.some(p => /Пол|Стены|Потолок/.test(p.text))).toBe(false)
      // the title block: grey keys, black values
      expect(pictures.find(p => p.text === 'Проект')?.color).toBe('rgb(102, 102, 102)')
      expect(pictures.find(p => p.text === 'Печать')?.color).toBe('rgb(0, 0, 0)')
    } finally {
      setLocale('en')
    }
  })
})
