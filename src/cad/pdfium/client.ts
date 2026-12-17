// The app's side of the PDFium worker: open a PDF once, read its pages from it. The worker starts on the first
// PDF and stops after a minute without work (WebAssembly memory only grows: stopping gives it back).
import type { PdfDocJson } from '../../core/pdfPage'
import type { PdfExtracted, PdfOpened, PdfOpenFailure, PdfRendered, PdfWorkerRequest, PdfWorkerResponse } from './protocol'

/** A PDF that PDFium could not open. */
export class PdfOpenError extends Error {
  constructor(readonly failure: PdfOpenFailure) {
    super(`PDF: ${failure}`)
  }
}

export interface PdfDocument {
  pages: number
  labels: (string | null)[]
  json: PdfDocJson
  /** One page (1-based). */
  page(n: number, opts?: { annotations?: boolean; images?: boolean }): Promise<PdfExtracted>
  /** One page (1-based) drawn on white, `widthPx` wide; null — this build cannot draw pages. */
  render(n: number, widthPx: number): Promise<PdfRendered>
}

type Request = PdfWorkerRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never

const IDLE_MS = 60_000
/** Files kept open (the shown one and one compared with it). */
const KEEP_OPEN = 2

let worker: Worker | undefined
let nextId = 1
const pending = new Map<number, { resolve(v: unknown): void; reject(e: unknown): void }>()
let idle: ReturnType<typeof setTimeout> | undefined
const open: { data: ArrayBuffer; doc: Promise<PdfOpened> }[] = []

function stop(): void {
  worker?.terminate()
  worker = undefined
  open.length = 0
  for (const p of pending.values()) p.reject(new Error('PDF worker stopped'))
  pending.clear()
}

function call<T>(req: Request, transfer: Transferable[] = []): Promise<T> {
  if (!worker) {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'pdfium' })
    worker.onmessage = (e: MessageEvent<PdfWorkerResponse>) => {
      const r = e.data
      const p = pending.get(r.id)
      if (!p) return
      pending.delete(r.id)
      if (r.ok) p.resolve(r.result)
      else p.reject(r.failure ? new PdfOpenError(r.failure) : new Error(r.error))
      // the module failed: a fresh worker for the next call (the files open in this one are gone with it)
      if (!r.ok && r.fatal) return stop()
      if (!pending.size) idle = setTimeout(stop, IDLE_MS)
    }
    worker.onerror = e => {
      const err = new Error(`PDF worker failed: ${e.message}`)
      for (const p of pending.values()) p.reject(err)
      pending.clear()
      stop()
    }
  }
  clearTimeout(idle)
  const id = nextId++
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
    worker!.postMessage({ ...req, id }, transfer)
  })
}

/** Open a PDF (the same bytes again reuse the open file). The bytes are copied: the caller keeps its own. */
export async function openPdf(data: ArrayBuffer, maxPages: number): Promise<PdfDocument> {
  let entry = open.find(o => o.data === data)
  if (!entry) {
    const copy = data.slice(0)
    entry = { data, doc: call<PdfOpened>({ op: 'open', data: copy, maxPages }, [copy]) }
    open.unshift(entry)
    for (const old of open.splice(KEEP_OPEN)) void old.doc.then(d => call({ op: 'close', doc: d.doc })).catch(() => undefined)
    entry.doc.catch(() => {
      const at = open.indexOf(entry!)
      if (at >= 0) open.splice(at, 1)
    })
  }
  const d = await entry.doc
  return {
    pages: d.pages,
    labels: d.labels,
    json: JSON.parse(d.json) as PdfDocJson,
    page: (n, opts) => call<PdfExtracted>({ op: 'page', doc: d.doc, page: n, annotations: opts?.annotations ?? true, images: opts?.images ?? true }),
    render: (n, widthPx) => call<PdfRendered>({ op: 'render', doc: d.doc, page: n - 1, widthPx })
  }
}

/**
 * A page (from 0) of a PDF drawn on white, `widthPx` wide; undefined — it cannot be drawn. The file is opened for
 * this alone and closed after: it does not push the PDFs kept open for drawings out (a page being read from one
 * would fail).
 */
export async function renderPdfPage(data: ArrayBuffer, page: number, widthPx: number): Promise<{ width: number; height: number; rgba: Uint8ClampedArray } | undefined> {
  const copy = data.slice(0)
  const d = await call<PdfOpened>({ op: 'open', data: copy, maxPages: 1 }, [copy])
  try {
    if (page < 0 || page >= d.pages) return undefined
    return (await call<PdfRendered>({ op: 'render', doc: d.doc, page, widthPx })) ?? undefined
  } finally {
    void call({ op: 'close', doc: d.doc }).catch(() => undefined)
  }
}
