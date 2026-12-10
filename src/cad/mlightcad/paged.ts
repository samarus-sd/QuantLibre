// PDF files and pictures shown in place of a drawing. A PDF page is imported into the model space of an empty
// document by the PDF plugin of mlightcad (`@mlightcad/cad-pdf-plugin`, MIT; PDF.js inside, Apache-2.0): lines,
// arcs, texts, fills, repeated forms as blocks, embedded pictures as raster images. A picture (PNG, JPEG) becomes
// one raster image. Both are loaded on demand: they cost nothing until a PDF or a picture is opened.
import type { AcApContext } from '@mlightcad/cad-simple-viewer'
import { type AcDbDatabase, AcDbRasterImage, AcDbRasterImageDef, AcGePoint2d, AcGePoint3d } from '@mlightcad/data-model'

import { DEFAULT_IMAGE_DPI, imageDpi, imageHeader, shownImageSize } from '../../core/fileKinds'
import { CadError } from '../engine'

/** An empty drawing in millimetres (INSUNITS 4): the base a PDF page or a picture is put into. */
export const EMPTY_DXF = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1027', '9', '$INSUNITS', '70', '4', '9', '$MEASUREMENT', '70', '1', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', '0', 'ENDSEC', '0', 'EOF', ''].join('\n')

/** Most pages read from one PDF (a larger set is cut: its later pages are not offered). */
export const MAX_PDF_PAGES = 500
/** Longest side of a picture given to the view; a larger one is scaled down (its size on the sheet stays). */
const MAX_IMAGE_SIDE = 8192
/** Most pixels of a picture decoded (an A0 scan at 300 dpi is 140 million): a larger one is refused before it is. */
export const MAX_IMAGE_PIXELS = 150e6

/** Where PDF.js finds its worker, CMaps and standard fonts (served by the app from /pdfjs). */
export interface PdfAssets {
  /** Folder URL ending in `/`. */
  baseUrl: string
}

type PdfJs = typeof import('pdfjs-dist')
type PdfPlugin = typeof import('@mlightcad/cad-pdf-plugin')

let pdfjs: Promise<PdfJs> | undefined
let plugin: Promise<PdfPlugin> | undefined

function urls(a: PdfAssets) {
  return { worker: `${a.baseUrl}pdf.worker.min.mjs`, cMapUrl: `${a.baseUrl}cmaps/`, standardFontDataUrl: `${a.baseUrl}standard_fonts/` }
}

function loadPdfJs(a: PdfAssets): Promise<PdfJs> {
  pdfjs ??= import('pdfjs-dist').then(m => {
    m.GlobalWorkerOptions.workerSrc = urls(a).worker
    return m
  })
  return pdfjs
}

function loadPlugin(a: PdfAssets): Promise<PdfPlugin> {
  // read by the plugin's copy of PDF.js when it loads (see vite.config.ts: pdfWorkerFromApp)
  const g = globalThis as { __qlPdfWorkerSrc?: string; __qlPdfWasmUrl?: string }
  g.__qlPdfWorkerSrc = urls(a).worker
  g.__qlPdfWasmUrl = `${a.baseUrl}wasm/`
  plugin ??= import('@mlightcad/cad-pdf-plugin').then(m => {
    const u = urls(a)
    m.acapPdfSetImportResourceUrls({ cMapUrl: u.cMapUrl, standardFontDataUrl: u.standardFontDataUrl })
    return m
  })
  return plugin
}

/** Pages of a PDF: their number and labels ("A-101", "iii"), if the file gives them. */
export interface PdfPages {
  /** Pages offered (at most `MAX_PDF_PAGES`). */
  count: number
  /** Pages in the file. */
  total: number
  labels?: (string | null)[]
}

/** Count the pages of a PDF (the bytes are copied: PDF.js takes over the buffer it is given). */
export async function readPdfPages(data: ArrayBuffer, a: PdfAssets): Promise<PdfPages> {
  const lib = await loadPdfJs(a)
  const u = urls(a)
  const task = lib.getDocument({
    data: new Uint8Array(data.slice(0)),
    cMapUrl: u.cMapUrl,
    cMapPacked: true,
    standardFontDataUrl: u.standardFontDataUrl,
    // no forms and no fonts loaded: only the page count is wanted
    enableXfa: false,
    disableFontFace: true,
    stopAtErrors: false
  })
  try {
    let doc: Awaited<typeof task.promise>
    try {
      doc = await task.promise
    } catch (e) {
      throw new CadError((e as Error)?.name === 'PasswordException' ? 'pdfPassword' : 'pdfInvalid', {}, { cause: e })
    }
    const labels = await doc.getPageLabels().catch(() => null)
    return { count: Math.min(doc.numPages, MAX_PDF_PAGES), total: doc.numPages, labels: labels ?? undefined }
  } finally {
    await task.destroy()
  }
}

/**
 * Import one page (1-based) into the model space of the document of `context`: 1 PDF point = 25.4/72 mm, the
 * page's lower left corner at the origin. Exploded-text and hatch recognition are off: they took most of the
 * time (140 s vs 1.8 s on an A1 plan) and give nothing to measure by.
 */
export async function importPdfPage(context: AcApContext, data: ArrayBuffer, page: number, a: PdfAssets): Promise<void> {
  const m = await loadPlugin(a)
  await new m.AcApPdfImportConvertor().convert(context, data.slice(0), {
    mode: 'recover',
    pageNumber: page,
    insertionPoint: { x: 0, y: 0 },
    scale: 1,
    recognizeDimensions: false,
    recognizeExplodedText: false,
    recognizeHatches: false
  })
}

/**
 * Put a picture (PNG, JPEG) into model space as one raster image: lower left corner at the origin, its size in
 * millimetres by the resolution the file states (96 dpi if none). A picture larger than the view can take is
 * scaled down for display only. Returns the resolution used.
 */
export async function addPicture(db: AcDbDatabase, name: string, data: ArrayBuffer): Promise<{ dpi: number; stated: boolean; width: number; height: number }> {
  const bytes = new Uint8Array(data)
  const head = imageHeader(bytes)
  if (!head) throw new CadError('pictureInvalid')
  // the size it claims, before anything is decoded: a small file may claim billions of pixels
  const claimed = shownImageSize(head)
  const pixels = claimed.width * claimed.height
  if (pixels > MAX_IMAGE_PIXELS) throw new CadError('pictureTooLarge', { megapixels: Math.round(pixels / 1e6), max: MAX_IMAGE_PIXELS / 1e6 })
  const stated = imageDpi(bytes)
  const dpi = stated ?? DEFAULT_IMAGE_DPI
  const type = bytes[0] === 0x89 ? 'image/png' : 'image/jpeg'
  let blob = new Blob([data], { type })
  let bmp: ImageBitmap
  try {
    // applies the EXIF orientation (the default)
    bmp = await createImageBitmap(blob)
  } catch (e) {
    throw new CadError('pictureInvalid', {}, { cause: e })
  }
  const width = bmp.width
  const height = bmp.height
  let px = { w: width, h: height }
  try {
    const k = Math.min(1, MAX_IMAGE_SIDE / Math.max(bmp.width, bmp.height))
    // redraw a turned photo upright (the view may ignore EXIF) and scale down a large picture
    if (k < 1 || head.orientation !== 1) {
      const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)))
      c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
      blob = await c.convertToBlob(type === 'image/jpeg' ? { type, quality: 0.92 } : { type })
      px = { w: c.width, h: c.height }
    }
  } finally {
    bmp.close()
  }
  const mm = 25.4 / dpi
  const fileName = name.replace(/[^\w.\- ]/g, '_').slice(0, 120) || 'picture'
  const def = new AcDbRasterImageDef()
  def.sourceFileName = fileName
  def.imageSize = new AcGePoint2d(px.w, px.h)
  def.isLoaded = true
  db.objects.imageDefinition.setAt(fileName, def)
  const img = new AcDbRasterImage()
  img.position = new AcGePoint3d(0, 0, 0)
  img.width = width * mm
  img.height = height * mm
  img.imageSize = new AcGePoint2d(px.w, px.h)
  img.image = blob
  img.imageDefId = def.objectId
  db.tables.blockTable.modelSpace.appendEntity(img)
  return { dpi, stated: stated !== undefined, width: width * mm, height: height * mm }
}
