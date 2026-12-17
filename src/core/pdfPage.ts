// One PDF page as extracted by our PDFium build (FPDF_QL_ExtractPage, buffer version 2) turned into drawing
// content: page points → millimetres of the paper (origin at the lower left corner of the page as shown, y up),
// paths split into subpaths with their curves, clipping applied, texts as runs, form XObjects as instances
// (block candidates), layers from optional content (names, initial visibility, the /Order tree), viewport
// scales from /VP. The content has the shape the PDF importer's entity builder reads. Pure: no DOM, no engine.
import { clipPolyline, type ClipRegion } from './clip'
import type { Pt } from './model'

/** Millimetres per PDF point. */
export const PDF_PT_MM = 25.4 / 72
/** Points a cubic Bézier is sampled with (as the PDF importer samples them). */
const BEZIER_STEPS = 8
const MAGIC = 0x47504c51
const VERSION = 2
const REC = { path: 1, text: 2, image: 3, shading: 4, form: 5, formEnd: 6, clip: 7 } as const

/** Layer of content not on any optional content group, on a page that has some. */
export const PDF_UNGROUPED_LAYER = 'PDF_UNGROUPED'
/** Layer of annotation appearances (comments, stamps, markups) without optional content of their own. */
export const PDF_MARKUPS_LAYER = 'PDF_MARKUPS'

// ---------------------------------------------------------------------------------------------- JSON tables
export interface PdfLayerJson {
  id: number
  /** Object number of the group (absent for annotation layers). */
  obj?: number
  type: string
  name: string
  /** OCMD: its groups ({ref} or a list of them), visibility policy and expression. */
  ocgs?: unknown
  p?: unknown
  ve?: unknown
}
export interface PdfFontJson {
  name: string
  vertical?: boolean
  type3?: boolean
  embedded?: boolean
  flags?: number
}
export interface PdfPaintJson {
  /** 2 axial, 3 radial, 1 and 4-7 other shadings, 8 tiling pattern. */
  kind: number
  c0?: number
  c1?: number
  angle?: number
}
export interface PdfPageJson {
  layers: PdfLayerJson[]
  fonts: PdfFontJson[]
  dashes: number[][]
  paints: PdfPaintJson[]
  rotate: number
  /** User space → the page as shown (points). */
  pageMatrix: number[]
  vp: unknown
  multi: string[]
  stats: Record<string, number>
}
export interface PdfDocJson {
  pages: number
  ocProperties: unknown
  /** Object number → name of every group in /OCProperties /OCGs. */
  ocgs: Record<string, string>
}

// ---------------------------------------------------------------------------------------------- content
export type PdfSegment = { kind: 'line'; p0: Pt; p1: Pt } | { kind: 'cubic'; p0: Pt; p1: Pt; p2: Pt; p3: Pt }
export interface PdfAffine {
  a: number
  b: number
  c: number
  d: number
  e: number
  f: number
}
export interface PdfSubpath {
  points: Pt[]
  segments?: PdfSegment[]
  filled?: boolean
  stroked?: boolean
  fillColor?: string
  paintOrder?: number
  paintGroup?: number
  lineWidth?: number
  dashPattern?: number[]
  formInstance?: number
  clipPath?: number
  layerName?: string
  color?: string
  /** Opacity of the fill below 1 (transparency). */
  fillAlpha?: number
  /** The fill is a gradient (the fill colour is its average). */
  gradient?: PdfGradient
}
/** An axial or radial gradient: colours at its start and end, direction on the page (radians). */
export interface PdfGradient {
  radial: boolean
  c0: string
  c1: string
  angle: number
}
export interface PdfTextRun {
  text: string
  position: Pt
  width?: number
  fontId?: string
  height: number
  rotation: number
  widthFactor: number
  layerName?: string
  color?: string
  paintOrder?: number
}
export interface PdfImagePaint {
  /** The picture number for FPDF_QL_GetImageBitmap. */
  index: number
  /** Unit square → millimetres. */
  toCad: PdfAffine
  layerName?: string
  clipPath?: number
}
export interface PdfPageContent {
  subpaths: PdfSubpath[]
  texts: PdfTextRun[]
  images: PdfImagePaint[]
  formInstances: { toCad: PdfAffine }[]
  /** Clip outlines by `clipPath` index, millimetres. */
  clipPaths: Pt[][][]
}

/** A layer of the page: CAD name, whether it starts shown, the groups it stands for. */
export interface PdfLayer {
  name: string
  visible: boolean
  /** Object numbers of the optional content groups on it (none: annotations or the ungrouped layer). */
  groups: number[]
  /** Locked in the PDF (/Locked). */
  locked?: boolean
}

/** The layer tree of /OCProperties /D /Order: a group (a layer, or a label without one) and what is under it. */
export interface PdfLayerNode {
  /** Label of a branch without a group of its own. */
  label?: string
  /** CAD layer of the group. */
  layer?: string
  children: PdfLayerNode[]
}

/** A viewport of the page with a scale (/VP with /Measure /RL). */
export interface PdfViewportScale {
  name?: string
  /** Outline on the page, millimetres. */
  polygon: Pt[]
  /** Metres of the real object per millimetre of paper, the unit taken as millimetres when the file has none. */
  metresPerUnit: number
  /** The unit as written in the file ("m", "mm", "ft"…); empty when none (AutoCAD writes none). */
  unit: string
  /** The unit is one we know (else millimetres were assumed). */
  unitKnown: boolean
  /** The scale as the file states it ("1:100", "1 in = 10 ft"), if any. */
  ratio?: string
}

export interface PdfPageResult {
  content: PdfPageContent
  layers: PdfLayer[]
  tree: PdfLayerNode[]
  viewports: PdfViewportScale[]
  /** Page size as shown, millimetres. */
  width: number
  height: number
  stats: PdfPageStats
}

export interface PdfPageStats {
  paths: number
  subpaths: number
  /** Subpaths wholly outside their clip (dropped) and cut by it. */
  clippedAway: number
  clippedCut: number
  texts: number
  /** Characters with no Unicode in the file: recovered through the font program / raw codes kept. */
  recoveredChars: number
  rawChars: number
  /** Dashes merged into dashed lines, and the lines they made. */
  dashesMerged: number
  dashedLines: number
  images: number
  shadings: number
  forms: number
  annotations: number
}

export interface PdfPageOptions {
  /** Layer names already in the drawing (a new layer must not take one with other content). */
  reserved?: readonly string[]
  /** Merge chains of short collinear strokes into dashed lines (default true). */
  mergeDashes?: boolean
}

// ---------------------------------------------------------------------------------------------- helpers
const hex = (rgba: number): string => '#' + [rgba & 0xff, (rgba >>> 8) & 0xff, (rgba >>> 16) & 0xff].map(v => v.toString(16).padStart(2, '0')).join('')

function mix(a: number, b: number): number {
  const c = (s: number) => Math.round((((a >>> s) & 0xff) + ((b >>> s) & 0xff)) / 2)
  return c(0) | (c(8) << 8) | (c(16) << 16) | (0xff << 24)
}

function cubicPoints(p0: Pt, p1: Pt, p2: Pt, p3: Pt): Pt[] {
  const out: Pt[] = []
  for (let i = 1; i <= BEZIER_STEPS; i++) {
    const t = i / BEZIER_STEPS
    const m = 1 - t
    out.push({
      x: m * m * m * p0.x + 3 * m * m * t * p1.x + 3 * m * t * t * p2.x + t * t * t * p3.x,
      y: m * m * m * p0.y + 3 * m * m * t * p1.y + 3 * m * t * t * p2.y + t * t * t * p3.y
    })
  }
  return out
}

interface Box {
  minX: number
  minY: number
  maxX: number
  maxY: number
}
function boxOf(pts: readonly Pt[]): Box {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of pts) {
    if (p.x < minX) minX = p.x
    if (p.x > maxX) maxX = p.x
    if (p.y < minY) minY = p.y
    if (p.y > maxY) maxY = p.y
  }
  return { minX, minY, maxX, maxY }
}

/** A clip of the page: its outlines (millimetres) and how to test against them. */
interface Clip {
  parent: number
  /** Outlines of its paths, each the region one path encloses (several loops: its largest, see `exact`). */
  regions: ClipRegion[]
  /** Every region is one loop: clipping by them is exact. */
  exact: boolean
  /** Every region is an axis-aligned rectangle: the box test is exact. */
  boxes: Box[] | undefined
  box: Box
  /** Index into `clipPaths`. */
  index: number
}

const EPS = 1e-6

function rectOf(loop: readonly Pt[]): Box | undefined {
  const pts = loop.length === 5 && Math.abs(loop[0].x - loop[4].x) < EPS && Math.abs(loop[0].y - loop[4].y) < EPS ? loop.slice(0, 4) : loop
  if (pts.length !== 4) return undefined
  const b = boxOf(pts)
  const onCorner = (p: Pt) => (Math.abs(p.x - b.minX) < EPS || Math.abs(p.x - b.maxX) < EPS) && (Math.abs(p.y - b.minY) < EPS || Math.abs(p.y - b.maxY) < EPS)
  if (!pts.every(onCorner)) return undefined
  for (let i = 0; i < 4; i++) {
    const a = pts[i]
    const c = pts[(i + 1) % 4]
    if (Math.abs(a.x - c.x) > EPS && Math.abs(a.y - c.y) > EPS) return undefined
  }
  return b
}

function area(loop: readonly Pt[]): number {
  let s = 0
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) s += (loop[j].x + loop[i].x) * (loop[j].y - loop[i].y)
  return Math.abs(s / 2)
}

const inside = (b: Box, c: Box) => b.minX >= c.minX - EPS && b.maxX <= c.maxX + EPS && b.minY >= c.minY - EPS && b.maxY <= c.maxY + EPS
const apart = (b: Box, c: Box) => b.maxX < c.minX - EPS || b.minX > c.maxX + EPS || b.maxY < c.minY - EPS || b.minY > c.maxY + EPS

/** Sutherland–Hodgman: a closed loop cut to a convex region (here an axis-aligned box). */
function clipLoopToBox(loop: readonly Pt[], b: Box): Pt[] {
  let pts = loop.slice()
  const edges: [(p: Pt) => boolean, (p: Pt, q: Pt) => Pt][] = [
    [p => p.x >= b.minX, (p, q) => ({ x: b.minX, y: p.y + ((q.y - p.y) * (b.minX - p.x)) / (q.x - p.x) })],
    [p => p.x <= b.maxX, (p, q) => ({ x: b.maxX, y: p.y + ((q.y - p.y) * (b.maxX - p.x)) / (q.x - p.x) })],
    [p => p.y >= b.minY, (p, q) => ({ x: p.x + ((q.x - p.x) * (b.minY - p.y)) / (q.y - p.y), y: b.minY })],
    [p => p.y <= b.maxY, (p, q) => ({ x: p.x + ((q.x - p.x) * (b.maxY - p.y)) / (q.y - p.y), y: b.maxY })]
  ]
  for (const [isIn, cut] of edges) {
    if (!pts.length) break
    const out: Pt[] = []
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]
      const q = pts[(i + 1) % pts.length]
      const pin = isIn(p)
      const qin = isIn(q)
      if (pin) out.push(p)
      if (pin !== qin) out.push(cut(p, q))
    }
    pts = out
  }
  return pts
}

// ---------------------------------------------------------------------------------------------- layers
export const INVALID_LAYER_CHARS = /[<>/\\":;?*|=,`]/g
const key = (name: string) => name.trim().toUpperCase()

interface OcState {
  on: Set<number>
  off: Set<number>
  baseOff: boolean
  locked: Set<number>
}

function refsOf(v: unknown): number[] {
  const one = (x: unknown) => (x && typeof x === 'object' && typeof (x as { ref?: unknown }).ref === 'number' ? [(x as { ref: number }).ref] : [])
  return Array.isArray(v) ? v.flatMap(one) : one(v)
}

function ocState(doc: PdfDocJson): OcState {
  const d = (doc.ocProperties as { D?: Record<string, unknown> } | null)?.D ?? {}
  return { on: new Set(refsOf(d.ON)), off: new Set(refsOf(d.OFF)), baseOff: d.BaseState === '/OFF', locked: new Set(refsOf(d.Locked)) }
}

const groupShown = (s: OcState, obj: number) => (s.baseOff ? s.on.has(obj) : !s.off.has(obj))

/** Initial visibility of a membership dictionary: its expression (/VE) or policy (/P) over its groups. */
function ocmdShown(s: OcState, l: PdfLayerJson): boolean {
  const ve = (e: unknown): boolean | undefined => {
    if (e && typeof e === 'object' && !Array.isArray(e) && typeof (e as { ref?: unknown }).ref === 'number') return groupShown(s, (e as { ref: number }).ref)
    if (!Array.isArray(e) || !e.length) return undefined
    const args = e.slice(1).map(ve).filter((x): x is boolean => x !== undefined)
    if (e[0] === '/Not') return args.length ? !args[0] : undefined
    if (e[0] === '/And') return args.every(Boolean)
    if (e[0] === '/Or') return args.some(Boolean)
    return undefined
  }
  const byExpression = ve(l.ve)
  if (byExpression !== undefined) return byExpression
  const groups = refsOf(l.ocgs)
  if (!groups.length) return true
  const shown = groups.map(g => groupShown(s, g))
  switch (l.p) {
    case '/AllOn':
      return shown.every(Boolean)
    case '/AllOff':
      return shown.every(x => !x)
    case '/AnyOff':
      return shown.some(x => !x)
    default:
      return shown.some(Boolean)
  }
}

/**
 * CAD layers of the page's layers (by their `id` in the page JSON): groups of one name share a layer; a
 * membership dictionary of one group goes on that group's layer, of several on a layer named after them;
 * annotations without a group on `PDF_MARKUPS`. Names are made CAD-safe and kept apart from `reserved`.
 */
export function pdfLayers(page: PdfPageJson, doc: PdfDocJson, reserved: readonly string[] = []): { byId: Map<number, string>; layers: PdfLayer[] } {
  const s = ocState(doc)
  const used = new Map<string, PdfLayer>()
  const taken = new Set(reserved.map(key).filter(k => k !== '0'))
  const byId = new Map<number, string>()
  const groupName = (obj: number, name: string | undefined) => {
    const clean = (name ?? '').replace(INVALID_LAYER_CHARS, '_').trim().slice(0, 255)
    return clean || `PDF_OCG_${obj}R`
  }
  const claim = (name: string, groups: number[], visible: boolean, locked = false): string => {
    let n = name
    if (taken.has(key(n)) && !used.has(key(n))) n = `${name}_PDF`
    const had = used.get(key(n))
    if (had) {
      for (const g of groups) if (!had.groups.includes(g)) had.groups.push(g)
      had.visible ||= visible
      had.locked ||= locked
      return had.name
    }
    const layer: PdfLayer = { name: n, visible, groups: [...groups], ...(locked ? { locked } : {}) }
    used.set(key(n), layer)
    return n
  }
  const groupLayer = (obj: number, name?: string) => claim(groupName(obj, name ?? doc.ocgs[String(obj)]), [obj], groupShown(s, obj), s.locked.has(obj))
  for (const l of page.layers) {
    if (l.type === 'Annot') byId.set(l.id, claim(PDF_MARKUPS_LAYER, [], true))
    else if (l.type === 'OCMD') {
      const groups = refsOf(l.ocgs)
      if (groups.length === 1) byId.set(l.id, groupLayer(groups[0]))
      else {
        const names = groups.map(g => groupName(g, doc.ocgs[String(g)]))
        byId.set(l.id, claim(names.length ? names.join(' + ').slice(0, 255) : PDF_UNGROUPED_LAYER, groups, ocmdShown(s, l)))
      }
    } else byId.set(l.id, groupLayer(l.obj ?? 0, l.name || undefined))
  }
  return { byId, layers: [...used.values()] }
}

/** The /Order tree: a group followed by an array has that array as its children; an array starting with a string is a labelled branch. */
export function pdfLayerTree(doc: PdfDocJson, layerOfGroup: (obj: number) => string | undefined): PdfLayerNode[] {
  const order = (doc.ocProperties as { D?: { Order?: unknown } } | null)?.D?.Order
  const walk = (items: unknown[], depth: number): PdfLayerNode[] => {
    const out: PdfLayerNode[] = []
    if (depth > 32) return out
    for (const it of items) {
      if (Array.isArray(it)) {
        if (typeof it[0] === 'string') out.push({ label: it[0], children: walk(it.slice(1), depth + 1) })
        else if (out.length) out[out.length - 1].children.push(...walk(it, depth + 1))
        else out.push(...walk(it, depth + 1))
      } else {
        const [obj] = refsOf(it)
        if (obj === undefined) continue
        const layer = layerOfGroup(obj)
        out.push(layer ? { layer, children: [] } : { label: doc.ocgs[String(obj)] ?? `PDF_OCG_${obj}R`, children: [] })
      }
    }
    return out
  }
  return Array.isArray(order) ? walk(order, 0) : []
}

// ---------------------------------------------------------------------------------------------- viewports
const UNIT_METRES: Record<string, number> = {
  mm: 0.001,
  cm: 0.01,
  m: 1,
  km: 1000,
  in: 0.0254,
  inch: 0.0254,
  ft: 0.3048,
  yd: 0.9144,
  mi: 1609.344,
  pt: 0.0254 / 72
}

/**
 * Writers round the measure factor (1:20 comes out as 1:19.99): a scale within 0.1% of a whole ratio (1:n or
 * n:1 of paper millimetres to metres) is taken as that ratio.
 */
function wholeRatio(metresPerMm: number): number {
  const r = metresPerMm / 0.001
  const n = r >= 1 ? Math.round(r) : 1 / Math.round(1 / r)
  return n > 0 && Math.abs(n - r) <= 0.001 * r ? n * 0.001 : metresPerMm
}

/** Viewports with a rectilinear measure (/VP /Measure /RL): outline in millimetres and metres per millimetre of paper. */
export function pdfViewportScales(page: PdfPageJson): PdfViewportScale[] {
  const list = Array.isArray(page.vp) ? page.vp : []
  const [a, b, c, d, e, f] = page.pageMatrix.length === 6 ? page.pageMatrix : [1, 0, 0, 1, 0, 0]
  const toMm = (x: number, y: number): Pt => ({ x: (a * x + c * y + e) * PDF_PT_MM, y: (b * x + d * y + f) * PDF_PT_MM })
  const out: PdfViewportScale[] = []
  for (const v of list as Record<string, unknown>[]) {
    const m = v?.Measure as Record<string, unknown> | undefined
    const bbox = v?.BBox
    if (!m || m.Subtype !== '/RL' || !Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(x => typeof x === 'number')) continue
    const x = Array.isArray(m.X) ? (m.X[0] as Record<string, unknown> | undefined) : undefined
    const factor = typeof x?.C === 'number' ? x.C : NaN
    if (!(factor > 0) || !Number.isFinite(factor)) continue
    const unit = typeof x?.U === 'string' ? x.U.trim() : ''
    const known = UNIT_METRES[unit.toLowerCase()]
    // C: units of the real object per point of paper; a millimetre of paper is 1/PDF_PT_MM points
    const metresPerUnit = wholeRatio((factor * (known ?? 0.001)) / PDF_PT_MM)
    const [x0, y0, x1, y1] = bbox as number[]
    const polygon = [toMm(x0, y0), toMm(x1, y0), toMm(x1, y1), toMm(x0, y1)]
    const ratio = typeof m.R === 'string' && m.R.trim() ? m.R.trim() : undefined
    const name = typeof v.Name === 'string' && v.Name.trim() ? v.Name.trim() : undefined
    out.push({ ...(name ? { name } : {}), polygon, metresPerUnit, unit, unitKnown: known !== undefined, ...(ratio ? { ratio } : {}) })
  }
  return out
}

/**
 * Helvetica, one of the standard fonts of PDF, used without the font in the file (every PDF reader draws it with a
 * font of its own): drawn with Arial, which has its widths, and not reported as a missing font of the drawing. Other
 * fonts the file does not hold (Times, Courier among them) stay missing: the font repository has nothing like them,
 * and the user may load or choose one.
 */
export function pdfStandardHelvetica(font: { name?: string; embedded?: boolean } | undefined): boolean {
  return !!font?.name && !font.embedded && /^(?:[A-Z]{6}\+)?Helvetica(?:-(?:Bold|Oblique|BoldOblique))?$/.test(font.name.trim())
}

/**
 * Ids of the viewports of a page, the same in every revision of the file while a viewport keeps its frame: made
 * from its frame in whole millimetres (not its order on the page or its name, which a revision may renumber).
 * Viewports with the same frame are told apart by their order. A region made from a viewport whose frame moved
 * is then left as it was and reported, never given another viewport's scale.
 */
export function pdfViewportIds(list: readonly { polygon: readonly Pt[] }[]): string[] {
  const seen = new Map<string, number>()
  return list.map(v => {
    const b = boxOf(v.polygon)
    const base = 'pdf-vp:' + [b.minX, b.minY, b.maxX, b.maxY].map(x => Math.round(x)).join(',')
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    return n > 1 ? `${base}#${n}` : base
  })
}

// ---------------------------------------------------------------------------------------------- dashes
/**
 * Chains of short collinear strokes of one style (a dashed line the PDF writer drew dash by dash) become one
 * line with a dash pattern. A chain needs at least 4 dashes, each at most `maxDash` long, gaps at most `maxGap`
 * and regular (the longest gap at most twice the shortest plus 0.2 mm); a gap longer than that ends the chain,
 * so hatch lines broken at a wall stay apart.
 */
export function mergeDashChains(subpaths: PdfSubpath[], opts: { maxDash?: number; maxGap?: number } = {}): { subpaths: PdfSubpath[]; merged: number; lines: number } {
  const maxDash = opts.maxDash ?? 12
  const maxGap = opts.maxGap ?? 6
  interface Dash {
    i: number
    t0: number
    t1: number
  }
  const groups = new Map<string, Dash[]>()
  const lineOf = new Map<string, { ux: number; uy: number; ox: number; oy: number }>()
  subpaths.forEach((s, i) => {
    if (s.filled || s.points.length !== 2 || s.formInstance !== undefined) return
    const [p, q] = s.points
    const len = Math.hypot(q.x - p.x, q.y - p.y)
    if (len > maxDash) return
    // zero-length dots are left alone (their direction is unknown)
    if (len < 1e-4) return
    let ux = (q.x - p.x) / len
    let uy = (q.y - p.y) / len
    if (ux < -1e-9 || (Math.abs(ux) <= 1e-9 && uy < 0)) {
      ux = -ux
      uy = -uy
    }
    const angle = Math.round(Math.atan2(uy, ux) * 2000) // ~0.03°
    const offset = Math.round((p.x * -uy + p.y * ux) * 100) // 0.01 mm
    const k = `${s.layerName ?? ''}|${s.color ?? ''}|${(s.lineWidth ?? 0).toFixed(3)}|${s.clipPath ?? ''}|${angle}|${offset}`
    let list = groups.get(k)
    if (!list) {
      groups.set(k, (list = []))
      lineOf.set(k, { ux, uy, ox: p.x, oy: p.y })
    }
    const l = lineOf.get(k)!
    const t = (r: Pt) => (r.x - l.ox) * l.ux + (r.y - l.oy) * l.uy
    const a = t(p)
    const b = t(q)
    list.push({ i, t0: Math.min(a, b), t1: Math.max(a, b) })
  })
  const drop = new Set<number>()
  const add: { at: number; s: PdfSubpath }[] = []
  let merged = 0
  for (const [k, list] of groups) {
    if (list.length < 4) continue
    const l = lineOf.get(k)!
    list.sort((x, y) => x.t0 - y.t0)
    let start = 0
    const flush = (end: number) => {
      const run = list.slice(start, end)
      if (run.length < 4) return
      const gaps = run.slice(1).map((d, j) => d.t0 - run[j].t1)
      const dashes = run.map(d => d.t1 - d.t0)
      const minGap = Math.min(...gaps)
      const maxG = Math.max(...gaps)
      if (minGap < -1e-6 || maxG > 2 * minGap + 0.2) return
      const first = subpaths[run[0].i]
      const at = (t: number): Pt => ({ x: l.ox + l.ux * t, y: l.oy + l.uy * t })
      const p0 = at(run[0].t0)
      const p1 = at(run[run.length - 1].t1)
      const dash = dashes.reduce((s2, v) => s2 + v, 0) / dashes.length
      const gap = gaps.reduce((s2, v) => s2 + v, 0) / gaps.length
      for (const d of run) drop.add(d.i)
      add.push({
        at: Math.min(...run.map(d => d.i)),
        s: { ...first, points: [p0, p1], segments: [{ kind: 'line', p0, p1 }], dashPattern: [dash, Math.max(gap, 0)], paintOrder: Math.min(...run.map(d => subpaths[d.i].paintOrder ?? 0)) }
      })
      merged += run.length
    }
    for (let j = 1; j < list.length; j++) {
      const gap = list[j].t0 - list[j - 1].t1
      if (gap > maxGap || gap < -1e-6) {
        flush(j)
        start = j
      }
    }
    flush(list.length)
  }
  if (!drop.size) return { subpaths, merged: 0, lines: 0 }
  const byAt = new Map(add.map(x => [x.at, x.s]))
  const out: PdfSubpath[] = []
  subpaths.forEach((s, i) => {
    const m = byAt.get(i)
    if (m) out.push(m)
    if (!drop.has(i)) out.push(s)
  })
  return { subpaths: out, merged, lines: add.length }
}

// ---------------------------------------------------------------------------------------------- decoding
/** Reads one extracted page. Throws on a buffer of another layout. */
export function pdfPageContent(words: Uint32Array, page: PdfPageJson, doc: PdfDocJson, opts: PdfPageOptions = {}): PdfPageResult {
  if (words[0] !== MAGIC || words[1] !== VERSION) throw new Error('PDF page buffer: unknown layout')
  const f32 = new Float32Array(words.buffer, words.byteOffset, words.length)
  const { byId, layers } = pdfLayers(page, doc, opts.reserved)
  const anyGroups = page.layers.some(l => l.type !== 'Annot')
  let ungrouped: string | undefined
  const layerName = (id: number): string | undefined => {
    if (id) return byId.get(id)
    if (!anyGroups) return undefined
    if (!ungrouped) {
      const taken = new Set([...layers.map(l => key(l.name)), ...(opts.reserved ?? []).map(key)])
      ungrouped = PDF_UNGROUPED_LAYER
      for (let n = 2; taken.has(key(ungrouped)); n++) ungrouped = `${PDF_UNGROUPED_LAYER}_${n}`
      layers.push({ name: ungrouped, visible: true, groups: [] })
    }
    return ungrouped
  }
  const stats: PdfPageStats = {
    paths: 0,
    subpaths: 0,
    clippedAway: 0,
    clippedCut: 0,
    texts: 0,
    recoveredChars: 0,
    rawChars: 0,
    dashesMerged: 0,
    dashedLines: 0,
    images: 0,
    shadings: 0,
    forms: 0,
    annotations: page.stats?.annots ?? 0
  }
  const content: PdfPageContent = { subpaths: [], texts: [], images: [], formInstances: [], clipPaths: [] }
  const clips = new Map<number, Clip>()
  const formStack: number[] = []
  let topInstance: number | undefined
  let paintOrder = 0
  let multi = 0
  const P = PDF_PT_MM
  const pt = (i: number): Pt => ({ x: f32[i] * P, y: f32[i + 1] * P })

  /** Subpaths of a path record: points from `at`, `n` of them, types after. */
  const readSubpaths = (at: number, n: number): { points: Pt[]; segments: PdfSegment[]; closed: boolean }[] => {
    const types = at + 2 * n
    const type = (k: number) => (words[types + (k >> 2)] >>> (8 * (k & 3))) & 0xff
    const out: { points: Pt[]; segments: PdfSegment[]; closed: boolean }[] = []
    let cur: { points: Pt[]; segments: PdfSegment[]; closed: boolean } | undefined
    for (let k = 0; k < n; k++) {
      const t = type(k)
      const kind = t & 3
      if (kind === 2 || !cur) {
        cur = { points: [pt(at + 2 * k)], segments: [], closed: false }
        out.push(cur)
        if (kind === 2) {
          if (t & 4) cur.closed = true
          continue
        }
      }
      const p0 = cur.points[cur.points.length - 1]
      if (kind === 1 && k + 2 < n) {
        const p1 = pt(at + 2 * k)
        const p2 = pt(at + 2 * (k + 1))
        const p3 = pt(at + 2 * (k + 2))
        const sampled = cubicPoints(p0, p1, p2, p3)
        cur.points.push(...sampled)
        cur.segments.push({ kind: 'cubic', p0, p1, p2, p3: sampled[sampled.length - 1] })
        const closes = type(k + 2) & 4
        k += 2
        if (closes) cur.closed = true
      } else {
        const p1 = pt(at + 2 * k)
        cur.points.push(p1)
        cur.segments.push({ kind: 'line', p0, p1 })
        if (t & 4) cur.closed = true
      }
    }
    for (const s of out) {
      if (!s.closed || s.points.length < 2) continue
      const f = s.points[0]
      const l = s.points[s.points.length - 1]
      if (Math.abs(f.x - l.x) > EPS || Math.abs(f.y - l.y) > EPS) {
        const p1 = { ...f }
        s.segments.push({ kind: 'line', p0: l, p1 })
        s.points.push(p1)
      }
    }
    return out
  }

  /** Regions and boxes of a clip and its parents. */
  const chain = (id: number): { regions: ClipRegion[]; boxes: Box[] | undefined; exact: boolean; box: Box } | undefined => {
    if (!id) return undefined
    const regions: ClipRegion[] = []
    let boxes: Box[] | undefined = []
    let exact = true
    let box: Box = { minX: -Infinity, minY: -Infinity, maxX: Infinity, maxY: Infinity }
    for (let c = clips.get(id); c; c = clips.get(c.parent)) {
      regions.push(...c.regions)
      exact &&= c.exact
      if (boxes && c.boxes) boxes.push(...c.boxes)
      else boxes = undefined
      box = { minX: Math.max(box.minX, c.box.minX), minY: Math.max(box.minY, c.box.minY), maxX: Math.min(box.maxX, c.box.maxX), maxY: Math.min(box.maxY, c.box.maxY) }
    }
    return { regions, boxes, exact, box }
  }
  const chains = new Map<number, ReturnType<typeof chain>>()
  const chainOf = (id: number) => {
    if (!chains.has(id)) chains.set(id, chain(id))
    return chains.get(id)
  }

  /** The parts of a subpath its clip shows: as it is, cut, or none. */
  const clipSubpath = (s: PdfSubpath, filled: boolean, clipId: number): PdfSubpath[] => {
    const c = chainOf(clipId)
    if (!c) return [s]
    const b = boxOf(s.points)
    if (apart(b, c.box)) {
      stats.clippedAway++
      return []
    }
    if (c.boxes ? c.boxes.every(cb => inside(b, cb)) : inside(b, c.box) && c.regions.every(r => s.points.every(p => isInPolygon(p, r.polygon)))) return [s]
    if (!c.exact) return [s]
    stats.clippedCut++
    if (filled) {
      // a fill is cut only by box clips (the common case); others keep the fill whole
      if (!c.boxes) return [s]
      let loop: Pt[] = s.points.slice(0, -1)
      for (const cb of c.boxes) loop = clipLoopToBox(loop, cb)
      if (loop.length < 3) return []
      const points = [...loop, { ...loop[0] }]
      return [{ ...s, points, segments: points.slice(1).map((p1, i) => ({ kind: 'line', p0: points[i], p1 })) }]
    }
    const closed = s.points.length > 2 && Math.abs(s.points[0].x - s.points[s.points.length - 1].x) < EPS && Math.abs(s.points[0].y - s.points[s.points.length - 1].y) < EPS
    const pieces = clipPolyline(closed ? s.points.slice(0, -1) : s.points, closed, c.regions)
    return pieces
      .filter(p => p.length >= 2)
      .map(points => ({ ...s, points, segments: points.slice(1).map((p1, i) => ({ kind: 'line' as const, p0: points[i], p1 })) }))
  }

  let i = 4
  /** The end of a record, which must lie in the buffer (a length past it is refused before anything is read). */
  const fit = (end: number): number => {
    if (!(end <= words.length)) throw new Error(`PDF page buffer: record at ${i} runs past the end`)
    return end
  }
  while (i < words.length) {
    const tag = words[i]
    if (tag === REC.path) {
      const n = words[i + 1]
      const flags = words[i + 2]
      const strokeRgba = words[i + 3]
      let fillRgba = words[i + 4]
      const width = f32[i + 5] * P
      const layer = layerName(words[i + 6])
      const clipId = words[i + 7]
      const dash = words[i + 9]
      const paint = words[i + 10]
      const at = i + 11
      i = fit(at + 2 * n + ((n + 3) >> 2))
      stats.paths++
      const stroked = (flags & 1) !== 0
      const filled = (flags & 6) !== 0
      if (!stroked && !filled) continue
      const gradient = filled && paint ? gradientOf(page.paints[paint - 1]) : undefined
      if (gradient) fillRgba = (mix(page.paints[paint - 1].c0!, page.paints[paint - 1].c1!) & 0xffffff) | (fillRgba & 0xff000000)
      const fillAlpha = (fillRgba >>> 24) / 255
      const order = paintOrder++
      const dashPattern = stroked && dash ? dashOf(page.dashes[dash - 1]) : undefined
      for (const sp of readSubpaths(at, n)) {
        if (sp.points.length < 2) continue
        if (filled) {
          // a fill closes every subpath
          const f = sp.points[0]
          const l = sp.points[sp.points.length - 1]
          if (Math.abs(f.x - l.x) > EPS || Math.abs(f.y - l.y) > EPS) {
            const p1 = { ...f }
            sp.segments.push({ kind: 'line', p0: l, p1 })
            sp.points.push(p1)
          }
        }
        const s: PdfSubpath = {
          points: sp.points,
          segments: sp.segments,
          color: hex(filled && !stroked ? fillRgba : strokeRgba),
          paintOrder: order,
          ...(layer ? { layerName: layer } : {}),
          ...(topInstance !== undefined ? { formInstance: topInstance } : {}),
          ...(clipId ? { clipPath: clips.get(clipId)?.index } : {})
        }
        if (filled) {
          s.filled = true
          s.fillColor = hex(fillRgba)
          s.paintGroup = order
          if (stroked) s.stroked = true
          if (gradient) s.gradient = gradient
          if (fillAlpha < 0.999) s.fillAlpha = fillAlpha
        }
        if (stroked && width > 0) s.lineWidth = width
        if (dashPattern) s.dashPattern = dashPattern
        for (const part of clipSubpath(s, filled, clipId)) {
          content.subpaths.push(part)
          stats.subpaths++
        }
      }
    } else if (tag === REC.text) {
      const n = words[i + 1]
      const layer = layerName(words[i + 2])
      const clipId = words[i + 3]
      const rgba = words[i + 5]
      const font = words[i + 6]
      const mode = words[i + 7]
      const size = f32[i + 8]
      const [a, b, c, d] = [f32[i + 9], f32[i + 10], f32[i + 11], f32[i + 12]]
      const end = { x: f32[i + 15] * P, y: f32[i + 16] * P }
      const at = i + 17
      i = fit(at + 3 * n)
      let text = ''
      for (let k = 0; k < n; k++) {
        const u = words[at + 3 * k]
        if (u === 0xfffffffe) {
          text += page.multi[multi++] ?? ''
          continue
        }
        if (u & 0x80000000) stats.rawChars++
        else if (u & 0x40000000) stats.recoveredChars++
        const cp = u & 0x3fffffff
        if (cp && cp < 0x110000) text += String.fromCodePoint(cp)
      }
      text = text.replace(/\u0000/g, '')
      // invisible (3) and clip-only (7) text paints nothing
      if ((mode & 3) === 3 || !n || !text.trim() || !(size > 0)) continue
      const position = { x: f32[at + 1] * P, y: f32[at + 2] * P }
      const c2 = chainOf(clipId)
      if (c2 && !c2.regions.every(r => isInPolygon(position, r.polygon))) {
        stats.clippedAway++
        continue
      }
      const ux = Math.hypot(a, b) * P
      const uy = Math.hypot(c, d) * P
      const height = size * uy
      if (!(height > 1e-9)) continue
      content.texts.push({
        text,
        position,
        width: Math.hypot(end.x - position.x, end.y - position.y),
        height,
        rotation: Math.atan2(b, a),
        widthFactor: uy > 1e-12 ? ux / uy : 1,
        color: hex(rgba),
        paintOrder: paintOrder++,
        ...(layer ? { layerName: layer } : {}),
        ...(font ? { fontId: String(font) } : {})
      })
      stats.texts++
    } else if (tag === REC.image) {
      const layer = layerName(words[i + 1])
      const clipId = words[i + 2]
      const index = words[i + 4]
      const m = [f32[i + 5], f32[i + 6], f32[i + 7], f32[i + 8], f32[i + 9], f32[i + 10]]
      i = fit(i + 11)
      content.images.push({
        index,
        toCad: { a: m[0] * P, b: m[1] * P, c: m[2] * P, d: m[3] * P, e: m[4] * P, f: m[5] * P },
        ...(layer ? { layerName: layer } : {}),
        ...(clipId && clips.get(clipId) ? { clipPath: clips.get(clipId)!.index } : {})
      })
      stats.images++
    } else if (tag === REC.shading) {
      const layer = layerName(words[i + 1])
      const clipId = words[i + 2]
      const paint = page.paints[words[i + 4] - 1]
      const gradient = gradientOf(paint)
      const box = { minX: f32[i + 5] * P, minY: f32[i + 6] * P, maxX: f32[i + 7] * P, maxY: f32[i + 8] * P }
      i = fit(i + 9)
      stats.shadings++
      // a shading paints its clip: drawn as a solid fill of the clip (or its box), average colour
      const rgba = paint?.c0 !== undefined && paint.c1 !== undefined ? mix(paint.c0, paint.c1) : 0xffbfbfbf
      const c = chainOf(clipId)
      let loop: Pt[]
      if (c?.boxes?.length) {
        const b = c.boxes.reduce((x, y) => ({ minX: Math.max(x.minX, y.minX), minY: Math.max(x.minY, y.minY), maxX: Math.min(x.maxX, y.maxX), maxY: Math.min(x.maxY, y.maxY) }), box)
        loop = b.maxX > b.minX && b.maxY > b.minY ? [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY }] : []
      } else if (c?.exact && c.regions.length === 1) loop = c.regions[0].polygon
      else loop = [{ x: box.minX, y: box.minY }, { x: box.maxX, y: box.minY }, { x: box.maxX, y: box.maxY }, { x: box.minX, y: box.maxY }]
      if (loop.length < 3 || !loop.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))) continue
      const points = [...loop, { ...loop[0] }]
      const order = paintOrder++
      content.subpaths.push({
        points,
        segments: points.slice(1).map((p1, k) => ({ kind: 'line', p0: points[k], p1 })),
        filled: true,
        fillColor: hex(rgba),
        color: hex(rgba),
        paintOrder: order,
        paintGroup: order,
        ...(gradient ? { gradient } : {}),
        ...(layer ? { layerName: layer } : {}),
        ...(topInstance !== undefined ? { formInstance: topInstance } : {})
      })
      stats.subpaths++
    } else if (tag === REC.form) {
      // [5, objnum, instance, layer, clip, a..f]
      const m = [f32[i + 5], f32[i + 6], f32[i + 7], f32[i + 8], f32[i + 9], f32[i + 10]]
      formStack.push(words[i + 1])
      i = fit(i + 11)
      stats.forms++
      if (formStack.length === 1) {
        topInstance = content.formInstances.length
        content.formInstances.push({ toCad: { a: m[0], b: m[1], c: m[2], d: m[3], e: m[4] * P, f: m[5] * P } })
      }
    } else if (tag === REC.formEnd) {
      i = fit(i + 1)
      formStack.pop()
      if (!formStack.length) topInstance = undefined
    } else if (tag === REC.clip) {
      const id = words[i + 1]
      const parent = words[i + 2]
      const nPaths = words[i + 3]
      i = fit(i + 5)
      const regions: ClipRegion[] = []
      const loopsOut: Pt[][] = []
      let exact = true
      let boxes: Box[] | undefined = []
      for (let q = 0; q < nPaths; q++) {
        const n = words[i + 1]
        const at = i + 2
        i = fit(at + 2 * n + ((n + 3) >> 2))
        const loops = readSubpaths(at, n)
          .map(s => {
            const pts = s.points
            const closed = pts.length > 1 && Math.abs(pts[0].x - pts[pts.length - 1].x) < EPS && Math.abs(pts[0].y - pts[pts.length - 1].y) < EPS
            return closed ? pts.slice(0, -1) : pts
          })
          .filter(l => l.length >= 3)
        if (!loops.length) continue
        loopsOut.push(...loops)
        if (loops.length > 1) exact = false
        const main = loops.reduce((x, y) => (area(y) > area(x) ? y : x))
        regions.push({ polygon: main, inverted: false })
        const r = loops.length === 1 ? rectOf(main) : undefined
        if (r && boxes) boxes.push(r)
        else boxes = undefined
      }
      const all = regions.flatMap(r => r.polygon)
      const box = all.length ? boxOf(all) : { minX: -Infinity, minY: -Infinity, maxX: Infinity, maxY: Infinity }
      content.clipPaths.push(loopsOut)
      clips.set(id, { parent, regions, exact, boxes: boxes?.length ? boxes : regions.length ? undefined : [], box, index: content.clipPaths.length - 1 })
    } else {
      throw new Error(`PDF page buffer: unknown record ${tag} at ${i}`)
    }
  }
  if (opts.mergeDashes !== false) {
    const m = mergeDashChains(content.subpaths)
    content.subpaths = m.subpaths
    stats.dashesMerged = m.merged
    stats.dashedLines = m.lines
  }
  const groupLayer = new Map<number, string>()
  for (const l of layers) for (const g of l.groups) if (!groupLayer.has(g)) groupLayer.set(g, l.name)
  return {
    content,
    layers,
    tree: pdfLayerTree(doc, g => groupLayer.get(g)),
    viewports: pdfViewportScales(page),
    width: (words.length > 3 ? f32[2] : 0) * P,
    height: (words.length > 3 ? f32[3] : 0) * P,
    stats
  }
}

/** The gradient of a paint: axial (2) and radial (3) shadings whose colours PDFium could evaluate. */
function gradientOf(p: PdfPaintJson | undefined): PdfGradient | undefined {
  if (!p || (p.kind !== 2 && p.kind !== 3) || p.c0 === undefined || p.c1 === undefined) return undefined
  return { radial: p.kind === 3, c0: hex(p.c0), c1: hex(p.c1), angle: p.angle ?? 0 }
}

/** A dash array of the page (lengths and the phase last, points scaled to the page) → millimetres, even length. */
function dashOf(d: number[] | undefined): number[] | undefined {
  if (!d || d.length < 2) return undefined
  const lengths = d.slice(0, -1).map(v => Math.max(0, v) * PDF_PT_MM)
  if (!lengths.some(v => v > 0)) return undefined
  return lengths.length % 2 ? [...lengths, ...lengths] : lengths
}

function isInPolygon(p: Pt, poly: readonly Pt[]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]
    const b = poly[j]
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  // on the edge counts as inside (clip outlines often run along the content)
  if (!inside) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i]
      const b = poly[j]
      const dx = b.x - a.x
      const dy = b.y - a.y
      const len2 = dx * dx + dy * dy
      if (!len2) continue
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2))
      if (Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y) < 1e-3) return true
    }
  }
  return inside
}
