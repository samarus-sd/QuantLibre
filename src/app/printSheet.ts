// Printed sheets as a vector PDF, one page per sheet, laid out by a print template: the drawing as the engine
// exports it (fitted to its area, or at a scale 1:n), the measurements over it in their groups' colours with
// their labels, a legend of the groups with what they add up to on the sheet, the title block with its fields,
// logo, header and footer — or a blank of the company's own under it all. The layers of the drawing and one per
// group of measurements become PDF layers; the page carries its scale (/VP /Measure), so a PDF reader (and
// this program) measures it in real units. Our text is written with a TrueType font of the engine's catalog
// (subset, embedded) that has every character needed; text no font can write goes in as a picture
// (`rasterText`). Loaded on first print.
import fontkit from '@pdf-lib/fontkit'
import {
  clip,
  endPath,
  LineCapStyle,
  PDFDict,
  type PDFFont,
  type PDFImage,
  PDFArray,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFOperator,
  PDFOperatorNames,
  PDFRawStream,
  type PDFEmbeddedPage,
  type PDFPage,
  PDFRef,
  PDFString,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb,
  StandardFonts,
  type RGB
} from 'pdf-lib'

import type { Box } from '../core/geometry'
import { DEFAULT_MARKER, type DimensionGroup, isAreaKind, isCounted, type MarkerShape, type MeasureLine, type PrintTemplate, type Project, type Pt, type ScaleRegion } from '../core/model'
import { factorOf } from '../core/multiplier'
import { drawingTitle, groupName, projectName, sheetName } from '../core/names'
import {
  blankLayout,
  fitBox,
  type PaperSize,
  pageSize,
  parseRgb,
  PT_PER_MM,
  ptPerUnitAt,
  type Rect,
  scaleLabel,
  scaleOf,
  type SheetLayout,
  templateLayout
} from '../core/printLayout'
import { type FieldValues, fillFields, standardTemplate, templateTexts } from '../core/printTemplate'
import { INVALID_LAYER_CHARS } from '../core/pdfPage'
import { regionMetresPerUnit, regionsOf, sheetMetresPerUnit } from '../core/scaleRegions'
import { regionScaleTrust, sheetScaleTrust } from '../core/scaleCheck'
import { lineShapes } from '../core/derived'
import { fmt } from '../core/units'
import type { CadEngine } from '../cad/engine'
import { intlLocale, t } from '../i18n'
import { labelAnchor, labelText, lineNumbers } from './labels'
import { fontsNotEmbedded, makePdfA, type PdfaBreak, pdfaBreaks, reachable } from './pdfa'
import { drawPageView, type PageView, pageView } from './pdfPageView'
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
  /** Print at 1:`scale`; 0 or absent — fit the area. */
  scale?: number
  /** A PDF/A-2b file (for archiving): metadata, colour profile, every font embedded. */
  pdfa?: boolean
  /** Mark each object of the drawing with its handle, type, block and layer (larger file). */
  entityMarks?: boolean
}

export interface PrintSheetRef {
  drawingId: string
  layoutId: string
  layoutName: string
}

/** One sheet to print. */
export interface SheetJob {
  sheet: PrintSheetRef
  /** Measurements shown on the sheet (the zone filter applied). */
  lines: readonly MeasureLine[]
  /**
   * Makes the sheet the engine's active one (when printing several) and gives the part of it to print (world);
   * undefined — nothing to print there (the page is left out).
   */
  prepare(): Promise<Box | undefined>
  /**
   * The revision of the drawing printed, when it is not the current one (an older revision shown); `prepare`
   * may set it, for the revision then shown. Absent — the current revision.
   */
  revisionId?: string
}

export interface PrintInput {
  engine: Pick<CadEngine, 'exportPdfPage' | 'fontProgram' | 'fontCatalog'>
  project: Readonly<Project>
  options: PrintOptions
  /** Layout of the pages; absent — the standard one. */
  template?: PrintTemplate
  /** Bytes of the template's files: its logo (PNG or JPEG) and blank (PDF). */
  files?: { logo?: Uint8Array; blank?: Uint8Array }
  date?: Date
  /** Text as a PNG picture, for text no font can write; without it such text is written with what the font has. */
  rasterText?(text: string, sizePt: number, bold: boolean, color: string): Promise<{ png: Uint8Array; widthPt: number; heightPt: number }>
  /** Called before each sheet (progress). */
  onSheet?(index: number, count: number): void
}

/** One sheet, as before printing several existed. */
export interface SheetInput extends Omit<PrintInput, 'onSheet'> {
  sheet: PrintSheetRef
  lines: readonly MeasureLine[]
  /** The part of the sheet to print (world). */
  box: Box
}

export interface PrintResult {
  pdf: Uint8Array
  /** Pages written. */
  pages: number
  /** Sheets left out: nothing to print there. */
  skipped: string[]
  /** PDF/A: fonts used without their program (a blank's), so the file is not PDF/A. */
  fontsNotEmbedded?: string[]
  /** Sheets asked at a scale but fitted to the paper: what is printed has viewports at different scales. */
  mixedScale?: string[]
  /** Sheets asked at a scale but fitted to the paper: they have no scale. */
  noScale?: string[]
  /** Sheets printed at a scale nobody checked (from the drawing units, a PDF not calibrated). */
  uncheckedScale?: string[]
  /** PDF/A: what else of a blank's keeps the file from being PDF/A. */
  pdfaBreaks?: PdfaBreak[]
  /** PDF/A: what outside the blank (the drawing) keeps the file from being PDF/A. */
  pdfaOther?: { fonts: string[]; breaks: PdfaBreak[] }
  /** PDF/A: texts no embedded font could write and no picture was made of (left out). */
  textsLeftOut?: number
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
const HEADER_PT = 8
const FOOTER_PT = 7
const MM = PT_PER_MM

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
  /** Texts not written: no font and no picture. */
  leftOut = 0
  private constructor(
    private readonly doc: PDFDocument,
    readonly font: PDFFont | undefined,
    private readonly raster?: PrintInput['rasterText']
  ) {
    this.set = new Set(font?.getCharacterSet() ?? [])
  }

  /** `embeddedOnly` — no standard font without its program (PDF/A): with no font found, text goes as pictures. */
  static async create(doc: PDFDocument, texts: readonly string[], i: Pick<PrintInput, 'engine' | 'rasterText'>, embeddedOnly = false): Promise<TextWriter> {
    const needed = new Set<number>()
    for (const s of texts) for (const ch of s) needed.add(ch.codePointAt(0)!)
    const program = await findFont(i.engine, needed)
    const font = program ? await doc.embedFont(program, { subset: true }) : embeddedOnly ? undefined : await doc.embedFont(StandardFonts.Helvetica)
    return new TextWriter(doc, font, i.rasterText)
  }

  can(s: string): boolean {
    if (!this.font) return false
    for (const ch of s) if (!this.set.has(ch.codePointAt(0)!) && ch !== '\n') return false
    return true
  }

  width(s: string, size: number): number {
    return this.can(s) ? this.font!.widthOfTextAtSize(s, size) : s.length * size * 0.55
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
      page.drawText(s, { x, y: H - cy - size * 0.35, size, font: this.font!, color })
      if (bold) page.drawText(s, { x: x + size * 0.03, y: H - cy - size * 0.35, size, font: this.font!, color })
      return
    }
    if (this.raster) {
      const css = `rgb(${[color.red, color.green, color.blue].map(v => Math.round(v * 255)).join(', ')})`
      const pic = await this.raster(s, size, bold, css)
      const img = await this.doc.embedPng(pic.png)
      page.drawImage(img, { x, y: H - cy - pic.heightPt / 2, width: pic.widthPt, height: pic.heightPt })
      return
    }
    if (!this.font) {
      this.leftOut++
      return
    }
    // no picture: what the font has, the rest as "?"
    const safe = [...s].map(ch => (this.set.has(ch.codePointAt(0)!) ? ch : '?')).join('')
    page.drawText(safe, { x, y: H - cy - size * 0.35, size, font: this.font, color })
  }
}

/** The first catalog TrueType font that writes every character needed; else the one that writes most. */
async function findFont(engine: PrintInput['engine'], needed: Set<number>): Promise<Uint8Array | undefined> {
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

/** The current revision label of a drawing ("A" when it was never revised). */
/** The label of the revision printed: `revisionId` when given (an older one shown), else the current one. */
function revisionLabel(p: Readonly<Project>, drawingId: string, revisionId?: string): string {
  const d = p.drawings.find(x => x.id === drawingId)
  if (!d?.revisions?.length) return 'A'
  return (d.revisions.find(r => r.id === (revisionId ?? d.currentRevisionId)) ?? d.revisions.find(r => r.id === d.currentRevisionId) ?? d.revisions[d.revisions.length - 1]).label
}

// ------------------------------------------------------------------------------------- PDF layers
const textOf = (o: unknown): string | undefined => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : undefined)

/**
 * Layers (optional content groups) of the printed document: the drawing's layers as the engine wrote them (one
 * per name and state, shared by the pages), then one per group of measurements. The catalog's /OCProperties lists
 * them in two branches, "Drawing" and "Measurements"; layers the drawing has off stay off. A name that is off in
 * one printed drawing and on in another is two layers, each named with its drawings: one shared layer would hide
 * the layer on every page, or show what a drawing has frozen.
 */
class Layers {
  private byName = new Map<string, PDFRef>()
  /** The drawing's layers by key: the name, with a mark when it is off. */
  private cad: string[] = []
  private groups: string[] = []
  private off = new Set<string>()
  /** Per drawing layer key: its name and the drawings it came from. */
  private cadInfo = new Map<string, { name: string; from: Set<string> }>()
  /** The layers that came with the blank's page (at any depth of it), and whether its file has them off. */
  private blankOcgs: { ref: PDFRef; off: boolean }[] = []
  constructor(private readonly doc: PDFDocument) {}

  /** The blank's page, embedded as `form`: its layers get a branch of their own, as its file has them on or off. */
  blank(source: PDFDocument, form: PDFRef): void {
    const offNames = new Set<string>()
    const d = source.catalog.lookupMaybe(PDFName.of('OCProperties'), PDFDict)?.lookupMaybe(PDFName.of('D'), PDFDict)
    const off = d?.lookupMaybe(PDFName.of('OFF'), PDFArray)
    for (let i = 0; i < (off?.size() ?? 0); i++) {
      const dict = off!.lookup(i)
      const name = dict instanceof PDFDict ? textOf(dict.get(PDFName.of('Name'))) : undefined
      if (name !== undefined) offNames.add(name)
    }
    const ctx = this.doc.context
    const seen = new Set<string>()
    const walk = (v: unknown): void => {
      if (v instanceof PDFRef) {
        if (seen.has(String(v))) return
        seen.add(String(v))
        const o = ctx.lookup(v)
        if (o instanceof PDFDict && String(o.get(PDFName.of('Type'))) === '/OCG') {
          const name = textOf(o.get(PDFName.of('Name')))
          this.blankOcgs.push({ ref: v, off: name !== undefined && offNames.has(name) })
        }
        if (o) walk(o instanceof PDFRawStream ? o.dict : o)
      } else if (v instanceof PDFArray) v.asArray().forEach(walk)
      else if (v instanceof PDFDict) for (const [, x] of v.entries()) walk(x)
    }
    walk(form)
  }

  private ocg(key: string, name = key): PDFRef {
    let ref = this.byName.get(key)
    if (!ref) {
      ref = this.doc.context.register(this.doc.context.obj({ Type: 'OCG', Name: PDFHexString.fromText(name) }))
      this.byName.set(key, ref)
    }
    return ref
  }

  /** The layer of a group of measurements ("Measurements: Floor"). */
  group(name: string): PDFRef {
    // a name a CAD layer may have, so the PDF added as a drawing keeps it
    const key = `${t('print.layer.measurements')} - ${name}`.replace(INVALID_LAYER_CHARS, '_')
    if (!this.groups.includes(key)) this.groups.push(key)
    return this.ocg(key)
  }

  /**
   * The drawing's layers of one embedded page (of the drawing `from`): its form's /Properties point to our OCG
   * of the name in its state there; the source catalog gives their order and which are off.
   */
  adopt(source: PDFDocument, form: PDFDict | undefined, from: string): void {
    const oc = source.catalog.lookupMaybe(PDFName.of('OCProperties'), PDFDict)
    const offNames = new Set<string>()
    const d = oc?.lookupMaybe(PDFName.of('D'), PDFDict)
    const off = d?.lookupMaybe(PDFName.of('OFF'), PDFArray)
    for (let i = 0; i < (off?.size() ?? 0); i++) {
      const dict = off!.lookup(i)
      const name = dict instanceof PDFDict ? textOf(dict.get(PDFName.of('Name'))) : undefined
      if (name !== undefined) offNames.add(name)
    }
    const keyOf = (name: string) => {
      const isOff = offNames.has(name)
      const key = isOff ? `${name}\u0001off` : name
      let info = this.cadInfo.get(key)
      if (!info) {
        info = { name, from: new Set() }
        this.cadInfo.set(key, info)
        this.cad.push(key)
        if (isOff) this.off.add(key)
      }
      info.from.add(from)
      return key
    }
    const ocgs = oc?.lookupMaybe(PDFName.of('OCGs'), PDFArray)
    for (let i = 0; i < (ocgs?.size() ?? 0); i++) {
      const dict = ocgs!.lookup(i)
      const name = dict instanceof PDFDict ? textOf(dict.get(PDFName.of('Name'))) : undefined
      if (name !== undefined) keyOf(name)
    }
    const props = form?.lookupMaybe(PDFName.of('Resources'), PDFDict)?.lookupMaybe(PDFName.of('Properties'), PDFDict)
    if (!props) return
    for (const key of props.keys()) {
      const dict = props.lookup(key)
      if (!(dict instanceof PDFDict)) continue
      if (String(dict.get(PDFName.of('Type'))) !== '/OCG') continue
      const name = textOf(dict.get(PDFName.of('Name')))
      if (name === undefined) continue
      const k = keyOf(name)
      props.set(key, this.ocg(k, name))
    }
  }

  /** Write /OCProperties to the catalog (none when the document has no layers). Every layer is listed, as PDF/A wants. */
  finish(): void {
    const ctx = this.doc.context
    const blank = this.blankOcgs
    if (!this.byName.size && !blank.length) return
    // a name both on and off: each of its layers named with the drawings it is so in
    for (const [key, info] of this.cadInfo) {
      const other = this.off.has(key) ? info.name : `${info.name}\u0001off`
      const ref = this.byName.get(key)
      if (!ref || !this.byName.has(other) || !this.cadInfo.has(other)) continue
      const label = `${info.name} (${[...info.from].join(', ')})`.replace(INVALID_LAYER_CHARS, '_')
      ;(ctx.lookup(ref) as PDFDict).set(PDFName.of('Name'), PDFHexString.fromText(label))
    }
    const refs = (list: string[]) => list.map(n => this.byName.get(n)!).filter(Boolean)
    const order: unknown[] = []
    if (this.cad.length) order.push([PDFHexString.fromText(t('print.layer.drawing')), ...refs(this.cad)])
    if (this.groups.length) order.push([PDFHexString.fromText(t('print.layer.measurements')), ...refs(this.groups)])
    if (blank.length) order.push([PDFHexString.fromText(t('print.layer.blank')), ...blank.map(b => b.ref)])
    const all = [...this.byName.values(), ...blank.map(b => b.ref)]
    const offRefs = [...refs([...this.off]), ...blank.filter(b => b.off).map(b => b.ref)]
    const D: Record<string, unknown> = { Name: PDFHexString.fromText('QuantLibre'), Order: order, ON: all.filter(r => !offRefs.includes(r)) }
    if (offRefs.length) D.OFF = offRefs
    this.doc.catalog.set(PDFName.of('OCProperties'), ctx.register(ctx.obj({ OCGs: all, D } as never)))
  }
}

/** Marked content of a layer on a page: the page's /Properties gets a name for it. */
function beginLayer(page: PDFPage, ocg: PDFRef): void {
  const res = page.node.Resources()!
  let props = res.lookupMaybe(PDFName.of('Properties'), PDFDict)
  if (!props) {
    props = page.doc.context.obj({}) as PDFDict
    res.set(PDFName.of('Properties'), props)
  }
  let key = props.keys().find(k => props!.get(k) === ocg)?.asString().slice(1)
  if (!key) {
    key = `QL${props.keys().length}`
    props.set(PDFName.of(key), ocg)
  }
  page.pushOperators(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [PDFName.of('OC'), PDFName.of(key)]))
}
const endLayer = (page: PDFPage) => page.pushOperators(PDFOperator.of(PDFOperatorNames.EndMarkedContent))

// ------------------------------------------------------------------------------------------ printing
/** The PDF of one printed sheet. */
export async function printSheet(i: SheetInput): Promise<Uint8Array> {
  const r = await printSheets(i, [{ sheet: i.sheet, lines: i.lines, prepare: async () => i.box }])
  if (!r.pages) throw new Error(t('print.noArea'))
  return r.pdf
}

/** Several sheets, one page each, in one PDF. */
export async function printSheets(i: PrintInput, jobs: readonly SheetJob[]): Promise<PrintResult> {
  const { project: p, options: o } = i
  if (!i.engine.exportPdfPage) throw new Error(t('print.noExport'))
  const tpl = i.template ?? standardTemplate()
  const groups = new Map(p.groups.map(g => [g.id, g]))
  const numbers = lineNumbers(p.lines)
  const f = factorOf(p as Project)
  const date = (i.date ?? new Date()).toLocaleDateString(intlLocale())

  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  doc.setCreator('QuantLibre')
  doc.setProducer('QuantLibre')
  doc.setCreationDate(i.date ?? new Date())
  const layers = new Layers(doc)

  let logo: PDFImage | undefined
  if (!tpl.blank && tpl.logo && i.files?.logo) logo = await embedPicture(doc, i.files.logo)
  let blankPage: PDFEmbeddedPage | undefined
  let blankView: PageView | undefined
  if (tpl.blank) {
    if (!i.files?.blank) throw new Error(t('print.blankMissing', { name: tpl.blank.name }))
    // damaged or password-protected: the file is there, it cannot be read
    const bad = () => new Error(t('print.blankBad', { name: tpl.blank!.name }))
    const blankDoc = await PDFDocument.load(i.files.blank, { updateMetadata: false }).catch(() => undefined)
    let count = 0
    try {
      count = blankDoc?.getPageCount() ?? 0
    } catch {
    }
    if (!blankDoc || !count) throw bad()
    const src = blankDoc.getPage(Math.min(tpl.blank.page, count - 1))
    blankView = pageView(src)
    blankPage = await doc.embedPage(src, blankView.box)
    // now, not at save: its objects (layers, colours, fonts) are looked at before
    await blankPage.embed().catch(() => {
      throw bad()
    })
    layers.blank(blankDoc, blankPage.ref)
  }

  const paperSize = tpl.blank ? { w: tpl.blank.widthMm * MM, h: tpl.blank.heightMm * MM } : pageSize(o.paper, o.landscape)
  const paperName = tpl.blank ? `${Math.round(tpl.blank.widthMm)}×${Math.round(tpl.blank.heightMm)}` : o.paper

  // every text first: the font is chosen for all of them
  const used = (job: SheetJob) => [...new Set(job.lines.map(l => l.groupId))].map(id => groups.get(id)).filter((g): g is DimensionGroup => !!g)
  const totalsOf = (job: SheetJob) => {
    const m = new Map<string, number>()
    for (const l of job.lines) if (isCounted(l)) m.set(l.groupId, (m.get(l.groupId) ?? 0) + l.value * f(l))
    return m
  }
  const legendText = (g: DimensionGroup, totals: Map<string, number>) => `${groupName(g)} — ${fmt(totals.get(g.id) ?? 0, g.kind === 'count' ? 0 : 2)} ${t(`unit.${g.kind}`)}`
  const labelled = (job: SheetJob) => (o.labels ? job.lines.filter(l => l.points.length && l.method !== 'manual' && groups.has(l.groupId)) : [])
  const fieldsFor = (job: SheetJob, page: number, scale: string, pages = jobs.length): FieldValues => {
    const dr = p.drawings.find(x => x.id === job.sheet.drawingId)
    return {
      project: projectName(p),
      drawing: dr ? drawingTitle(dr) : '',
      file: dr?.name ?? '',
      sheet: job.sheet.layoutName,
      revision: revisionLabel(p, job.sheet.drawingId, job.revisionId),
      scale,
      date,
      page: String(page),
      pages: String(pages),
      paper: paperName
    }
  }
  const texts: string[] = ['QuantLibre…', t('print.legendMore', { n: 9 }), '≈1:0123456789']
  for (const [k, job] of jobs.entries()) {
    const totals = totalsOf(job)
    if (o.legend) texts.push(...used(job).map(g => legendText(g, totals)))
    texts.push(...labelled(job).map(l => labelText(l, groups.get(l.groupId)!, numbers.get(l.id), o.names)))
    texts.push(...templateTexts(tpl).map(s => fillFields(s, fieldsFor(job, k + 1, ''))))
    // the revision printed is known once the sheet is shown: every label of the drawing's, for the font
    texts.push(...(p.drawings.find(x => x.id === job.sheet.drawingId)?.revisions ?? []).map(r => r.label))
  }
  const tw = await TextWriter.create(doc, texts, i, o.pdfa === true)

  const skipped: string[] = []
  /** Sheets asked at a scale whose printed part has viewports at different scales: fitted to the paper. */
  const mixedScale: string[] = []
  /** Sheets asked at a scale that have none: fitted to the paper. */
  const noScale: string[] = []
  /** Sheets printed at a scale that is not checked (from the drawing units): maybe not at 1:N. */
  const uncheckedScale: string[] = []
  let first = ''
  /** The texts with fields of each printed page, drawn when the number of pages is known (a sheet may be left out). */
  const finishers: ((page: number, pages: number) => Promise<void>)[] = []
  for (const [k, job] of jobs.entries()) {
    i.onSheet?.(k, jobs.length)
    const sh = job.sheet
    const want = await job.prepare()
    if (!want || !(want.maxX > want.minX) || !(want.maxY > want.minY)) {
      skipped.push(sheetName(sh.layoutName))
      continue
    }
    const inLegend = o.legend ? used(job) : []
    const L: SheetLayout = tpl.blank
      ? blankLayout(tpl.blank, inLegend.length)
      : templateLayout(paperSize.w, paperSize.h, { ...tpl, title: tpl.cells.length > 0, logo: !!logo, logoAspect: logo ? logo.width / logo.height : undefined, header: !!tpl.header, footer: !!tpl.footer }, inLegend.length)
    const W = L.w
    const H = L.h
    const area = L.drawing
    const dr = p.drawings.find(x => x.id === sh.drawingId)
    const title = `${projectName(p)} — ${dr ? drawingTitle(dr) : ''} — ${sheetName(sh.layoutName)}`
    first ||= title
    const sheetMpu = sheetMetresPerUnit(p, sh.drawingId, sh.layoutId)
    // scale of the viewports in the print when they share one; several scales — fitted and said so; none — the sheet's
    const regions = regionsOf(p, sh.drawingId, sh.layoutId)
    const inPrint = regionScales(p, regions, want)
    const mixed = inPrint.length > 1
    const mpu = mixed ? 0 : (inPrint[0] ?? sheetMpu)
    if (o.scale && o.scale > 0) {
      // at a scale nobody confirmed (drawing units, a PDF not calibrated) the page is not reliably at 1:N
      const trusts = inPrint.length ? regionsIn(p, regions, want).map(r => regionScaleTrust(p, r)) : [sheetScaleTrust(p, sh.drawingId, sh.layoutId)]
      if (mixed) mixedScale.push(sheetName(sh.layoutName))
      else if (!(mpu > 0)) noScale.push(sheetName(sh.layoutName))
      else if (trusts.includes('unchecked')) uncheckedScale.push(sheetName(sh.layoutName))
    }

    // what the engine is asked for: the area fitted, or a box of the area's size at the scale
    let box: Box
    let ptPerUnit: number | undefined
    if (o.scale && o.scale > 0 && mpu > 0) {
      ptPerUnit = ptPerUnitAt(o.scale, mpu)
      const cx = (want.minX + want.maxX) / 2
      const cy = (want.minY + want.maxY) / 2
      const hw = area.w / ptPerUnit / 2
      const hh = area.h / ptPerUnit / 2
      box = { minX: cx - hw, maxX: cx + hw, minY: cy - hh, maxY: cy + hh }
    } else box = fitBox(want, area.w / area.h)
    const drawing = await i.engine.exportPdfPage({ box, widthPt: area.w, heightPt: area.h, mono: o.mono, title, ...(ptPerUnit ? { ptPerUnit } : {}), ...(o.entityMarks ? { entityMarks: true } : {}) })
    if (!drawing) throw new Error(t('print.noExport'))
    const scaleText = mpu > 0 ? scaleLabel(scaleOf(drawing.scale, mpu)) : ''

    const page = doc.addPage([W, H])
    if (blankPage) drawPageView(page, blankPage, blankView!, W, H)
    const source = await PDFDocument.load(drawing.data, { updateMetadata: false })
    const [embedded] = await doc.embedPdf(source, [0])
    await embedded.embed()
    const form = doc.context.lookup(embedded.ref) as { dict?: PDFDict } | undefined
    layers.adopt(source, form?.dict, dr ? drawingTitle(dr) : sh.layoutName)
    const ix = drawing.insetX ?? 0
    const iy = drawing.insetY ?? 0
    // clipped to the drawing area (a page at a scale reaches past it)
    page.pushOperators(pushGraphicsState(), rectangle(area.x, H - area.y - area.h, area.w, area.h), clip(), endPath())
    page.drawPage(embedded, { x: area.x - ix, y: H - area.y - area.h - iy, width: area.w + 2 * ix, height: area.h + 2 * iy })

    const toP = (q: Pt): Pt => ({ x: area.x + q.x * drawing.scale + drawing.offsetX, y: area.y + area.h - q.y * drawing.scale - drawing.offsetY })

    for (const l of job.lines) {
      const g = groups.get(l.groupId)
      if (!g || !l.points.length) continue
      beginLayer(page, layers.group(groupName(g)))
      const color = colorOf(g.color)
      if (g.kind === 'count') {
        const m = g.marker ?? DEFAULT_MARKER
        for (const q of l.points) drawMarker(page, m.shape, toP(q), Math.max(5, m.size * 0.75), color)
      } else if (isAreaKind(g.kind) && l.points.length > 2) {
        for (const s of lineShapes(l)) {
          const rings = [s.outer, ...s.holes].map(r => r.map(toP))
          page.drawSvgPath(ringsPath(rings, rings.map((_, n) => n === 0)), { x: 0, y: H, color, opacity: 0.22, borderColor: color, borderWidth: 1.2 })
        }
      } else {
        const d = `M${l.points.map(toP).map(q => `${num(q.x)} ${num(q.y)}`).join('L')}`
        page.drawSvgPath(d, { x: 0, y: H, borderColor: color, borderWidth: 1.6, borderLineCap: LineCapStyle.Round })
      }
      endLayer(page)
    }

    // labels over the measurements; one that would cover a label placed before is left out
    const placed: Rect[] = []
    for (const l of labelled(job)) {
      const g = groups.get(l.groupId)!
      const at = toP(labelAnchor(l, g))
      const text = tw.fit(labelText(l, g, numbers.get(l.id), o.names), LABEL_PT, 160)
      const w = tw.width(text, LABEL_PT) + 4
      const h = LABEL_PT + 4
      const dy = g.kind === 'count' ? -Math.max(5, (g.marker ?? DEFAULT_MARKER).size * 0.75) / 2 - h / 2 - 1 : g.kind === 'length' ? -h / 2 - 2 : 0
      const r = { x: at.x - w / 2, y: at.y + dy - h / 2, w, h }
      if (r.x < area.x || r.y < area.y || r.x + r.w > area.x + area.w || r.y + r.h > area.y + area.h) continue
      if (placed.some(b => b.x < r.x + r.w && r.x < b.x + b.w && b.y < r.y + r.h && r.y < b.y + b.h)) continue
      placed.push(r)
      beginLayer(page, layers.group(groupName(g)))
      page.drawRectangle({ x: r.x, y: H - r.y - r.h, width: r.w, height: r.h, color: WHITE, opacity: 0.9, borderColor: colorOf(g.color), borderWidth: 0.6 })
      await tw.draw(page, text, r.x + 2, r.y + r.h / 2, LABEL_PT)
      endLayer(page)
    }
    page.pushOperators(popGraphicsState())
    if (!blankPage) page.drawRectangle({ x: area.x, y: H - area.y - area.h, width: area.w, height: area.h, borderColor: BLACK, borderWidth: 0.7 })

    // the scale of the page: the drawing area at the sheet's scale, its scale regions (viewports) at theirs
    const vps: { box: Box; metresPerPt: number; name: string }[] = []
    const pageBox = (b: Box): Box => {
      const a = toP({ x: b.minX, y: b.minY })
      const c = toP({ x: b.maxX, y: b.maxY })
      const x0 = Math.max(area.x, Math.min(a.x, c.x))
      const x1 = Math.min(area.x + area.w, Math.max(a.x, c.x))
      const y0 = Math.max(area.y, Math.min(a.y, c.y))
      const y1 = Math.min(area.y + area.h, Math.max(a.y, c.y))
      return { minX: x0, maxX: x1, minY: H - y1, maxY: H - y0 }
    }
    if (sheetMpu > 0) vps.push({ box: { minX: area.x, maxX: area.x + area.w, minY: H - area.y - area.h, maxY: H - area.y }, metresPerPt: sheetMpu / drawing.scale, name: sh.layoutName })
    for (const r of regions) {
      const rm = regionMetresPerUnit(p, r)
      if (!rm || r.polygon.length < 3) continue
      const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
      for (const q of r.polygon) {
        b.minX = Math.min(b.minX, q.x)
        b.minY = Math.min(b.minY, q.y)
        b.maxX = Math.max(b.maxX, q.x)
        b.maxY = Math.max(b.maxY, q.y)
      }
      const pb = pageBox(b)
      if (pb.maxX - pb.minX > 1 && pb.maxY - pb.minY > 1) vps.push({ box: pb, metresPerPt: rm / drawing.scale, name: r.name ?? sh.layoutName })
    }
    if (vps.length) writeViewports(doc, page, vps)

    const lg = L.legend
    const room = lg.cols * lg.rows
    const shown = inLegend.length > room ? inLegend.slice(0, Math.max(0, room - 1)) : inLegend
    const totals = totalsOf(job)
    const rowY = (n: number) => lg.y + 2 * MM + Math.floor(n / lg.cols) * lg.cell.h + lg.cell.h / 2
    for (let n = 0; n < shown.length; n++) {
      const g = shown[n]
      const x = lg.x + (n % lg.cols) * lg.cell.w
      const cy = rowY(n)
      const color = colorOf(g.color)
      if (g.kind === 'count') drawMarker(page, (g.marker ?? DEFAULT_MARKER).shape, { x: x + 4.5, y: cy }, 8, color)
      else page.drawRectangle({ x, y: H - cy - 4.5, width: 9, height: 9, color, opacity: isAreaKind(g.kind) ? 0.5 : 1, borderColor: color, borderWidth: 0.8 })
      await tw.draw(page, tw.fit(legendText(g, totals), LEGEND_PT, lg.cell.w - 18), x + 13, cy, LEGEND_PT)
    }
    if (room && shown.length < inLegend.length) {
      const n = shown.length
      await tw.draw(page, t('print.legendMore', { n: inLegend.length - shown.length }), lg.x + (n % lg.cols) * lg.cell.w + 13, rowY(n), LEGEND_PT, GREY)
    }

    finishers.push(async (pageNo, pagesNo) => {
      const fields = fieldsFor(job, pageNo, scaleText, pagesNo)
      if (tpl.blank) {
        for (const x of tpl.blank.texts) {
          const s = fillFields(x.text, fields)
          if (!s) continue
          const w = tw.width(s, x.size)
          const left = x.x * MM - (x.align === 'center' ? w / 2 : x.align === 'right' ? w : 0)
          await tw.draw(page, s, left, x.y * MM + x.size * 0.6, x.size, BLACK, !!x.bold)
        }
      } else {
        await titleBlock(page, tw, L, tpl, fields, logo)
        if (L.header && tpl.header) await tw.draw(page, tw.fit(fillFields(tpl.header, fields), HEADER_PT, L.header.w), L.header.x, L.header.y + L.header.h / 2 - 1, HEADER_PT)
        if (L.footer && tpl.footer) await tw.draw(page, tw.fit(fillFields(tpl.footer, fields), FOOTER_PT, L.footer.w - 60), L.footer.x, L.footer.y + L.footer.h / 2 + 1, FOOTER_PT, GREY)
        // in the bottom margin, when there is one it fits in (5.5 pt text centred in it)
        const brand = 'QuantLibre'
        if (L.margin >= 7) await tw.draw(page, brand, W - L.margin - tw.width(brand, 5.5), H - L.margin / 2, 5.5, GREY)
      }
    })
  }
  for (const [n, finish] of finishers.entries()) await finish(n + 1, finishers.length)
  layers.finish()
  const docTitle = jobs.length === 1 ? first : projectName(p)
  doc.setTitle(docTitle)
  const pages = doc.getPageCount()
  if (!pages) return { pdf: new Uint8Array(), pages, skipped }
  if (!o.pdfa) return { pdf: await doc.save({ useObjectStreams: true }), pages, skipped, ...(mixedScale.length ? { mixedScale } : {}), ...(noScale.length ? { noScale } : {}), ...(uncheckedScale.length ? { uncheckedScale } : {}) }
  makePdfA(doc, docTitle, i.date ?? new Date())
  // what keeps the file from being PDF/A, found in the blank and elsewhere (the drawing, our own)
  const inBlank = blankPage ? reachable(doc, blankPage.ref) : new Set<string>()
  const blankOnly = (r: PDFRef) => inBlank.has(String(r))
  const notBlank = (r: PDFRef) => !inBlank.has(String(r))
  const missing = fontsNotEmbedded(doc, blankOnly)
  const breaks = pdfaBreaks(doc, blankOnly)
  const other = { fonts: fontsNotEmbedded(doc, notBlank), breaks: pdfaBreaks(doc, notBlank) }
  return {
    pdf: await doc.save({ useObjectStreams: true }),
    pages,
    skipped,
    ...(missing.length ? { fontsNotEmbedded: missing } : {}),
    ...(breaks.length ? { pdfaBreaks: breaks } : {}),
    ...(other.fonts.length || other.breaks.length ? { pdfaOther: other } : {}),
    ...(mixedScale.length ? { mixedScale } : {}),
    ...(noScale.length ? { noScale } : {}),
    ...(uncheckedScale.length ? { uncheckedScale } : {}),
    ...(tw.leftOut ? { textsLeftOut: tw.leftOut } : {})
  }
}

/**
 * The scales (metres per unit) of the scale regions that overlap `box`, each once (0.1 % apart counts as the
 * same): one — the print is at it; several — there is no one scale.
 */
export function regionScales(p: Pick<Project, 'scales' | 'drawings'>, regions: readonly ScaleRegion[], box: Box): number[] {
  const out: number[] = []
  for (const r of regionsIn(p, regions, box)) {
    const m = regionMetresPerUnit(p, r)!
    if (!out.some(x => Math.abs(x - m) <= x * 0.001)) out.push(m)
  }
  return out
}

/** The scale regions with a scale that overlap `box`. */
function regionsIn(p: Pick<Project, 'scales' | 'drawings'>, regions: readonly ScaleRegion[], box: Box): ScaleRegion[] {
  return regions.filter(r => {
    if (!regionMetresPerUnit(p, r) || r.polygon.length < 3) return false
    const xs = r.polygon.map(q => q.x)
    const ys = r.polygon.map(q => q.y)
    return !(Math.max(...xs) <= box.minX || Math.min(...xs) >= box.maxX || Math.max(...ys) <= box.minY || Math.min(...ys) >= box.maxY)
  })
}

/** The title block: its cells by their width shares, captions grey and small, values bold; the logo at the left. */
async function titleBlock(page: PDFPage, tw: TextWriter, L: SheetLayout, tpl: PrintTemplate, fields: FieldValues, logo: PDFImage | undefined): Promise<void> {
  const tb = L.title
  if (!(tb.h > 0) || !tpl.cells.length) return
  const H = page.getHeight()
  page.drawRectangle({ x: tb.x, y: H - tb.y - tb.h, width: tb.w, height: tb.h, borderColor: BLACK, borderWidth: 0.7 })
  let x = tb.x
  if (logo && L.logo) {
    const r = L.logo
    const k = Math.min(r.w / logo.width, r.h / logo.height)
    const w = logo.width * k
    page.drawImage(logo, { x: r.x, y: H - r.y - r.h + (r.h - logo.height * k) / 2, width: w, height: logo.height * k })
    x = r.x + w + 1 * MM
    page.drawLine({ start: { x, y: H - tb.y }, end: { x, y: H - tb.y - tb.h }, thickness: 0.7, color: BLACK })
  }
  const total = tpl.cells.reduce((a, c) => a + (c.width ?? 1), 0)
  const free = tb.x + tb.w - x
  const keyY = tb.y + Math.min(9, tb.h * 0.28)
  const valueY = tb.y + Math.max(tb.h * 0.62, Math.min(28, tb.h - 6))
  for (const [n, c] of tpl.cells.entries()) {
    const cw = (free * (c.width ?? 1)) / total
    if (n) page.drawLine({ start: { x, y: H - tb.y }, end: { x, y: H - tb.y - tb.h }, thickness: 0.7, color: BLACK })
    const key = fillFields(c.label, fields)
    const value = fillFields(c.value, fields)
    if (key) await tw.draw(page, tw.fit(key, TB_KEY_PT, cw - 12), x + 6, keyY, TB_KEY_PT, GREY)
    await tw.draw(page, tw.fit(value, TB_VALUE_PT, cw - 12), x + 6, key ? valueY : tb.y + tb.h / 2, TB_VALUE_PT, BLACK, true)
    x += cw
  }
}

/** A PNG or JPEG picture (anything else: none). */
async function embedPicture(doc: PDFDocument, data: Uint8Array): Promise<PDFImage | undefined> {
  try {
    if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return await doc.embedPng(data)
    if (data[0] === 0xff && data[1] === 0xd8) return await doc.embedJpg(data)
  } catch {
  }
  return undefined
}

/**
 * The page's viewports with a rectilinear measure (/VP, ISO 32000 12.9): a PDF reader measures inside each of
 * them in metres; the later ones (scale regions) are over the first (the drawing area).
 */
function writeViewports(doc: PDFDocument, page: PDFPage, vps: { box: Box; metresPerPt: number; name: string }[]): void {
  const ctx = doc.context
  const list = vps.map(v => {
    // a millimetre of paper is this many millimetres of the real thing
    const ratio = scaleLabel(v.metresPerPt * 1000 * MM) || '1:1'
    return ctx.obj({
      Type: 'Viewport',
      BBox: [v.box.minX, v.box.minY, v.box.maxX, v.box.maxY].map(x => Math.round(x * 100) / 100),
      Name: PDFHexString.fromText(v.name),
      Measure: {
        Type: 'Measure',
        Subtype: 'RL',
        R: PDFString.of(ratio),
        X: [{ Type: 'NumberFormat', U: PDFString.of('m'), C: v.metresPerPt, D: 1000 }],
        D: [{ Type: 'NumberFormat', U: PDFString.of('m'), C: 1, D: 1000 }],
        A: [{ Type: 'NumberFormat', U: PDFString.of('sq m'), C: 1, D: 100 }]
      }
    } as never)
  })
  page.node.set(PDFName.of('VP'), ctx.obj(list))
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
