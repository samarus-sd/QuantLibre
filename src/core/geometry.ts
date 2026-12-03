// Planar geometry used for quantities. Pure functions, unit-tested.
import type { Pt } from './model'

export const dist = (a: Pt, b: Pt): number => Math.hypot(b.x - a.x, b.y - a.y)

/** Length of an open (or closed, if `closed`) polyline of straight segments. */
export function polylineLength(pts: readonly Pt[], closed = false): number {
  let s = 0
  for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1], pts[i])
  if (closed && pts.length > 2) s += dist(pts[pts.length - 1], pts[0])
  return s
}

/** Signed area by the shoelace formula (counter-clockwise > 0). */
export function signedArea(pts: readonly Pt[]): number {
  let a = 0
  for (let i = 0, n = pts.length; i < n; i++) {
    const p = pts[i]
    const q = pts[(i + 1) % n]
    a += p.x * q.y - q.x * p.y
  }
  return a / 2
}

export const polygonArea = (pts: readonly Pt[]): number => Math.abs(signedArea(pts))

/** Vertex of a polyline with DXF bulge (tan of a quarter of the arc's included angle). */
export interface BulgeVertex extends Pt {
  bulge?: number
}

/** Arc length of a bulged segment a→b. */
export function bulgeSegmentLength(a: Pt, b: Pt, bulge: number): number {
  const chord = dist(a, b)
  if (!bulge || chord === 0) return chord
  const theta = 4 * Math.atan(Math.abs(bulge)) // included angle
  const r = chord / (2 * Math.sin(theta / 2))
  return r * theta
}

/** Signed area between chord a→b and its arc (positive for positive bulge = CCW arc). */
export function bulgeSegmentArea(a: Pt, b: Pt, bulge: number): number {
  const chord = dist(a, b)
  if (!bulge || chord === 0) return 0
  const theta = 4 * Math.atan(Math.abs(bulge))
  const r = chord / (2 * Math.sin(theta / 2))
  const seg = (r * r * (theta - Math.sin(theta))) / 2
  return Math.sign(bulge) * seg
}

export function bulgePolylineLength(v: readonly BulgeVertex[], closed: boolean): number {
  let s = 0
  const n = v.length
  const segs = closed ? n : n - 1
  for (let i = 0; i < segs; i++) s += bulgeSegmentLength(v[i], v[(i + 1) % n], v[i].bulge ?? 0)
  return s
}

/** Area of a closed polyline with bulges: polygon area plus circular segments. */
export function bulgePolylineArea(v: readonly BulgeVertex[]): number {
  if (v.length < 2) return 0
  let a = signedArea(v)
  for (let i = 0, n = v.length; i < n; i++) a += bulgeSegmentArea(v[i], v[(i + 1) % n], v[i].bulge ?? 0)
  return Math.abs(a)
}

/** Points along a bulged segment, for drawing an outline (excludes `b`). */
export function tessellateBulge(a: Pt, b: Pt, bulge: number, maxStepRad = Math.PI / 18): Pt[] {
  if (!bulge) return [a]
  const theta = 4 * Math.atan(bulge) // signed
  const chord = dist(a, b)
  if (chord === 0) return [a]
  const r = chord / (2 * Math.sin(Math.abs(theta) / 2))
  // centre: from the chord midpoint along the left normal (CCW arc) or right normal (CW arc);
  // for a major arc cos() is negative and moves the centre to the other side by itself.
  const mx = (a.x + b.x) / 2
  const my = (a.y + b.y) / 2
  const h = r * Math.cos(Math.abs(theta) / 2)
  const nx = -(b.y - a.y) / chord
  const ny = (b.x - a.x) / chord
  const side = theta > 0 ? 1 : -1
  const cx = mx + nx * h * side
  const cy = my + ny * h * side
  const a0 = Math.atan2(a.y - cy, a.x - cx)
  const steps = Math.max(2, Math.ceil(Math.abs(theta) / maxStepRad))
  const out: Pt[] = []
  for (let i = 0; i < steps; i++) {
    const t = a0 + (theta * i) / steps
    out.push({ x: cx + r * Math.cos(t), y: cy + r * Math.sin(t) })
  }
  return out
}

export function tessellateBulgePolyline(v: readonly BulgeVertex[], closed: boolean, maxStepRad?: number): Pt[] {
  const out: Pt[] = []
  const n = v.length
  const segs = closed ? n : n - 1
  for (let i = 0; i < segs; i++) out.push(...tessellateBulge(v[i], v[(i + 1) % n], v[i].bulge ?? 0, maxStepRad))
  if (!closed && n) out.push({ x: v[n - 1].x, y: v[n - 1].y })
  return out
}

/** Circle as polygon (for outlines). */
export function circlePoints(c: Pt, r: number, n = 48): Pt[] {
  const out: Pt[] = []
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / n
    out.push({ x: c.x + r * Math.cos(t), y: c.y + r * Math.sin(t) })
  }
  return out
}

const TAU = 2 * Math.PI

/**
 * An angle in [0, 2π). Angles come from untrusted drawings: huge or non-finite values must not hang a
 * loop (adding 2π to 1e300 changes nothing), so this is a remainder, never a loop.
 */
export function normAngle(a: number): number {
  if (!Number.isFinite(a)) return 0
  const r = a % TAU
  return r < 0 ? r + TAU : r
}

/** Sweep of an arc from `start` to `end` counter-clockwise, in (0, 2π] (equal angles — a full circle). */
export function arcSweep(start: number, end: number): number {
  return normAngle(end - start) || TAU
}

/** Arc length for start/end angles in radians (CCW from start to end). */
export function arcLength(r: number, start: number, end: number): number {
  const d = end - start
  if (!Number.isFinite(d)) return 0
  const sweep = normAngle(d)
  return r * (sweep === 0 && d > 0 ? TAU : sweep)
}

export function centroid(pts: readonly Pt[]): Pt {
  if (!pts.length) return { x: 0, y: 0 }
  let x = 0
  let y = 0
  for (const p of pts) {
    x += p.x
    y += p.y
  }
  return { x: x / pts.length, y: y / pts.length }
}

/** Proper crossing of segments p1p2 and p3p4 (touching endpoints excluded). */
export function segmentsCross(p1: Pt, p2: Pt, p3: Pt, p4: Pt): boolean {
  const d1x = p2.x - p1.x
  const d1y = p2.y - p1.y
  const d2x = p4.x - p3.x
  const d2y = p4.y - p3.y
  const den = d1x * d2y - d1y * d2x
  if (Math.abs(den) < 1e-12) return false
  const dx = p3.x - p1.x
  const dy = p3.y - p1.y
  const t = (dx * d2y - dy * d2x) / den
  const u = (dx * d1y - dy * d1x) / den
  return t > 0 && t < 1 && u > 0 && u < 1
}

/** True if a polygon edge crosses another non-adjacent edge. */
export function isSelfIntersecting(pts: readonly Pt[]): boolean {
  const n = pts.length
  if (n < 4) return false
  for (let i = 0; i < n; i++) {
    const a1 = pts[i]
    const a2 = pts[(i + 1) % n]
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue
      if (segmentsCross(a1, a2, pts[j], pts[(j + 1) % n])) return true
    }
  }
  return false
}

/** Distance from point p to segment ab. */
/** The part of segment a–b inside a box (Liang–Barsky); null when none of it is. */
export function clipSegment(a: Pt, b: Pt, box: Box): [Pt, Pt] | null {
  const dx = b.x - a.x
  const dy = b.y - a.y
  let t0 = 0
  let t1 = 1
  const edges: [number, number][] = [
    [-dx, a.x - box.minX],
    [dx, box.maxX - a.x],
    [-dy, a.y - box.minY],
    [dy, box.maxY - a.y]
  ]
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null
      continue
    }
    const r = q / p
    if (p < 0) {
      if (r > t1) return null
      if (r > t0) t0 = r
    } else {
      if (r < t0) return null
      if (r < t1) t1 = r
    }
  }
  return [
    { x: a.x + t0 * dx, y: a.y + t0 * dy },
    { x: a.x + t1 * dx, y: a.y + t1 * dy }
  ]
}

export function pointSegmentDistance(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const l2 = dx * dx + dy * dy
  if (!l2) return dist(p, a)
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2))
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

export function pointInPolygon(p: Pt, poly: readonly Pt[]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]
    const b = poly[j]
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

export interface Box {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export function boxOf(pts: readonly Pt[]): Box | null {
  if (!pts.length) return null
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const p of pts) {
    if (p.x < b.minX) b.minX = p.x
    if (p.y < b.minY) b.minY = p.y
    if (p.x > b.maxX) b.maxX = p.x
    if (p.y > b.maxY) b.maxY = p.y
  }
  return b
}

/**
 * An affine map as a similarity (uniform scale, rotation, optional mirror), or null when it is not one
 * (a block inserted with different X and Y scales): circles then become ellipses.
 */
export function similarityOf(T: (p: Pt) => Pt, at: Pt = { x: 0, y: 0 }): { scale: number; rot: number; mirror: boolean } | null {
  const o = T(at)
  const a = T({ x: at.x + 1, y: at.y })
  const b = T({ x: at.x, y: at.y + 1 })
  const ax = a.x - o.x
  const ay = a.y - o.y
  const bx = b.x - o.x
  const by = b.y - o.y
  const la = Math.hypot(ax, ay)
  const lb = Math.hypot(bx, by)
  if (!(la > 0) || !(lb > 0) || !Number.isFinite(la) || !Number.isFinite(lb)) return null
  if (Math.abs(la - lb) > 1e-6 * Math.max(la, lb) || Math.abs(ax * bx + ay * by) > 1e-6 * la * lb) return null
  return { scale: la, rot: Math.atan2(ay, ax), mirror: ax * by - ay * bx < 0 }
}

/** Angles of an arc after a similarity: rotated, and reversed (end ↔ start) by a mirror. */
export function arcAnglesThrough(start: number, end: number, s: { rot: number; mirror: boolean }): { start: number; end: number } {
  return s.mirror ? { start: normAngle(s.rot - end), end: normAngle(s.rot - start) } : { start: normAngle(start + s.rot), end: normAngle(end + s.rot) }
}
