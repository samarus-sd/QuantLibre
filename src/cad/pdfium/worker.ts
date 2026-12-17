// The PDFium worker: runs session.ts off the main thread. Everything heavy happens here.
import { close, open, page, render } from './session'
import type { PdfWorkerRequest, PdfWorkerResponse } from './protocol'

self.onmessage = async (e: MessageEvent<PdfWorkerRequest>) => {
  const r = e.data
  const reply = (msg: PdfWorkerResponse, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer)
  try {
    if (r.op === 'open') reply({ id: r.id, ok: true, result: await open(r.data, r.maxPages) })
    else if (r.op === 'page') {
      const result = await page(r.doc, r.page - 1, r.annotations, r.images)
      reply({ id: r.id, ok: true, result }, [result.words.buffer, ...result.images.map(i => i.rgba.buffer)])
    } else if (r.op === 'close') reply({ id: r.id, ok: true, result: await close(r.doc) })
    else if (r.op === 'render') {
      const result = await render(r.doc, r.page, r.widthPx)
      reply({ id: r.id, ok: true, result }, result ? [result.rgba.buffer] : [])
    }
  } catch (err) {
    const failure = (err as { failure?: 'password' | 'invalid' }).failure
    // a trap of the module (out of memory, a bad access) leaves it unusable: the client replaces the worker
    const fatal = err instanceof WebAssembly.RuntimeError
    reply({ id: r.id, ok: false, error: String((err as Error)?.message ?? err), ...(failure ? { failure } : {}), ...(fatal ? { fatal } : {}) })
  }
}
