// A page of a drawing database exported to PDF by mlightcad's renderer: MlightcadEngine.exportPdfPage without the
// engine around it (no view, no fonts of its own), so the tests can run it on a database built in Node.
import type { AcDbDatabase } from '@mlightcad/data-model'
import type { AcGiFontMapping } from '@mlightcad/data-model'
import type { PdfPage, PdfPageRequest } from '../engine'
import { PDF_PAGE_PADDING, pdfPlacement } from './pdfLayout'

export interface PdfExportContext {
  /** Block table record of the space to export (model space or a layout). */
  blockId: string
  fontMapping?: AcGiFontMapping
  textFontResolver?: (name: string) => Promise<Uint8Array | undefined> | Uint8Array | undefined
}

export async function exportDrawingPage(db: AcDbDatabase, r: PdfPageRequest, c: PdfExportContext): Promise<PdfPage> {
  // the PDF packages are loaded on the first print only
  const [core, renderer] = await Promise.all([import('@mlightcad/cad-pdf-core'), import('@mlightcad/pdf-renderer')])
  const fitBox = { min: { x: r.box.minX, y: r.box.minY }, max: { x: r.box.maxX, y: r.box.maxY } }
  // the renderer takes INSUNITS, 4 (mm) when the drawing has none (see createConfiguredRenderer)
  const unitPt = renderer.drawingUnitsToPdfPoints(db.insunits ?? 4)
  // an exact scale: a page larger by the renderer's padding, so the box fills the page asked for; past 1:1 of
  // the drawing's units (which the renderer never goes) a page `enlarge` times smaller, drawn larger by the caller
  const exact = r.ptPerUnit !== undefined && r.ptPerUnit > 0
  const grow = exact ? 1 / (1 - 2 * PDF_PAGE_PADDING) : 1
  const enlarge = exact && r.ptPerUnit! > unitPt ? r.ptPerUnit! / unitPt : 1
  const wPt = r.widthPt * grow
  const hPt = r.heightPt * grow
  const options = core.acexPdfBuildRendererOptions(db, {
    title: r.title,
    modelSpaceFit: 'display',
    displayBox: fitBox,
    exportLayouts: false,
    textMode: 'text',
    colorMode: r.mono ? 'monochrome' : 'color',
    ...(c.fontMapping ? { fontMapping: c.fontMapping } : {}),
    ...(c.textFontResolver ? { textFontResolver: c.textFontResolver } : {})
  })
  const data = await renderer.exportDatabaseToPdf(db, {
    ...options,
    blockId: c.blockId,
    paper: { widthMm: wPt / enlarge / renderer.PDF_POINTS_PER_MM, heightMm: hPt / enlarge / renderer.PDF_POINTS_PER_MM },
    fitBox,
    // repeated blocks drawn once (a local patch of the renderer, patches/), and on request what each object is
    blockForms: true,
    embedEntityMarkedContent: r.entityMarks === true
  })
  const at = pdfPlacement(r.box, wPt / enlarge, hPt / enlarge, unitPt)
  if (!exact) return { data, ...at }
  const insetX = (wPt - r.widthPt) / 2
  const insetY = (hPt - r.heightPt) / 2
  return { data, scale: at.scale * enlarge, offsetX: at.offsetX * enlarge - insetX, offsetY: at.offsetY * enlarge - insetY, insetX, insetY }
}
