import { arcSweep, type Box, normAngle, pointInPolygon, pointSegmentDistance, polygonArea, tessellateBulgePolyline } from '../../core/geometry'
import type { Pt } from '../../core/model'
import type { CadGeometry } from '../engine'

/** How a geometry matches the cursor, for ranking the objects under it (smaller tier, then d, then a wins). */
export interface Proximity {
  tier: number
  d: number
  a: number
}

/**
 * How well a geometry matches the cursor: tier 0 — its curve passes within the aperture
 * (d = distance to it); tier 1 — the cursor is inside a closed shape (a = its area, smaller wins);
 * tier 2 — only nearby.
 *
 * `solid`: the box is the extents of an ACIS body (3D solid, region, surface), which may cover a large area.
 * Inside it, away from its edges, the cursor is only inside a shape (tier 1), so a line nearby still wins.
 */
export function proximity(g: CadGeometry, p: Pt, tol: number, solid = false): Proximity {
  const boxDist = (b: Box) => Math.hypot(Math.max(b.minX - p.x, 0, p.x - b.maxX), Math.max(b.minY - p.y, 0, p.y - b.maxY))
  const boxArea = (b: Box) => (b.maxX - b.minX) * (b.maxY - b.minY)
  switch (g.kind) {
    case 'curve': {
      const pts = tessellateBulgePolyline(g.vertices, g.closed)
      let d = Infinity
      const n = pts.length
      for (let i = 0; i + 1 < n + (g.closed ? 1 : 0); i++) d = Math.min(d, pointSegmentDistance(p, pts[i], pts[(i + 1) % n]))
      if (n === 1) d = Math.hypot(p.x - pts[0].x, p.y - pts[0].y)
      if (d <= tol) return { tier: 0, d, a: 0 }
      if (g.closed && n > 2 && pointInPolygon(p, pts)) return { tier: 1, d: 0, a: polygonArea(pts) }
      return { tier: 2, d, a: 0 }
    }
    case 'circle': {
      const r = Math.hypot(p.x - g.center.x, p.y - g.center.y)
      const d = Math.abs(r - g.radius)
      if (d <= tol) return { tier: 0, d, a: 0 }
      return r < g.radius ? { tier: 1, d: 0, a: Math.PI * g.radius * g.radius } : { tier: 2, d, a: 0 }
    }
    case 'arc': {
      const ang = Math.atan2(p.y - g.center.y, p.x - g.center.x)
      const sweep = arcSweep(g.start, g.end)
      const rel = normAngle(ang - g.start)
      const onArc = rel <= sweep
      const r = Math.hypot(p.x - g.center.x, p.y - g.center.y)
      const end = (t: number) => Math.hypot(p.x - (g.center.x + g.radius * Math.cos(t)), p.y - (g.center.y + g.radius * Math.sin(t)))
      const d = onArc ? Math.abs(r - g.radius) : Math.min(end(g.start), end(g.end))
      return { tier: d <= tol ? 0 : 2, d, a: 0 }
    }
    case 'region': {
      // a hatch or region by its loops (a box when its outline is unknown): inside — an odd number of loops
      // around the cursor, so a hole or an empty corner of an L-shaped hatch is not on it
      const b = boxOfLoops(g.loops)
      if (!b) return { tier: 2, d: Infinity, a: 0 }
      if (boxDist(b) > tol) return { tier: 2, d: boxDist(b), a: 0 }
      let inside = false
      let edge = Infinity
      for (const l of g.loops) {
        if (pointInPolygon(p, l)) inside = !inside
        for (let i = 0; i < l.length; i++) edge = Math.min(edge, pointSegmentDistance(p, l[i], l[(i + 1) % l.length]))
      }
      if (inside) return { tier: 1, d: 0, a: g.area || boxArea(b) }
      return edge <= tol ? { tier: 1, d: edge, a: g.area || boxArea(b) } : { tier: 2, d: edge, a: 0 }
    }
    case 'dimension':
    case 'block':
    case 'other': {
      const b = g.box
      const d = boxDist(b)
      if (solid && d === 0) {
        const edge = Math.min(p.x - b.minX, b.maxX - p.x, p.y - b.minY, b.maxY - p.y)
        if (edge > tol) return { tier: 1, d: 0, a: boxArea(b) }
        return { tier: 0, d: edge, a: boxArea(b) }
      }
      // texts, dimensions, splines…: thin or small — near / on their box counts as on the object
      return d <= tol ? { tier: 0, d, a: boxArea(b) } : { tier: 2, d, a: 0 }
    }
  }
}

function boxOfLoops(loops: Pt[][]): Box | null {
  let b: Box | null = null
  for (const l of loops)
    for (const q of l) b = b ? { minX: Math.min(b.minX, q.x), minY: Math.min(b.minY, q.y), maxX: Math.max(b.maxX, q.x), maxY: Math.max(b.maxY, q.y) } : { minX: q.x, minY: q.y, maxX: q.x, maxY: q.y }
  return b
}
