// Where mlightcad's PDF export puts a framed box on a page of a given size. A copy of `computePageLayout` /
// `fitToPage` of @mlightcad/pdf-renderer 1.8.2 (pdf/AcPdfPageLayout.js; not exported by the package) for a
// fixed paper size without margin: the app draws the measurements over the page and must know where the
// drawing went. Check it again whenever pdf-renderer is updated (tests/print.test.ts pins the numbers).
import type { Box } from '../../core/geometry'

/** Padding on each page edge, a share of the page (PDF_PAGE_PADDING_FRACTION). */
export const PDF_PAGE_PADDING = 0.02

export interface PdfPlacement {
  /** PDF points per drawing unit. */
  scale: number
  /** Page point (PDF points, y up) = world × scale + offset. */
  offsetX: number
  offsetY: number
}

/**
 * `ptPerUnit` — PDF points per drawing unit at 1:1 (INSUNITS); the box is fitted inside the page less its
 * padding, centred, and never enlarged past 1:1.
 */
export function pdfPlacement(box: Box, widthPt: number, heightPt: number, ptPerUnit: number): PdfPlacement {
  const w = Math.max(box.maxX - box.minX, 1e-6)
  const h = Math.max(box.maxY - box.minY, 1e-6)
  const usableW = Math.max(widthPt - 2 * widthPt * PDF_PAGE_PADDING, 1e-6)
  const usableH = Math.max(heightPt - 2 * heightPt * PDF_PAGE_PADDING, 1e-6)
  const scale = Math.min(usableW / w, usableH / h, ptPerUnit)
  return {
    scale,
    offsetX: (widthPt - w * scale) / 2 - box.minX * scale,
    offsetY: (heightPt - h * scale) / 2 - box.minY * scale
  }
}
