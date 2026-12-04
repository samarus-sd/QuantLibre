// The parts of a printed sheet: paper, the drawing area, the legend under it and the title block at the
// bottom. Sizes in PDF points, rectangles from the page's top left corner (y down). Pure.
import type { Box } from './geometry'

/** Points per millimetre. */
export const PT_PER_MM = 72 / 25.4

/** Paper sizes, millimetres, portrait. */
export const PAPER_MM = {
  A4: [210, 297],
  A3: [297, 420],
  A2: [420, 594],
  A1: [594, 841],
  A0: [841, 1189],
  Letter: [215.9, 279.4],
  Tabloid: [279.4, 431.8]
} as const satisfies Record<string, readonly [number, number]>

export type PaperSize = keyof typeof PAPER_MM

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface SheetLayout {
  /** Page size. */
  w: number
  h: number
  margin: number
  drawing: Rect
  /** The legend: `cols × rows` cells of `cell` size from the rectangle's top left; no rows — no legend. */
  legend: Rect & { cols: number; rows: number; cell: { w: number; h: number } }
  title: Rect
}

const MM = PT_PER_MM
/** At most this many rows of legend: the drawing keeps the page. */
export const LEGEND_MAX_ROWS = 6

/** Page size in points. */
export function pageSize(paper: PaperSize, landscape: boolean): { w: number; h: number } {
  const [a, b] = PAPER_MM[paper]
  const [w, h] = landscape ? [Math.max(a, b), Math.min(a, b)] : [Math.min(a, b), Math.max(a, b)]
  return { w: w * MM, h: h * MM }
}

/** The parts of a page `w × h` with a legend of `items` groups (none when 0). */
export function sheetLayout(w: number, h: number, items: number): SheetLayout {
  const margin = 8 * MM
  const titleH = 16 * MM
  const cellW = 70 * MM
  const rowH = 5 * MM
  const inner = w - 2 * margin
  const cols = Math.max(1, Math.floor(inner / cellW))
  const rows = Math.min(LEGEND_MAX_ROWS, Math.ceil(items / cols))
  const legendH = rows ? rows * rowH + 3 * MM : 0
  const title = { x: margin, y: h - margin - titleH, w: inner, h: titleH }
  const legend = { x: margin, y: title.y - legendH, w: inner, h: legendH, cols, rows, cell: { w: inner / cols, h: rowH } }
  const drawing = { x: margin, y: margin, w: inner, h: Math.max(10 * MM, legend.y - margin) }
  return { w, h, margin, drawing, legend, title }
}

/** A CSS colour (`#rgb`, `#rrggbb`, `rgb(r, g, b)`) as numbers 0…255; undefined if not one of these. */
export function parseRgb(css: string): [number, number, number] | undefined {
  const s = css.trim().toLowerCase()
  let m = /^#([0-9a-f]{3})$/.exec(s)
  if (m) return [0, 1, 2].map(i => parseInt(m![1][i] + m![1][i], 16)) as [number, number, number]
  m = /^#([0-9a-f]{6})$/.exec(s)
  if (m) return [0, 2, 4].map(i => parseInt(m![1].slice(i, i + 2), 16)) as [number, number, number]
  m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(s)
  if (m) return [+m[1], +m[2], +m[3]].map(v => Math.min(255, v)) as [number, number, number]
  return undefined
}

/** The world box shown in an area: grown to the area's proportions (`aspect` = width / height), centred. */
export function fitBox(b: Box, aspect: number): Box {
  const w = b.maxX - b.minX
  const hgt = b.maxY - b.minY
  const cx = (b.minX + b.maxX) / 2
  const cy = (b.minY + b.maxY) / 2
  const [nw, nh] = w / hgt > aspect ? [w, w / aspect] : [hgt * aspect, hgt]
  return { minX: cx - nw / 2, maxX: cx + nw / 2, minY: cy - nh / 2, maxY: cy + nh / 2 }
}
