// Object snap points of planar geometry. Pure functions: the CAD engine supplies only the few
// objects within the cursor aperture, so snapping stays fast on drawings of any size.
import { type BulgeVertex, dist, tessellateBulgePolyline } from './geometry'
import type { Pt } from './model'

export type SnapKind = 'end' | 'mid' | 'center' | 'quadrant' | 'intersection' | 'nearest' | 'insertion' | 'perpendicular' | 'tangent'

export interface SnapPoint {
  p: Pt
  kind: SnapKind
}

export type SnapGeom =
  /**
   * `smooth`: the vertices sample a smooth curve, only its first and last are ends. `sampled`: an outline whose
   * curved edges are sampled (a hatch): only its corners are ends, each edge between corners has one middle.
   */
  | { kind: 'curve'; vertices: BulgeVertex[]; closed: boolean; smooth?: boolean; sampled?: boolean }
  | { kind: 'circle'; center: Pt; radius: number }
  | { kind: 'arc'; center: Pt; radius: number; start: number; end: number }

/** Preference when several snap points are equally close. */
const PRIORITY: Record<SnapKind, number> = { end: 0, intersection: 1, perpendicular: 1.5, tangent: 1.5, mid: 2, center: 3, quadrant: 4, insertion: 5, nearest: 9 }

/** Midpoint of a bulged segment a→b (the arc's middle; the chord's middle for a straight one). */
export function bulgeMidpoint(a: Pt, b: Pt, bulge: number): Pt {
  const mx = (a.x + b.x) / 2
  const my = (a.y + b.y) / 2
  const c = dist(a, b)
  if (!bulge || c === 0) return { x: mx, y: my }
  // sagitta = bulge · chord / 2, on the right of a→b for a positive (counter-clockwise) bulge
  const s = (bulge * c) / 2
  return { x: mx + ((b.y - a.y) / c) * s, y: my - ((b.x - a.x) / c) * s }
}

function closestOnSegment(p: Pt, a: Pt, b: Pt): Pt {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const l2 = dx * dx + dy * dy
  if (!l2) return a
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2))
  return { x: a.x + t * dx, y: a.y + t * dy }
}

/** The point at a share `t` of the length of an open polyline of straight segments. */
function alongPolyline(v: readonly Pt[], t: number): Pt {
  let total = 0
  for (let i = 1; i < v.length; i++) total += dist(v[i - 1], v[i])
  let left = total * t
  for (let i = 1; i < v.length; i++) {
    const l = dist(v[i - 1], v[i])
    if (l >= left && l > 0) {
      const k = left / l
      return { x: v[i - 1].x + (v[i].x - v[i - 1].x) * k, y: v[i - 1].y + (v[i].y - v[i - 1].y) * k }
    }
    left -= l
  }
  return { x: v[v.length - 1].x, y: v[v.length - 1].y }
}

/** Turn at a vertex beyond which a sampled outline has a corner there (a sampled arc turns less at each sample). */
const CORNER_TURN = (15 * Math.PI) / 180

/**
 * Corners of a sampled outline (indices of its vertices): where it turns by more than `CORNER_TURN`, and the
 * first and last vertex of an open one. Repeated points are skipped.
 */
function cornersOf(v: readonly Pt[], closed: boolean): number[] {
  const n = v.length
  const out: number[] = []
  const step = (i: number, d: 1 | -1): Pt | undefined => {
    for (let k = 1; k < n; k++) {
      const j = closed ? (i + d * k + n) % n : i + d * k
      if (j < 0 || j >= n) return undefined
      if (dist(v[j], v[i]) > 1e-9) return v[j]
    }
    return undefined
  }
  for (let i = 0; i < n; i++) {
    const a = step(i, -1)
    const b = step(i, 1)
    if (!a || !b) {
      if (!closed) out.push(i)
      continue
    }
    const t1 = Math.atan2(v[i].y - a.y, v[i].x - a.x)
    const t2 = Math.atan2(b.y - v[i].y, b.x - v[i].x)
    const turn = Math.abs(Math.atan2(Math.sin(t2 - t1), Math.cos(t2 - t1)))
    if (turn > CORNER_TURN) out.push(i)
  }
  return out
}

const norm = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
function onArc(angle: number, start: number, end: number): boolean {
  const sweep = norm(end - start) || 2 * Math.PI
  return norm(angle - start) <= sweep + 1e-12
}

/** Snap points of one geometry for the enabled modes (nearest is computed against `cursor`). */
export function snapPointsOf(g: SnapGeom, modes: ReadonlySet<SnapKind>, cursor: Pt): SnapPoint[] {
  const out: SnapPoint[] = []
  const add = (kind: SnapKind, p: Pt) => modes.has(kind) && out.push({ kind, p })
  if (g.kind === 'curve') {
    const v = g.vertices
    const n = v.length
    const segs = g.closed ? n : n - 1
    if (g.smooth) {
      // samples of one smooth curve: its ends and the middle of its length
      if (!g.closed && n > 1) {
        add('end', { x: v[0].x, y: v[0].y })
        add('end', { x: v[n - 1].x, y: v[n - 1].y })
        if (modes.has('mid')) add('mid', alongPolyline(v, 0.5))
      }
    } else if (g.sampled) {
      // corners are ends; an edge between two corners (straight or a sampled arc) has its middle
      const c = cornersOf(v, g.closed)
      for (const i of c) add('end', { x: v[i].x, y: v[i].y })
      if (modes.has('mid'))
        for (let k = 0; k + (g.closed ? 0 : 1) < c.length; k++) {
          const i = c[k]
          const j = c[(k + 1) % c.length]
          const run = j > i ? v.slice(i, j + 1) : [...v.slice(i), ...v.slice(0, j + 1)]
          if (run.length > 1) add('mid', alongPolyline(run, 0.5))
        }
    } else {
      for (const q of v) add('end', { x: q.x, y: q.y })
      for (let i = 0; i < segs; i++) add('mid', bulgeMidpoint(v[i], v[(i + 1) % n], v[i].bulge ?? 0))
    }
    if (modes.has('nearest') && n > 1) {
      const pts = tessellateBulgePolyline(v, g.closed)
      let best: Pt | undefined
      let bd = Infinity
      for (let i = 0; i + 1 < pts.length + (g.closed ? 1 : 0); i++) {
        const q = closestOnSegment(cursor, pts[i], pts[(i + 1) % pts.length])
        const d = dist(q, cursor)
        if (d < bd) [bd, best] = [d, q]
      }
      if (best) add('nearest', best)
    }
  } else if (g.kind === 'circle') {
    add('center', g.center)
    for (let k = 0; k < 4; k++) add('quadrant', { x: g.center.x + g.radius * Math.cos((k * Math.PI) / 2), y: g.center.y + g.radius * Math.sin((k * Math.PI) / 2) })
    const d = dist(cursor, g.center)
    if (d > 0) add('nearest', { x: g.center.x + ((cursor.x - g.center.x) / d) * g.radius, y: g.center.y + ((cursor.y - g.center.y) / d) * g.radius })
  } else {
    const at = (t: number) => ({ x: g.center.x + g.radius * Math.cos(t), y: g.center.y + g.radius * Math.sin(t) })
    add('end', at(g.start))
    add('end', at(g.end))
    add('mid', at(g.start + (norm(g.end - g.start) || 2 * Math.PI) / 2))
    add('center', g.center)
    for (let k = 0; k < 4; k++) if (onArc((k * Math.PI) / 2, g.start, g.end)) add('quadrant', at((k * Math.PI) / 2))
    const ang = Math.atan2(cursor.y - g.center.y, cursor.x - g.center.x)
    if (onArc(ang, g.start, g.end)) add('nearest', at(ang))
  }
  return out
}

/** Circle of a bulged segment a→b, its arc counter-clockwise from `start` to `end`. */
export function bulgeArc(a: Pt, b: Pt, bulge: number): { center: Pt; radius: number; start: number; end: number } | null {
  const c = dist(a, b)
  if (!bulge || c === 0) return null
  const theta = 4 * Math.atan(bulge)
  const r = c / (2 * Math.sin(Math.abs(theta) / 2))
  const mx = (a.x + b.x) / 2
  const my = (a.y + b.y) / 2
  const h = r * Math.cos(Math.abs(theta) / 2)
  const side = theta > 0 ? 1 : -1
  const center = { x: mx - ((b.y - a.y) / c) * h * side, y: my + ((b.x - a.x) / c) * h * side }
  const aa = Math.atan2(a.y - center.y, a.x - center.x)
  const ab = Math.atan2(b.y - center.y, b.x - center.x)
  return theta > 0 ? { center, radius: r, start: aa, end: ab } : { center, radius: r, start: ab, end: aa }
}

/** Points of a circle (or of an arc of it) perpendicular to and tangent from `base`. */
function circleFrom(center: Pt, r: number, base: Pt, arc: { start: number; end: number } | null, add: (kind: SnapKind, p: Pt) => void): void {
  const d = dist(base, center)
  if (!(d > 0) || !(r > 0)) return
  const at = (t: number) => ({ x: center.x + r * Math.cos(t), y: center.y + r * Math.sin(t) })
  const ok = (t: number) => !arc || onArc(t, arc.start, arc.end)
  const toward = Math.atan2(base.y - center.y, base.x - center.x)
  // perpendicular: along the line from the centre through the base point, both sides
  for (const t of [toward, toward + Math.PI]) if (ok(t)) add('perpendicular', at(t))
  // tangent: only from outside the circle
  if (d > r) {
    const a = Math.acos(r / d)
    for (const t of [toward + a, toward - a]) if (ok(t)) add('tangent', at(t))
  }
}

/**
 * Snap points that depend on the last point of the figure (`base`): the foot of the perpendicular from it to
 * a line, an arc or a circle, and the tangent points from it to an arc or a circle.
 */
export function snapPointsFrom(g: SnapGeom, base: Pt, modes: ReadonlySet<SnapKind>): SnapPoint[] {
  const out: SnapPoint[] = []
  if (!modes.has('perpendicular') && !modes.has('tangent')) return out
  const add = (kind: SnapKind, p: Pt) => modes.has(kind) && out.push({ kind, p })
  if (g.kind === 'curve') {
    const v = g.vertices
    const n = v.length
    const segs = g.closed ? n : n - 1
    for (let i = 0; i < segs; i++) {
      const a = v[i]
      const b = v[(i + 1) % n]
      const arc = bulgeArc(a, b, a.bulge ?? 0)
      if (arc) {
        circleFrom(arc.center, arc.radius, base, arc, add)
        continue
      }
      const dx = b.x - a.x
      const dy = b.y - a.y
      const l2 = dx * dx + dy * dy
      if (!l2) continue
      const t = ((base.x - a.x) * dx + (base.y - a.y) * dy) / l2
      if (t >= -1e-9 && t <= 1 + 1e-9) add('perpendicular', { x: a.x + t * dx, y: a.y + t * dy })
    }
  } else if (g.kind === 'circle') circleFrom(g.center, g.radius, base, null, add)
  else circleFrom(g.center, g.radius, base, { start: g.start, end: g.end }, add)
  return out
}

/** Straight pieces of a geometry near the cursor (for intersections). */
function piecesNear(g: SnapGeom, cursor: Pt, tol: number): [Pt, Pt][] {
  let pts: Pt[]
  let closed: boolean
  if (g.kind === 'curve') [pts, closed] = [tessellateBulgePolyline(g.vertices, g.closed), g.closed]
  else if (g.kind === 'circle') [pts, closed] = [Array.from({ length: 64 }, (_, i) => ({ x: g.center.x + g.radius * Math.cos((i * Math.PI) / 32), y: g.center.y + g.radius * Math.sin((i * Math.PI) / 32) })), true]
  else {
    const sweep = norm(g.end - g.start) || 2 * Math.PI
    const n = Math.max(2, Math.ceil(sweep / (Math.PI / 32)))
    ;[pts, closed] = [Array.from({ length: n + 1 }, (_, i) => ({ x: g.center.x + g.radius * Math.cos(g.start + (sweep * i) / n), y: g.center.y + g.radius * Math.sin(g.start + (sweep * i) / n) })), false]
  }
  const out: [Pt, Pt][] = []
  const segs = closed ? pts.length : pts.length - 1
  for (let i = 0; i < segs; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    if (dist(closestOnSegment(cursor, a, b), cursor) <= tol) out.push([a, b])
  }
  return out
}

function segmentIntersection(a: Pt, b: Pt, c: Pt, d: Pt): Pt | null {
  const r = { x: b.x - a.x, y: b.y - a.y }
  const s = { x: d.x - c.x, y: d.y - c.y }
  const den = r.x * s.y - r.y * s.x
  if (Math.abs(den) < 1e-12) return null
  const t = ((c.x - a.x) * s.y - (c.y - a.y) * s.x) / den
  const u = ((c.x - a.x) * r.y - (c.y - a.y) * r.x) / den
  if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null
  return { x: a.x + t * r.x, y: a.y + t * r.y }
}

/** Intersections between different geometries near the cursor. */
export function intersectionsNear(gs: readonly SnapGeom[], cursor: Pt, tol: number): SnapPoint[] {
  const pieces = gs.slice(0, 12).map(g => piecesNear(g, cursor, tol))
  const out: SnapPoint[] = []
  for (let i = 0; i < pieces.length; i++)
    for (let j = i + 1; j < pieces.length; j++)
      for (const [a, b] of pieces[i])
        for (const [c, d] of pieces[j]) {
          const x = segmentIntersection(a, b, c, d)
          if (x && dist(x, cursor) <= tol) out.push({ kind: 'intersection', p: x })
        }
  return out
}

/** The snap point to use: the closest point within `tol`, "nearest" only when nothing else is there. */
export function chooseSnap(points: readonly SnapPoint[], cursor: Pt, tol: number): SnapPoint | null {
  let best: SnapPoint | null = null
  let bestD = Infinity
  for (const s of points) {
    const d = dist(s.p, cursor)
    if (d > tol) continue
    const better =
      !best ||
      (best.kind === 'nearest' && s.kind !== 'nearest') ||
      ((best.kind === 'nearest') === (s.kind === 'nearest') && (d < bestD - 1e-9 || (Math.abs(d - bestD) <= 1e-9 && PRIORITY[s.kind] < PRIORITY[best.kind])))
    if (better) [best, bestD] = [s, d]
  }
  return best
}
