// A PDF page into the model space of an empty document. The page is read by our PDFium build in a worker
// (cad/pdfium), turned into drawing content by core/pdfPage.ts (millimetres, clipping applied, layers from
// optional content, dashes merged) and built into entities by the entity builder of mlightcad's PDF plugin
// (`@mlightcad/cad-pdf-plugin` 1.8.8, MIT: shape recognition — arcs, circles, ellipses, splines —, solid fills,
// repeated forms as blocks, text runs, dash linetypes, line weights). The plugin's PDF.js reader is not used: its
// builder files are taken from the package's lib folder (not in its exports: the `@pdf-plugin-lib/` alias of
// vite.config.ts and tsconfig.json; check them whenever the plugin is updated).
import { type AcApContext, AcApFontUtil } from '@mlightcad/cad-simple-viewer'
import { AcCmTransparency, type AcDbDatabase, type AcDbEntity, AcDbGradientPatternType, AcDbHatch, AcDbHatchObjectType, AcDbPolyline, AcDbRasterImage, AcDbRasterImageDef, AcDbText, AcGePoint2d, AcGePoint3d, log } from '@mlightcad/data-model'

import { resolveAcApPdfImportOptions } from '@pdf-plugin-lib/AcApPdfImportOptions.js'
import { acapPdfAppendEntities } from '@pdf-plugin-lib/pdfImportAppend.js'
import { acapPdfEnsureTextStyle, acapPdfFitWidthFactor, acapPdfFontFamily } from '@pdf-plugin-lib/pdfImportEntities.js'
import { acapPdfClipBounds, acapPdfFlattenInkOnPaper, acapPdfImagePlacement, PDF_IMAGE_MAX_CANVAS_SIDE } from '@pdf-plugin-lib/pdfImportImages.js'
import { acapPdfBuildPageEntities } from '@pdf-plugin-lib/pdfImportPageEntities.js'
import { acapPdfEmHeightToTextHeight } from '@pdf-plugin-lib/pdfTextHeight.js'
import { acapPdfRemoveTextOutlineTwins, acapPdfTextStrokeBand } from '@pdf-plugin-lib/pdfTextStrokeCoverage.js'
import { applyPdfImportContrastColors, type PdfImportPageContent } from '@pdf-plugin-lib/pdfVectorImport.js'
import { type PdfLayer, type PdfLayerNode, type PdfPageJson, type PdfPageStats, type PdfSubpath, type PdfViewportScale, pdfPageContent, pdfStandardHelvetica } from '../../core/pdfPage'
import { openPdf, PdfOpenError } from '../pdfium/client'
import { CadError } from '../engine'

/** Most pages read from one PDF (a larger set is cut: its later pages are not offered). */
export const MAX_PDF_PAGES = 500

/** Pages of a PDF: their number and labels ("A-101", "iii"), if the file gives them. */
export interface PdfPages {
  /** Pages offered (at most `MAX_PDF_PAGES`). */
  count: number
  /** Pages in the file. */
  total: number
  labels?: (string | null)[]
}

/** What an imported page brought besides its entities. */
export interface PdfPageImport {
  /** Page size as shown, millimetres. */
  width: number
  height: number
  layers: PdfLayer[]
  /** The layer tree of the file (/Order), empty when it has none. */
  tree: PdfLayerNode[]
  viewports: PdfViewportScale[]
  /** `stagesMs`: time to the end of each stage of the build, from its start. */
  stats: PdfPageStats & { entities: number; imagesSkipped: number; extractMs: number; buildMs: number; stagesMs: Record<string, number> }
}

async function openOrFail(data: ArrayBuffer) {
  try {
    return await openPdf(data, MAX_PDF_PAGES)
  } catch (e) {
    if (e instanceof PdfOpenError) throw new CadError(e.failure === 'password' ? 'pdfPassword' : 'pdfInvalid', {}, { cause: e })
    throw e
  }
}

/** Count the pages of a PDF and read their labels. */
export async function readPdfPages(data: ArrayBuffer): Promise<PdfPages> {
  const doc = await openOrFail(data)
  return { count: Math.min(doc.pages, MAX_PDF_PAGES), total: doc.pages, labels: doc.labels }
}

function textFonts(db: AcDbDatabase, entity: AcDbText): { font: string; bigFont: string } {
  const style = db.tables.textStyleTable.resolveAt(entity.styleName || db.textstyle)
  return { font: style?.textStyle.font ?? '', bigFont: style?.textStyle.bigFont ?? '' }
}

/**
 * Text heights and widths as the plugin sets them: a PDF font size is the em square, a CAD mesh (TrueType) font
 * height is the capital letter; the width factor is fitted so the run spans its width on the page.
 */
async function fitTexts(db: AcDbDatabase, texts: { entity: AcDbText; run: { width?: number } }[]): Promise<void> {
  if (!texts.length) return
  const names = new Set<string>()
  for (const { entity } of texts) {
    const f = textFonts(db, entity)
    if (f.font) names.add(f.font)
    if (f.bigFont) names.add(f.bigFont)
  }
  let measured = true
  try {
    await AcApFontUtil.prepareTextMeasurement([...names])
  } catch (e) {
    measured = false
    log.warn('[PdfImport] fonts for text sizes not loaded:', e)
  }
  for (const { entity, run } of texts) {
    const { font, bigFont } = textFonts(db, entity)
    if ((AcApFontUtil.getFontType(font) ?? AcApFontUtil.getCatalogFontType(font)) === 'mesh')
      entity.height = acapPdfEmHeightToTextHeight(entity.height, AcApFontUtil.getFontScaleFactor(font))
    if (measured && run.width !== undefined)
      entity.widthFactor = acapPdfFitWidthFactor(entity.widthFactor, run.width, AcApFontUtil.measureTextWidth(entity.textString, font, entity.height, bigFont))
  }
}

const boxKey = (pts: readonly { x: number; y: number }[]): string => {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const p of pts) {
    x0 = Math.min(x0, p.x)
    y0 = Math.min(y0, p.y)
    x1 = Math.max(x1, p.x)
    y1 = Math.max(y1, p.y)
  }
  return [x0, y0, x1, y1].map(v => Math.round(v * 20)).join(',')
}
const rgb = (hex: string) => parseInt(hex.slice(1), 16)

/**
 * Gradients and transparency of fills, which the plugin's builder draws as solid hatches of one colour. The
 * builder makes one hatch per fill (its subpaths of one paint group), in the order they were painted: the hatch
 * of a fill is the next one with the same box of outline. Fills of the same box — a sheet and a tinted overlay on
 * it — therefore keep their own paints, and a plain fill never takes another one's.
 */
function paintFills(outlines: Map<AcDbEntity, { x: number; y: number }[][]>, subpaths: readonly PdfSubpath[]): void {
  if (!subpaths.some(s => s.filled && (s.gradient || s.fillAlpha !== undefined))) return
  // the fills in paint order, each with all its points
  const groups = new Map<number, PdfSubpath[]>()
  for (const s of subpaths) {
    if (!s.filled || s.paintGroup === undefined) continue
    const g = groups.get(s.paintGroup)
    if (g) g.push(s)
    else groups.set(s.paintGroup, [s])
  }
  const queues = new Map<string, PdfSubpath[]>()
  for (const g of groups.values()) {
    const key = boxKey(g.flatMap(s => s.points))
    const q = queues.get(key)
    if (q) q.push(g[0])
    else queues.set(key, [g[0]])
  }
  for (const [entity, loops] of outlines) {
    if (!(entity instanceof AcDbHatch) || !loops.length) continue
    const s = queues.get(boxKey(loops.flat()))?.shift()
    if (!s || (!s.gradient && s.fillAlpha === undefined)) continue
    if (s.gradient) {
      entity.hatchObjectType = AcDbHatchObjectType.GradientObject
      entity.gradientType = AcDbGradientPatternType.PreDefinedGradient
      entity.gradientName = s.gradient.radial ? 'SPHERICAL' : 'LINEAR'
      entity.gradientAngle = s.gradient.radial ? 0 : s.gradient.angle
      entity.gradientShift = 0
      entity.gradientOneColorMode = false
      entity.gradientStartColor = rgb(s.gradient.c0)
      entity.gradientEndColor = rgb(s.gradient.c1)
    }
    if (s.fillAlpha !== undefined) entity.transparency = new AcCmTransparency(Math.round(Math.max(0, Math.min(1, s.fillAlpha)) * 255))
  }
}

let imageCount = 0

/**
 * Import one page (1-based) into the model space of the document of `context`: millimetres of the paper, the
 * lower left corner of the page as shown at the origin. `images: false` leaves pictures out (comparisons).
 */
export async function importPdfPage(context: AcApContext, data: ArrayBuffer, page: number, opts: { images?: boolean } = {}): Promise<PdfPageImport> {
  const doc = await openOrFail(data)
  const extracted = await doc.page(page, { annotations: true, images: opts.images ?? true })
  const t0 = performance.now()
  const db = context.doc.database
  const reserved = [...db.tables.layerTable.newIterator()].map(l => l.name)
  const pageJson = JSON.parse(extracted.json) as PdfPageJson
  const stagesMs: Record<string, number> = {}
  const stage = (name: string) => (stagesMs[name] = Math.round(performance.now() - t0))
  const read = pdfPageContent(extracted.words, pageJson, doc.json, { reserved })
  const content = applyPdfImportContrastColors(read.content as unknown as PdfImportPageContent, { remapContrastInk: true, paperTone: 'auto' })
  stage('read')
  const options = resolveAcApPdfImportOptions({
    mode: 'recover',
    scale: 1,
    insertionPoint: { x: 0, y: 0 },
    // recognising hatch patterns and exploded text took most of the time and gives nothing to measure by
    recognizeHatches: false,
    recognizeExplodedText: false,
    recognizeDimensions: false
  })
  const styles = new Map<string, string | undefined>()
  const styleFor = (fontId?: string): string | undefined => {
    if (fontId === undefined) return undefined
    if (!styles.has(fontId)) {
      const font = pageJson.fonts[Number(fontId) - 1]
      const name = font?.name?.trim()
      styles.set(fontId, name ? acapPdfEnsureTextStyle(db, pdfStandardHelvetica(font) ? 'Arial' : acapPdfFontFamily(name)) : undefined)
    }
    return styles.get(fontId)
  }
  const built = acapPdfBuildPageEntities(db, content, options, styleFor)
  stage('build')
  paintFills(built.fillOutlines, read.content.subpaths)
  await fitTexts(db, built.textEntities)
  stage('texts')
  let entities: AcDbEntity[] = removeTextTwins(built.entities, built.fillOutlines, built.fillStrokeCompanions)
  stage('twins')

  // pictures: drawn upright with their placement and clip, as the plugin does
  const used = built.usedLayerNames
  const pictures: AcDbEntity[] = []
  const decoded = new Map(extracted.images.map(i => [i.index, i]))
  for (const paint of read.content.images) {
    const img = decoded.get(paint.index)
    if (!img) continue
    try {
      const clip = paint.clipPath !== undefined ? read.content.clipPaths[paint.clipPath] : undefined
      const raster = rasterizePicture(img, paint.toCad, clip)
      if (!raster) continue
      const fileName = `PDF_IMAGE_${++imageCount}.bmp`
      const def = new AcDbRasterImageDef()
      def.sourceFileName = fileName
      def.imageSize = new AcGePoint2d(raster.pixelWidth, raster.pixelHeight)
      def.isLoaded = true
      db.objects.imageDefinition.setAt(fileName, def)
      const e = new AcDbRasterImage()
      e.position = new AcGePoint3d(raster.box.x, raster.box.y, 0)
      e.width = raster.box.width
      e.height = raster.box.height
      e.imageSize = new AcGePoint2d(raster.pixelWidth, raster.pixelHeight)
      e.image = raster.image
      e.imageDefId = def.objectId
      if (paint.layerName) {
        e.layer = paint.layerName
        used.add(paint.layerName)
      }
      pictures.push(e)
    } catch (e) {
      log.warn('[PdfImport] a picture could not be drawn:', e)
    }
  }
  entities = pictures.length ? [...pictures, ...entities] : entities

  stage('pictures')
  // layers: created when used; those the file starts hidden are turned off (unless the drawing had them)
  const svc = context.doc.layerService
  const existed = new Set((used.size ? svc.createLayers([...used]).existed : []).map(n => n.trim().toUpperCase()))
  for (const l of read.layers) if (!l.visible && used.has(l.name) && !existed.has(l.name.trim().toUpperCase())) svc.setLayerOn(l.name, false)
  stage('layers')
  if (entities.length) acapPdfAppendEntities(db.tables.blockTable.modelSpace, entities)
  stage('append')
  return {
    width: read.width,
    height: read.height,
    layers: read.layers.filter(l => used.has(l.name)),
    tree: read.tree,
    viewports: read.viewports,
    stats: { ...read.stats, entities: entities.length, imagesSkipped: extracted.imagesSkipped, extractMs: extracted.ms, buildMs: performance.now() - t0, stagesMs }
  }
}

/**
 * A picture drawn upright with its placement and clip, as the PDF plugin draws it, but kept as an uncompressed
 * bitmap: encoding PNG took over a second for each large scan, and the picture is only shown, never saved.
 */
function rasterizePicture(
  img: { width: number; height: number; rgba: Uint8ClampedArray },
  toCad: { a: number; b: number; c: number; d: number; e: number; f: number },
  clip: readonly (readonly { x: number; y: number }[])[] | undefined
): { image: Blob; box: { x: number; y: number; width: number; height: number }; pixelWidth: number; pixelHeight: number } | undefined {
  const { width, height } = img
  if (!(width > 0 && height > 0) || img.rgba.length !== width * height * 4) return undefined
  const bounds = clip ? acapPdfClipBounds(clip) : undefined
  const placement = acapPdfImagePlacement(toCad, width, height, PDF_IMAGE_MAX_CANVAS_SIDE, bounds)
  if (!placement) return undefined
  const source = document.createElement('canvas')
  source.width = width
  source.height = height
  const sc = source.getContext('2d')
  const canvas = document.createElement('canvas')
  canvas.width = placement.canvasWidth
  canvas.height = placement.canvasHeight
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!sc || !ctx) return undefined
  // ink on transparency is put on paper (as the plugin does)
  acapPdfFlattenInkOnPaper(img.rgba)
  sc.putImageData(new ImageData(img.rgba as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0)
  ctx.imageSmoothingEnabled = true
  if (clip && bounds) {
    const box = placement.box
    const kx = placement.canvasWidth / box.width
    const ky = placement.canvasHeight / box.height
    ctx.beginPath()
    for (const loop of clip) {
      loop.forEach((p, i) => (i ? ctx.lineTo((p.x - box.x) * kx, (box.y + box.height - p.y) * ky) : ctx.moveTo((p.x - box.x) * kx, (box.y + box.height - p.y) * ky)))
      ctx.closePath()
    }
    ctx.clip()
  }
  const [a, b, c, d, e, f] = placement.transform
  ctx.setTransform(a, b, c, d, e, f)
  ctx.drawImage(source, 0, 0, width, height)
  const out = ctx.getImageData(0, 0, placement.canvasWidth, placement.canvasHeight)
  return { image: bmpOf(out), box: placement.box, pixelWidth: placement.canvasWidth, pixelHeight: placement.canvasHeight }
}

/** A 32-bit top-down BMP with an alpha channel (BITMAPV4HEADER, bit fields). */
function bmpOf(img: ImageData): Blob {
  const { width, height, data } = img
  // the pixels start on a 4-byte boundary (two bytes after the headers) so they can be written as words
  const head = 14 + 108 + 2
  const buf = new ArrayBuffer(head + width * height * 4)
  const v = new DataView(buf)
  v.setUint16(0, 0x4d42, true) // BM
  v.setUint32(2, buf.byteLength, true)
  v.setUint32(10, head, true)
  v.setUint32(14, 108, true)
  v.setInt32(18, width, true)
  v.setInt32(22, -height, true) // top-down
  v.setUint16(26, 1, true)
  v.setUint16(28, 32, true)
  v.setUint32(30, 3, true) // BI_BITFIELDS
  v.setUint32(34, width * height * 4, true)
  v.setInt32(38, 2835, true)
  v.setInt32(42, 2835, true)
  v.setUint32(54, 0x00ff0000, true) // red
  v.setUint32(58, 0x0000ff00, true) // green
  v.setUint32(62, 0x000000ff, true) // blue
  v.setUint32(66, 0xff000000, true) // alpha
  v.setUint32(70, 0x73524742, true) // sRGB
  // RGBA → BGRA, four bytes at a time
  const src = new Uint32Array(data.buffer, data.byteOffset, width * height)
  const dst = new Uint32Array(buf, head, width * height)
  for (let i = 0; i < src.length; i++) {
    const p = src[i]
    dst[i] = (p & 0xff00ff00) | ((p & 0xff) << 16) | ((p >>> 16) & 0xff)
  }
  return new Blob([buf], { type: 'image/bmp' })
}

type Bounds = { minX: number; minY: number; maxX: number; maxY: number }

/**
 * Outlines that only repeat a text (a PDF often draws its words both as text and as glyph shapes) are dropped,
 * as the plugin drops them; it compares every shape with every text, which took seconds on pages with hundreds
 * of thousands of shapes. Only the closed shapes and fills near a text are handed to it.
 */
function removeTextTwins(entities: AcDbEntity[], fillOutlines: Map<AcDbEntity, { x: number; y: number }[][]>, companions: Map<AcDbEntity, AcDbEntity[]>): AcDbEntity[] {
  const texts = entities.filter((e): e is AcDbText => e instanceof AcDbText)
  if (!texts.length) return entities
  // the glyph bands of the texts, by cells of a grid
  const bands: Bounds[] = texts.map(t => {
    const b = acapPdfTextStrokeBand(t)
    const pts = [
      [b.minU, b.minV],
      [b.maxU, b.minV],
      [b.maxU, b.maxV],
      [b.minU, b.maxV]
    ].map(([u, v]) => ({ x: b.originX + u * b.cos - v * b.sin, y: b.originY + u * b.sin + v * b.cos }))
    return { minX: Math.min(...pts.map(p => p.x)), minY: Math.min(...pts.map(p => p.y)), maxX: Math.max(...pts.map(p => p.x)), maxY: Math.max(...pts.map(p => p.y)) }
  })
  const sizes = bands.map(b => Math.max(b.maxY - b.minY, 1e-6)).sort((a, b) => a - b)
  const cell = sizes[sizes.length >> 1] * 4
  const grid = new Map<string, Bounds[]>()
  const cells = (b: Bounds, visit: (k: string) => boolean | void) => {
    const x0 = Math.floor(b.minX / cell)
    const x1 = Math.floor(b.maxX / cell)
    const y0 = Math.floor(b.minY / cell)
    const y1 = Math.floor(b.maxY / cell)
    // a shape far larger than a text is no glyph
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 256) return
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) if (visit(`${x},${y}`)) return
  }
  for (const b of bands)
    cells(b, k => {
      const list = grid.get(k)
      if (list) list.push(b)
      else grid.set(k, [b])
    })
  const near = (b: Bounds) => {
    let hit = false
    cells(b, k => (hit = !!grid.get(k)?.some(t => b.minX <= t.maxX && b.maxX >= t.minX && b.minY <= t.maxY && b.maxY >= t.minY)))
    return hit
  }
  const boundsOf = (pts: readonly { x: number; y: number }[]): Bounds => {
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const p of pts) {
      if (p.x < minX) minX = p.x
      if (p.y < minY) minY = p.y
      if (p.x > maxX) maxX = p.x
      if (p.y > maxY) maxY = p.y
    }
    return { minX, minY, maxX, maxY }
  }
  const candidates: AcDbEntity[] = []
  for (const e of entities) {
    let b: Bounds | undefined
    const contours = fillOutlines.get(e)
    if (contours) b = boundsOf(contours.flat())
    else if (e instanceof AcDbPolyline && e.closed) {
      const x = e.geometricExtents
      b = { minX: x.min.x, minY: x.min.y, maxX: x.max.x, maxY: x.max.y }
    }
    if (b && Number.isFinite(b.minX) && near(b)) candidates.push(e)
  }
  if (!candidates.length) return entities
  const asked = new Set(candidates)
  const fills = new Map([...fillOutlines].filter(([h]) => asked.has(h)))
  const strokes = new Map([...companions].filter(([h]) => asked.has(h)))
  const kept = new Set(acapPdfRemoveTextOutlineTwins([...texts, ...candidates], fills, new Map(strokes)))
  const removed = new Set(candidates.filter(e => !kept.has(e)))
  if (!removed.size) return entities
  // the outline strokes of a dropped fill go with it
  for (const h of [...removed]) for (const o of strokes.get(h) ?? []) removed.add(o)
  for (const h of removed) {
    fillOutlines.delete(h)
    companions.delete(h)
  }
  return entities.filter(e => !removed.has(e))
}
