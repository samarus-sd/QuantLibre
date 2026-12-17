// A page of a PDF as a reader shows it: its crop box (inside the media box), turned by its /Rotate. A blank saved
// in landscape is often a portrait page with /Rotate 90; drawn by its media box alone it would come out sideways
// and larger than the preview (which PDFium draws as shown).
import { degrees, type PDFEmbeddedPage, type PDFPage } from 'pdf-lib'

export interface PageView {
  /** The part of the page shown (default user space). */
  box: { left: number; bottom: number; right: number; top: number }
  /** Clockwise turn when shown. */
  rotate: 0 | 90 | 180 | 270
  /** The size shown (pt). */
  width: number
  height: number
}

export function pageView(page: PDFPage): PageView {
  const m = page.getMediaBox()
  const c = page.getCropBox()
  let left = Math.max(m.x, c.x)
  let bottom = Math.max(m.y, c.y)
  let right = Math.min(m.x + m.width, c.x + c.width)
  let top = Math.min(m.y + m.height, c.y + c.height)
  // a crop box outside the media box: the media box
  if (!(right > left && top > bottom)) ({ left, bottom, right, top } = { left: m.x, bottom: m.y, right: m.x + m.width, top: m.y + m.height })
  const a = Math.round((((page.getRotation().angle % 360) + 360) % 360) / 90) % 4
  const rotate = (a * 90) as PageView['rotate']
  const w = right - left
  const h = top - bottom
  return { box: { left, bottom, right, top }, rotate, width: a % 2 ? h : w, height: a % 2 ? w : h }
}

/** Draw an embedded page (embedded with `view.box`) over a whole `W`×`H` page, turned as it is shown. */
export function drawPageView(target: PDFPage, page: PDFEmbeddedPage, view: PageView, W: number, H: number): void {
  const side = view.rotate === 90 || view.rotate === 270
  const width = side ? H : W
  const height = side ? W : H
  const at = { 0: [0, 0], 90: [0, H], 180: [W, H], 270: [W, 0] }[view.rotate]
  target.drawPage(page, { x: at[0], y: at[1], width, height, rotate: degrees(-view.rotate) })
}
