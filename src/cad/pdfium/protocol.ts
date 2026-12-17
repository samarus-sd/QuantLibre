// Messages between the app and the PDFium worker (worker.ts). No DOM, no CAD engine.

/** Most pixels of one picture of a PDF page handed over (larger ones are left out). */
export const PDF_MAX_IMAGE_PIXELS = 50e6
/** Most pixels of all pictures of one page. */
export const PDF_MAX_PAGE_IMAGE_PIXELS = 200e6

export type PdfWorkerRequest =
  | { id: number; op: 'open'; data: ArrayBuffer; maxPages: number }
  | { id: number; op: 'page'; doc: number; page: number; annotations: boolean; images: boolean }
  | { id: number; op: 'close'; doc: number }
  | { id: number; op: 'render'; doc: number; page: number; widthPx: number }

export interface PdfOpened {
  doc: number
  pages: number
  /** Page labels of the first `maxPages` pages (null: none). */
  labels: (string | null)[]
  /** FPDF_QL_GetDocumentJson. */
  json: string
}

/** A picture of the page, decoded: RGBA, rows top down. */
export interface PdfPageImage {
  index: number
  width: number
  height: number
  rgba: Uint8ClampedArray
}

export interface PdfExtracted {
  words: Uint32Array
  /** FPDF_QL_GetJson. */
  json: string
  images: PdfPageImage[]
  /** Pictures left out: too large, or not decodable. */
  imagesSkipped: number
  ms: number
}

/** A page drawn as a picture: RGBA, rows top down; null — this build cannot draw pages. */
export type PdfRendered = { width: number; height: number; rgba: Uint8ClampedArray } | null

/** Why a file could not be opened (FPDF_GetLastError). */
export type PdfOpenFailure = 'password' | 'invalid'

export type PdfWorkerResponse =
  | { id: number; ok: true; result: PdfOpened | PdfExtracted | PdfRendered | null }
  | { id: number; ok: false; error: string; failure?: PdfOpenFailure; /** The module trapped: the worker is unusable. */ fatal?: boolean }
