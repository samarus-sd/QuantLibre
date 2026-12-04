// Boolean operations on polygons (cut-outs of areas, overlaps of areas). A thin layer over
// `polygon-clipping` (MIT): rings of our points in, rings of our points out. Pure: no DOM, no engine.
import * as ns from 'polygon-clipping'
import type { MultiPolygon, Polygon, Ring } from 'polygon-clipping'
import { boxOf, type Box, polylineLength, signedArea } from './geometry'
import type { Pt } from './model'

// the package exports one default object at run time (ESM build) and named functions in its types
const pc = ((ns as unknown as { default?: typeof ns }).default ?? ns) as typeof ns

/** A polygon with holes: the outer ring and the rings cut out of it (open rings: the last point is not the first). */
export interface Shape {
  outer: Pt[]
  holes: Pt[][]
}

/** Rings of fewer points, or of no area, are dropped: they are not polygons. */
function ring(pts: readonly Pt[]): Ring | null {
  const out: Ring = []
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null
    const last = out[out.length - 1]
    if (last && last[0] === p.x && last[1] === p.y) continue
    out.push([p.x, p.y])
  }
  if (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop()
  if (out.length < 3 || signedArea(out.map(([x, y]) => ({ x, y }))) === 0) return null
  out.push([out[0][0], out[0][1]])
  return out
}

const toPts = (r: Ring): Pt[] => {
  const pts = r.map(([x, y]) => ({ x, y }))
  if (pts.length > 1 && pts[0].x === pts[pts.length - 1].x && pts[0].y === pts[pts.length - 1].y) pts.pop()
  return pts
}

const toShapes = (m: MultiPolygon): Shape[] =>
  m
    .map(poly => ({ outer: toPts(poly[0]), holes: poly.slice(1).map(toPts) }))
    .filter(s => s.outer.length >= 3)

/** Area of a shape: its outer ring less its holes. */
export function shapeArea(s: Shape): number {
  return Math.abs(signedArea(s.outer)) - s.holes.reduce((a, h) => a + Math.abs(signedArea(h)), 0)
}

/** Length of all the rings of a shape (its perimeter, holes included). */
export function shapePerimeter(s: Shape): number {
  return polylineLength(s.outer, true) + s.holes.reduce((a, h) => a + polylineLength(h, true), 0)
}

const polygonOf = (outer: readonly Pt[]): Polygon | null => {
  const r = ring(outer)
  return r ? [r] : null
}

/**
 * An outline less the polygons cut out of it: the pieces that are left (none — all of it is cut away).
 * A cut-out may reach over the outline (a notch) or lie inside it (a hole). Throws only on input the
 * library cannot handle (very rare, degenerate geometry): callers report it.
 */
export function cutShape(outline: readonly Pt[], cutouts: readonly (readonly Pt[])[]): Shape[] {
  const subject = polygonOf(outline)
  if (!subject) return []
  const clips = cutouts.map(polygonOf).filter((x): x is Polygon => !!x)
  if (!clips.length) return [{ outer: toPts(subject[0]), holes: [] }]
  return toShapes(pc.difference(subject, ...clips))
}

/** The part of polygon `a` that is also in polygon `b` (empty — they do not overlap). */
export function overlapShapes(a: readonly Pt[], b: readonly Pt[]): Shape[] {
  const pa = polygonOf(a)
  const pb = polygonOf(b)
  if (!pa || !pb) return []
  return toShapes(pc.intersection(pa, pb))
}

/** Overlap of two shapes with holes (net areas of measurements). */
export function overlapOfShapes(a: readonly Shape[], b: readonly Shape[]): Shape[] {
  const ga = toGeom(a)
  const gb = toGeom(b)
  if (!ga.length || !gb.length) return []
  return toShapes(pc.intersection(ga, gb))
}

/**
 * Union of several sets of shapes with holes (net areas of measurements): the pieces it makes — one when
 * they all touch along an edge or overlap, several when some lie apart. Throws only on input the library
 * cannot handle (very rare, degenerate geometry): callers report it.
 */
export function unionShapes(sets: readonly (readonly Shape[])[]): Shape[] {
  const gs = sets.map(toGeom).filter(g => g.length)
  if (!gs.length) return []
  return toShapes(pc.union(gs[0], ...gs.slice(1)))
}

function toGeom(shapes: readonly Shape[]): MultiPolygon {
  const out: MultiPolygon = []
  for (const s of shapes) {
    const o = ring(s.outer)
    if (!o) continue
    out.push([o, ...s.holes.map(ring).filter((x): x is Ring => !!x)])
  }
  return out
}

/** Does a polygon touch an outline with area (not just along an edge or at a point)? */
export function overlapsWithArea(outline: readonly Pt[], cut: readonly Pt[], minArea = 0): boolean {
  const ba = boxOf(outline)
  const bb = boxOf(cut)
  if (!ba || !bb || !boxesTouch(ba, bb)) return false
  return overlapShapes(outline, cut).reduce((s, x) => s + shapeArea(x), 0) > minArea
}

export function boxesTouch(a: Box, b: Box): boolean {
  return a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY
}
