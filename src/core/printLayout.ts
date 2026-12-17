// The parts of a printed sheet: paper, the drawing area, the legend (under it or at its right), the title block,
// header and footer — by a print template, or the boxes of a blank. Sizes in PDF points, rectangles from the
// page's top left corner (y down). Pure.
import type { Box } from './geometry'
import type { PaperRect, PrintBlank, PrintPaper, PrintTemplate } from './model'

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
} as const satisfies Record<PrintPaper, readonly [number, number]>

export type PaperSize = PrintPaper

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
  /** The title block; no height — none. */
  title: Rect
  /** The logo, inside the title block at its left. */
  logo?: Rect
  /** One line of text over the drawing, one under the title block. */
  header?: Rect
  footer?: Rect
}

const MM = PT_PER_MM
/** At most this many rows of a legend under the drawing: the drawing keeps the page. */
export const LEGEND_MAX_ROWS = 6
const CELL_W = 70 * MM
const ROW_H = 5 * MM
const LEGEND_PAD = 3 * MM
const HEADER_H = 6 * MM
const FOOTER_H = 5 * MM

/** What decides the parts of a page (of a print template, in mm). */
export type LayoutSpec = Pick<PrintTemplate, 'margin' | 'legend' | 'titleHeight'> & {
  title: boolean
  logo?: boolean
  /** Aspect of the logo picture (width / height). */
  logoAspect?: number
  header?: boolean
  footer?: boolean
}

/** The layout of the standard sheet: 8 mm margins, legend under the drawing, a 16 mm title block. */
export const STANDARD_SPEC: LayoutSpec = { margin: 8, legend: 'bottom', titleHeight: 16, title: true }

/** Page size in points. */
export function pageSize(paper: PaperSize, landscape: boolean): { w: number; h: number } {
  const [a, b] = PAPER_MM[paper] ?? PAPER_MM.A3
  const [w, h] = landscape ? [Math.max(a, b), Math.min(a, b)] : [Math.min(a, b), Math.max(a, b)]
  return { w: w * MM, h: h * MM }
}

/** The parts of a page `w × h` of the standard layout with a legend of `items` groups (none when 0). */
export function sheetLayout(w: number, h: number, items: number): SheetLayout {
  return templateLayout(w, h, STANDARD_SPEC, items)
}

/** The parts of a page `w × h` laid out by `spec`, with a legend of `items` groups (none when 0 or off). */
export function templateLayout(w: number, h: number, spec: LayoutSpec, items: number): SheetLayout {
  const margin = clamp(spec.margin, 0, 50) * MM
  const inner = Math.max(10 * MM, w - 2 * margin)
  const header = spec.header ? { x: margin, y: margin, w: inner, h: HEADER_H } : undefined
  const top = margin + (header?.h ?? 0)
  const footer = spec.footer ? { x: margin, y: h - margin - FOOTER_H, w: inner, h: FOOTER_H } : undefined
  const bottom = h - margin - (footer?.h ?? 0)
  const titleH = spec.title ? clamp(spec.titleHeight, 6, 80) * MM : 0
  const title = { x: margin, y: bottom - titleH, w: inner, h: titleH }
  let logo: Rect | undefined
  if (spec.title && spec.logo) {
    const lh = titleH - 2 * MM
    const lw = Math.min(inner / 3, lh * clamp(spec.logoAspect ?? 2, 0.2, 8))
    logo = { x: title.x + 1 * MM, y: title.y + 1 * MM, w: lw, h: lh }
  }
  const n = spec.legend === 'none' ? 0 : items
  let legend: SheetLayout['legend']
  let drawing: Rect
  if (spec.legend === 'right' && n) {
    const avail = title.y - top
    const rows = Math.max(1, Math.min(n, Math.floor((avail - LEGEND_PAD) / ROW_H)))
    const lw = Math.min(CELL_W, inner / 2)
    legend = { x: margin + inner - lw, y: top, w: lw, h: avail, cols: 1, rows, cell: { w: lw, h: ROW_H } }
    drawing = { x: margin, y: top, w: Math.max(10 * MM, inner - lw - 2 * MM), h: Math.max(10 * MM, avail) }
  } else {
    const cols = Math.max(1, Math.floor(inner / CELL_W))
    const rows = Math.min(LEGEND_MAX_ROWS, Math.ceil(n / cols))
    const legendH = rows ? rows * ROW_H + LEGEND_PAD : 0
    legend = { x: margin, y: title.y - legendH, w: inner, h: legendH, cols, rows, cell: { w: inner / cols, h: ROW_H } }
    drawing = { x: margin, y: top, w: inner, h: Math.max(10 * MM, legend.y - top) }
  }
  return { w, h, margin, drawing, legend, title, ...(logo ? { logo } : {}), ...(header ? { header } : {}), ...(footer ? { footer } : {}) }
}

/** The parts of a blank's page: its window for the drawing and its box for the legend (cells of at least 50 mm). */
export function blankLayout(b: PrintBlank, items: number): SheetLayout {
  const pt = (r: PaperRect): Rect => ({ x: r.x * MM, y: r.y * MM, w: r.w * MM, h: r.h * MM })
  const w = b.widthMm * MM
  const h = b.heightMm * MM
  const drawing = pt(b.drawing)
  const lb = b.legend ? pt(b.legend) : { x: 0, y: 0, w: 0, h: 0 }
  const cols = Math.max(1, Math.floor(lb.w / (50 * MM)))
  const rows = b.legend ? Math.max(0, Math.min(Math.ceil(items / cols), Math.floor((lb.h - LEGEND_PAD) / ROW_H))) : 0
  return {
    w,
    h,
    margin: 0,
    drawing,
    legend: { ...lb, cols, rows, cell: { w: lb.w / cols, h: ROW_H } },
    title: { x: 0, y: 0, w: 0, h: 0 }
  }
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

/** PDF points of paper per drawing unit at a scale 1:`n`, for a sheet of `metresPerUnit` real metres per unit. */
export function ptPerUnitAt(n: number, metresPerUnit: number): number {
  return ((metresPerUnit * 1000) / n) * MM
}

/** The scale 1:n a sheet is printed at, `ptPerUnit` points of paper per drawing unit. */
export function scaleOf(ptPerUnit: number, metresPerUnit: number): number {
  return (metresPerUnit * 1000 * MM) / ptPerUnit
}

/** A scale as written on a sheet: "1:100", "≈1:137" (not a whole ratio), "2:1". */
export function scaleLabel(n: number): string {
  if (!(n > 0) || !Number.isFinite(n)) return ''
  if (n < 1) {
    const r = 1 / n
    const k = Math.round(r)
    return Math.abs(k - r) <= 0.001 * r ? `${k}:1` : `≈${sig3(r)}:1`
  }
  const k = Math.round(n)
  return Math.abs(k - n) <= 0.001 * n ? `1:${k}` : `≈1:${sig3(n)}`
}

const sig3 = (v: number) => String(Number(v.toPrecision(3)))

function clamp(v: number, lo: number, hi: number): number {
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo
}
