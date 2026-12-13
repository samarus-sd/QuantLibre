// A printed sheet as a vector PDF page: the drawing as the engine exports it, the measurements over it in
// their groups' colours with their labels, a legend of the groups with what they add up to on the sheet, and
// a title block. Our text is written with a TrueType font of the engine's catalog (subset, embedded) that has
// every character needed; text no font can write goes in as a picture (`rasterText`). Loaded on first print.
import fontkit from '@pdf-lib/fontkit'
import {
  clip,
  endPath,
  LineCapStyle,
  type PDFFont,
  type PDFPage,
  PDFDocument,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb,
  StandardFonts,
  type RGB
} from 'pdf-lib'

import type { Box } from '../core/geometry'
import { DEFAULT_MARKER, type DimensionGroup, isAreaKind, isCounted, type MarkerShape, type MeasureLine, type Project, type Pt } from '../core/model'
import { factorOf } from '../core/multiplier'
import { drawingTitle, groupName, projectName } from '../core/names'
import { fitBox, type PaperSize, pageSize, parseRgb, type Rect, sheetLayout } from '../core/printLayout'
import { lineShapes } from '../core/derived'
import { fmt } from '../core/units'
import type { CadEngine } from '../cad/engine'
import { intlLocale, t } from '../i18n'
import { labelAnchor, labelText, lineNumbers } from './labels'
import { markerGeometry } from './markers'

export type PrintArea = 'view' | 'sheet' | 'lines'

export interface PrintOptions {
  paper: PaperSize
  landscape: boolean
  area: PrintArea
  /** The drawing in black on white (the measurements keep their colours). */
  mono: boolean
  labels: boolean
  /** Labels with the group name before the value. */
  names: boolean
  legend: boolean
}

export interface SheetInput {
  engine: Pick<CadEngine, 'exportPdfPage' | 'fontProgram' | 'fontCatalog'>
  project: Readonly<Project>
  sheet: { drawingId: string; layoutId: string; layoutName: string }
  /** Measurements shown on the sheet (the zone filter applied). */
  lines: readonly MeasureLine[]
  /** The part of the sheet to print (world). */
  box: Box
  options: PrintOptions
  date?: Date
  /** Text as a PNG picture, for text no font can write; without it such text is written with what the font has. */
  rasterText?(text: string, sizePt: number, bold: boolean, color: string): Promise<{ png: Uint8Array; widthPt: number; heightPt: number }>
}

/** Fonts tried first for our text (catalog names, lower case), then any other TrueType font of the catalog. */
const PREFERRED_FONTS = ['arial', 'tahoma', 'verdana', 'segoe ui', 'calibri', 'dejavu sans', 'liberation sans', 'helvetica', 'times new roman']
/** Font programs fetched at most while looking for one that writes every character. */
const MAX_FONT_TRIES = 6

const BLACK = rgb(0, 0, 0)
const WHITE = rgb(1, 1, 1)
const GREY = rgb(0.4, 0.4, 0.4)

const LABEL_PT = 7
const LEGEND_PT = 8
const TB_KEY_PT = 6.5
const TB_VALUE_PT = 10

function colorOf(css: string): RGB {
  const c = parseRgb(css)
  return c ? rgb(c[0] / 255, c[1] / 255, c[2] / 255) : BLACK
}

const num = (v: number) => (Math.round(v * 100) / 100).toString()

/** Twice the signed area (y down: positive — clockwise on paper). */
function signedArea(ring: readonly Pt[]): number {
  let a = 0
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]
    const q = ring[(i + 1) % ring.length]
    a += p.x * q.y - q.x * p.y
  }
  return a
}

/** SVG path of rings; `clockwise` — the turn they are given (holes the other way: the nonzero rule leaves them empty). */
function ringsPath(rings: readonly (readonly Pt[])[], clockwise: boolean[]): string {
  return rings
    .map((r, i) => {
      const pts = signedArea(r) > 0 === clockwise[i] ? r : [...r].reverse()
      return `M${pts.map(p => `${num(p.x)} ${num(p.y)}`).join('L')}Z`
    })
    .join('')
}

/** Writes text with the chosen font, or as a picture what it cannot write. */
class TextWriter {
  private set: Set<number>
  private constructor(
    private readonly doc: PDFDocument,
    readonly font: PDFFont,
    private readonly raster?: SheetInput['rasterText']
  ) {
    this.set = new Set(font.getCharacterSet())
  }

  static async create(doc: PDFDocument, texts: readonly string[], i: SheetInput): Promise<TextWriter> {
    const needed = new Set<number>()
    for (const s of texts) for (const ch of s) needed.add(ch.codePointAt(0)!)
    const program = await findFont(i.engine, needed)
    const font = program ? await doc.embedFont(program, { subset: true }) : await doc.embedFont(StandardFonts.Helvetica)
    return new TextWriter(doc, font, i.rasterText)
  }

  can(s: string): boolean {
    for (const ch of s) if (!this.set.has(ch.codePointAt(0)!) && ch !== '\n') return false
    return true
  }

  width(s: string, size: number): number {
    return this.can(s) ? this.font.widthOfTextAtSize(s, size) : s.length * size * 0.55
  }

  /** The text cut with "…" to fit `max`. */
  fit(s: string, size: number, max: number): string {
    if (this.width(s, size) <= max) return s
    const chars = [...s]
    let lo = 0
    let hi = chars.length
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (this.width(chars.slice(0, mid).join('') + '…', size) <= max) lo = mid
      else hi = mid - 1
    }
    return chars.slice(0, lo).join('') + '…'
  }

  /** Text from `x` with its middle at `cy` (page top-down coordinates). */
  async draw(page: PDFPage, s: string, x: number, cy: number, size: number, color: RGB = BLACK, bold = false): Promise<void> {
    if (!s) return
    const H = page.getHeight()
    if (this.can(s)) {
      page.drawText(s, { x, y: H - cy - size * 0.35, size, font: this.font, color })
      return
    }
    if (this.raster) {
      const css = `rgb(${[color.red, color.green, color.blue].map(v => Math.round(v * 255)).join(', ')})`
      const pic = await this.raster(s, size, bold, css)
      const img = await this.doc.embedPng(pic.png)
      page.drawImage(img, { x, y: H - cy - pic.heightPt / 2, width: pic.widthPt, height: pic.heightPt })
      return
    }
    // no picture: what the font has, the rest as "?"
    const safe = [...s].map(ch => (this.set.has(ch.codePointAt(0)!) ? ch : '?')).join('')
    page.drawText(safe, { x, y: H - cy - size * 0.35, size, font: this.font, color })
  }
}

/** The first catalog TrueType font that writes every character needed; else the one that writes most. */
async function findFont(engine: SheetInput['engine'], needed: Set<number>): Promise<Uint8Array | undefined> {
  if (!engine.fontProgram) return undefined
  const ttf = (await engine.fontCatalog?.().catch(() => []) ?? []).filter(f => f.kind === 'ttf').map(f => f.name)
  const names = [...PREFERRED_FONTS.filter(n => ttf.includes(n)), ...ttf.filter(n => !PREFERRED_FONTS.includes(n))]
  let best: { data: Uint8Array; missing: number } | undefined
  let tries = 0
  for (const name of names) {
    if (tries >= MAX_FONT_TRIES) break
    const data = await engine.fontProgram(name).catch(() => undefined)
    if (!data) continue
    tries++
    let missing: number
    try {
      const f = fontkit.create(data) as unknown as { hasGlyphForCodePoint?(cp: number): boolean }
      if (typeof f.hasGlyphForCodePoint !== 'function') continue // a collection (TTC)
      missing = [...needed].filter(cp => !f.hasGlyphForCodePoint!(cp)).length
    } catch {
      continue
    }
    if (!missing) return data
    if (!best || missing < best.missing) best = { data, missing }
  }
  return best?.data
}

/** The PDF of a printed sheet. */
export async function printSheet(i: SheetInput): Promise<Uint8Array> {
  const { project: p, sheet: sh, options: o } = i
  if (!i.engine.exportPdfPage) throw new Error(t('print.noExport'))
  const groups = new Map(p.groups.map(g => [g.id, g]))
  const used = [...new Set(i.lines.map(l => l.groupId))].map(id => groups.get(id)).filter((g): g is DimensionGroup => !!g)
  const { w: W, h: H } = pageSize(o.paper, o.landscape)
  const inLegend = o.legend ? used : []
  const L = sheetLayout(W, H, inLegend.length)
  const area = L.drawing
  const box = fitBox(i.box, area.w / area.h)
  const dr = p.drawings.find(x => x.id === sh.drawingId)
  const title = `${projectName(p)} — ${dr ? drawingTitle(dr) : ''} — ${sh.layoutName}`
  const drawing = await i.engine.exportPdfPage({ box, widthPt: area.w, heightPt: area.h, mono: o.mono, title })
  if (!drawing) throw new Error(t('print.noExport'))

  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  doc.setTitle(title)
  doc.setCreator('QuantLibre')
  doc.setProducer('QuantLibre')
  doc.setCreationDate(i.date ?? new Date())
  const page = doc.addPage([W, H])
  const [embedded] = await doc.embedPdf(drawing.data, [0])
  page.drawPage(embedded, { x: area.x, y: H - area.y - area.h, width: area.w, height: area.h })

  // world → page, top-down
  const toP = (q: Pt): Pt => ({ x: area.x + q.x * drawing.scale + drawing.offsetX, y: area.y + area.h - q.y * drawing.scale - drawing.offsetY })

  // the texts first: the font is chosen for all of them
  const numbers = lineNumbers(p.lines)
  const f = factorOf(p as Project)
  const totals = new Map<string, number>()
  for (const l of i.lines) if (isCounted(l)) totals.set(l.groupId, (totals.get(l.groupId) ?? 0) + l.value * f(l))
  const legendText = (g: DimensionGroup) => `${groupName(g)} — ${fmt(totals.get(g.id) ?? 0, g.kind === 'count' ? 0 : 2)} ${t(`unit.${g.kind}`)}`
  const labelled = o.labels ? i.lines.filter(l => l.points.length && l.method !== 'manual' && groups.has(l.groupId)) : []
  const labels = labelled.map(l => labelText(l, groups.get(l.groupId)!, numbers.get(l.id), o.names))
  const date = (i.date ?? new Date()).toLocaleDateString(intlLocale())
  const cells: [string, string][] = [
    [t('print.tb.project'), projectName(p)],
    [t('print.tb.drawing'), dr ? drawingTitle(dr) : ''],
    [t('print.tb.sheet'), sh.layoutName],
    [t('print.tb.date'), date]
  ]
  const more = (n: number) => t('print.legendMore', { n })
  const tw = await TextWriter.create(doc, [...labels, ...inLegend.map(legendText), ...cells.flat(), more(9), 'QuantLibre…'], i)

  // the measurements, clipped to the drawing area
  page.pushOperators(pushGraphicsState(), rectangle(area.x, H - area.y - area.h, area.w, area.h), clip(), endPath())
  for (const l of i.lines) {
    const g = groups.get(l.groupId)
    if (!g || !l.points.length) continue
    const color = colorOf(g.color)
    if (g.kind === 'count') {
      const m = g.marker ?? DEFAULT_MARKER
      for (const q of l.points) drawMarker(page, m.shape, toP(q), Math.max(5, m.size * 0.75), color)
      continue
    }
    if (isAreaKind(g.kind) && l.points.length > 2) {
      for (const s of lineShapes(l)) {
        const rings = [s.outer, ...s.holes].map(r => r.map(toP))
        page.drawSvgPath(ringsPath(rings, rings.map((_, k) => k === 0)), { x: 0, y: H, color, opacity: 0.22, borderColor: color, borderWidth: 1.2 })
      }
      continue
    }
    const d = `M${l.points.map(toP).map(q => `${num(q.x)} ${num(q.y)}`).join('L')}`
    page.drawSvgPath(d, { x: 0, y: H, borderColor: color, borderWidth: 1.6, borderLineCap: LineCapStyle.Round })
  }

  // labels over the measurements; one that would cover a label placed before is left out
  const placed: Rect[] = []
  for (let k = 0; k < labelled.length; k++) {
    const l = labelled[k]
    const g = groups.get(l.groupId)!
    const at = toP(labelAnchor(l, g))
    const text = tw.fit(labels[k], LABEL_PT, 160)
    const w = tw.width(text, LABEL_PT) + 4
    const h = LABEL_PT + 4
    const dy = g.kind === 'count' ? -Math.max(5, (g.marker ?? DEFAULT_MARKER).size * 0.75) / 2 - h / 2 - 1 : g.kind === 'length' ? -h / 2 - 2 : 0
    const r = { x: at.x - w / 2, y: at.y + dy - h / 2, w, h }
    if (r.x < area.x || r.y < area.y || r.x + r.w > area.x + area.w || r.y + r.h > area.y + area.h) continue
    if (placed.some(b => b.x < r.x + r.w && r.x < b.x + b.w && b.y < r.y + r.h && r.y < b.y + b.h)) continue
    placed.push(r)
    page.drawRectangle({ x: r.x, y: H - r.y - r.h, width: r.w, height: r.h, color: WHITE, opacity: 0.9, borderColor: colorOf(g.color), borderWidth: 0.6 })
    await tw.draw(page, text, r.x + 2, r.y + r.h / 2, LABEL_PT)
  }
  page.pushOperators(popGraphicsState())
  page.drawRectangle({ x: area.x, y: H - area.y - area.h, width: area.w, height: area.h, borderColor: BLACK, borderWidth: 0.7 })

  // the legend (none when it is off: then it has no rows)
  const lg = L.legend
  const room = lg.cols * lg.rows
  const shown = inLegend.length > room ? inLegend.slice(0, Math.max(0, room - 1)) : inLegend
  for (let k = 0; k < shown.length; k++) {
    const g = shown[k]
    const x = lg.x + (k % lg.cols) * lg.cell.w
    const cy = lg.y + 2 * (72 / 25.4) + Math.floor(k / lg.cols) * lg.cell.h + lg.cell.h / 2
    const color = colorOf(g.color)
    if (g.kind === 'count') drawMarker(page, (g.marker ?? DEFAULT_MARKER).shape, { x: x + 4.5, y: cy }, 8, color)
    else page.drawRectangle({ x, y: H - cy - 4.5, width: 9, height: 9, color, opacity: isAreaKind(g.kind) ? 0.5 : 1, borderColor: color, borderWidth: 0.8 })
    await tw.draw(page, tw.fit(legendText(g), LEGEND_PT, lg.cell.w - 18), x + 13, cy, LEGEND_PT)
  }
  if (shown.length < inLegend.length) {
    const k = shown.length
    const cy = lg.y + 2 * (72 / 25.4) + Math.floor(k / lg.cols) * lg.cell.h + lg.cell.h / 2
    await tw.draw(page, more(inLegend.length - shown.length), lg.x + (k % lg.cols) * lg.cell.w + 13, cy, LEGEND_PT, GREY)
  }

  // the title block
  const tb = L.title
  page.drawRectangle({ x: tb.x, y: H - tb.y - tb.h, width: tb.w, height: tb.h, borderColor: BLACK, borderWidth: 0.7 })
  const cw = tb.w / cells.length
  for (let k = 0; k < cells.length; k++) {
    const x = tb.x + k * cw
    if (k) page.drawLine({ start: { x, y: H - tb.y }, end: { x, y: H - tb.y - tb.h }, thickness: 0.7, color: BLACK })
    const [key, value] = cells[k]
    await tw.draw(page, tw.fit(key, TB_KEY_PT, cw - 12), x + 6, tb.y + 9, TB_KEY_PT, GREY)
    await tw.draw(page, tw.fit(value, TB_VALUE_PT, cw - 12), x + 6, tb.y + 28, TB_VALUE_PT, BLACK, true)
  }
  const brand = 'QuantLibre'
  await tw.draw(page, brand, W - L.margin - tw.width(brand, 5.5), H - L.margin / 2, 5.5, GREY)

  return doc.save({ useObjectStreams: true })
}

/** A count marker at `c` (top-down), `size` across: filled in its colour with a white edge; crosses as thick strokes. */
function drawMarker(page: PDFPage, shape: MarkerShape, c: Pt, size: number, color: RGB): void {
  const H = page.getHeight()
  const g = markerGeometry(shape)
  const r = size / 2
  const at = (q: Pt) => `${num(c.x + q.x * r)} ${num(c.y + q.y * r)}`
  if (g.circle) {
    page.drawCircle({ x: c.x, y: H - c.y, size: r, color, borderColor: WHITE, borderWidth: 0.6 })
    return
  }
  if (g.strokes) {
    const d = g.strokes.map(s => `M${s.map(at).join('L')}`).join('')
    const w = Math.max(1.2, size / 5)
    page.drawSvgPath(d, { x: 0, y: H, borderColor: WHITE, borderWidth: w + 1.2, borderLineCap: LineCapStyle.Round })
    page.drawSvgPath(d, { x: 0, y: H, borderColor: color, borderWidth: w, borderLineCap: LineCapStyle.Round })
    return
  }
  page.drawSvgPath(g.polys.map(poly => `M${poly.map(at).join('L')}Z`).join(''), { x: 0, y: H, color, borderColor: WHITE, borderWidth: 0.6 })
}
