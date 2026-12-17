// What the PDFium worker does (worker.ts runs it off the main thread; tests run it in Node): opens PDF files
// with our PDFium build (vendor/pdfium-ql.mjs, built by pdfium/build.sh; BSD-3-Clause, licences of PDFium and its
// libraries in public/licenses/pdfium.txt) and extracts pages for the importer — vector content as one buffer,
// tables as JSON, pictures decoded to RGBA. Files are untrusted: PDFium parses them inside WebAssembly memory;
// whatever it returns is checked again by core/pdfPage.ts.
import createPdfium, { type PdfiumModule } from './vendor/pdfium-ql.mjs'
import { PDF_MAX_IMAGE_PIXELS, PDF_MAX_PAGE_IMAGE_PIXELS, type PdfExtracted, type PdfOpened, type PdfPageImage, type PdfRendered } from './protocol'

let module: Promise<PdfiumModule> | undefined
let moduleArg: { wasmBinary?: ArrayBuffer | Uint8Array } = {}
const docs = new Map<number, { handle: number; mem: number }>()
let nextDoc = 1

function pdfium(): Promise<PdfiumModule> {
  module ??= createPdfium(moduleArg).then(m => {
    m._FPDF_InitLibrary()
    return m
  })
  return module
}

/** Where the module's WebAssembly comes from when it cannot be fetched (Node: the tests). Before the first call. */
export function configurePdfium(arg: { wasmBinary?: ArrayBuffer | Uint8Array }): void {
  moduleArg = arg
}

const ERR_PASSWORD = 4

export async function open(data: ArrayBuffer, maxPages: number): Promise<PdfOpened> {
  const m = await pdfium()
  const bytes = new Uint8Array(data)
  const mem = m._malloc(bytes.length)
  if (!mem) throw new Error('out of memory')
  m.HEAPU8.set(bytes, mem)
  const handle = m._FPDF_LoadMemDocument(mem, bytes.length, 0)
  if (!handle) {
    const err = m._FPDF_GetLastError()
    m._free(mem)
    throw Object.assign(new Error('cannot open'), { failure: err === ERR_PASSWORD ? 'password' : 'invalid' })
  }
  const pages = m._FPDF_GetPageCount(handle)
  const labels: (string | null)[] = []
  const buf = m._malloc(512)
  for (let i = 0; i < Math.min(pages, maxPages); i++) {
    // UTF-16LE with the terminator; a longer label is left out (null)
    const n = m._FPDF_GetPageLabel(handle, i, buf, 512)
    labels.push(n > 2 && n <= 512 ? m.UTF16ToString(buf) : null)
  }
  m._free(buf)
  const json = m.UTF8ToString(m._FPDF_QL_GetDocumentJson(handle))
  const doc = nextDoc++
  docs.set(doc, { handle, mem })
  return { doc, pages, labels, json }
}

/** A decoded picture as RGBA (FPDF bitmap formats: 1 grey, 2 BGR, 3 BGRx, 4 BGRA). */
function bitmapRgba(m: PdfiumModule, bmp: number): { width: number; height: number; rgba: Uint8ClampedArray } | undefined {
  const width = m._FPDFBitmap_GetWidth(bmp)
  const height = m._FPDFBitmap_GetHeight(bmp)
  const stride = m._FPDFBitmap_GetStride(bmp)
  const format = m._FPDFBitmap_GetFormat(bmp)
  const ptr = m._FPDFBitmap_GetBuffer(bmp)
  const bpp = [0, 1, 3, 4, 4][format] ?? 0
  if (!(width > 0 && height > 0) || !ptr || !bpp || stride < width * bpp) return undefined
  const src = m.HEAPU8
  const out = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    let s = ptr + y * stride
    let d = y * width * 4
    for (let x = 0; x < width; x++, s += bpp, d += 4) {
      if (bpp === 1) {
        out[d] = out[d + 1] = out[d + 2] = src[s]
        out[d + 3] = 255
      } else {
        out[d] = src[s + 2]
        out[d + 1] = src[s + 1]
        out[d + 2] = src[s]
        out[d + 3] = format === 4 ? src[s + 3] : 255
      }
    }
  }
  return { width, height, rgba: out }
}

export async function page(doc: number, index: number, annotations: boolean, wantImages: boolean): Promise<PdfExtracted> {
  const m = await pdfium()
  const d = docs.get(doc)
  if (!d) throw new Error('document is closed')
  const t0 = performance.now()
  const p = m._FPDF_LoadPage(d.handle, index)
  if (!p) throw new Error(`cannot load page ${index + 1}`)
  try {
    const n = m._FPDF_QL_ExtractPage(p, annotations ? 0 : 1)
    if (!n) throw new Error(`cannot read page ${index + 1}`)
    const words = new Uint32Array(m.HEAPU8.buffer, m._FPDF_QL_GetBuffer(), n).slice()
    const json = m.UTF8ToString(m._FPDF_QL_GetJson())
    const images: PdfPageImage[] = []
    let skipped = 0
    if (wantImages) {
      let total = 0
      const count = (JSON.parse(json) as { stats?: { images?: number } }).stats?.images ?? 0
      for (let i = 0; i < count; i++) {
        // the size is checked before anything is decoded (the module's memory only grows); the mask comes with it
        const room = Math.min(PDF_MAX_IMAGE_PIXELS, PDF_MAX_PAGE_IMAGE_PIXELS - total)
        const bmp = room > 0 ? m._FPDF_QL_GetImageBitmap(i, room, 0) : 0
        if (!bmp) {
          skipped++
          continue
        }
        try {
          const px = m._FPDFBitmap_GetWidth(bmp) * m._FPDFBitmap_GetHeight(bmp)
          // PDFium checks the decoded size too; this only keeps the limit if it ever lets one through
          if (px > room) {
            skipped++
            continue
          }
          const img = bitmapRgba(m, bmp)
          if (!img) {
            skipped++
            continue
          }
          total += px
          images.push({ index: i, ...img })
        } finally {
          m._FPDFBitmap_Destroy(bmp)
        }
      }
    }
    return { words, json, images, imagesSkipped: skipped, ms: performance.now() - t0 }
  } finally {
    m._FPDF_QL_Release()
    m._FPDF_ClosePage(p)
  }
}

/** Largest side of a drawn page, pixels. */
const MAX_RENDER_PX = 4096
/** FPDF_ANNOT | FPDF_PRINTING: annotations drawn as printed. */
const RENDER_FLAGS = 0x01 | 0x800

/** A page drawn on white `widthPx` wide (the preview of a print blank). */
export async function render(doc: number, index: number, widthPx: number): Promise<PdfRendered> {
  const m = await pdfium()
  const d = docs.get(doc)
  if (!d) throw new Error('document is closed')
  const p = m._FPDF_LoadPage(d.handle, index)
  if (!p) throw new Error(`cannot load page ${index + 1}`)
  try {
    const wPt = m._FPDF_GetPageWidthF(p)
    const hPt = m._FPDF_GetPageHeightF(p)
    if (!(wPt > 0 && hPt > 0)) return null
    let w = Math.max(1, Math.round(Math.min(widthPx, MAX_RENDER_PX)))
    let h = Math.max(1, Math.round((w * hPt) / wPt))
    if (h > MAX_RENDER_PX) {
      w = Math.max(1, Math.round((w * MAX_RENDER_PX) / h))
      h = MAX_RENDER_PX
    }
    const bmp = m._FPDFBitmap_Create(w, h, 0)
    if (!bmp) return null
    try {
      m._FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xffffffff)
      m._FPDF_RenderPageBitmap(bmp, p, 0, 0, w, h, 0, RENDER_FLAGS)
      return bitmapRgba(m, bmp) ?? null
    } finally {
      m._FPDFBitmap_Destroy(bmp)
    }
  } finally {
    m._FPDF_ClosePage(p)
  }
}

export async function close(doc: number): Promise<null> {
  const d = docs.get(doc)
  if (!d) return null
  const m = await pdfium()
  m._FPDF_CloseDocument(d.handle)
  m._free(d.mem)
  docs.delete(doc)
  return null
}
