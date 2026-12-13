// Quantities of picked CAD objects (in drawing units). Uses the pure geometry core.
import {
  arcLength,
  boxOf,
  bulgePolylineArea,
  bulgePolylineLength,
  circlePoints,
  regionParts,
  tessellateBulgePolyline,
  type Box, arcSweep } from '../core/geometry'
import type { Pt } from '../core/model'
import type { CadGeometry } from '../cad/engine'

export interface ObjectQuantity {
  length?: number
  area?: number
  /** Outline for drawing/highlighting, in layout coordinates. */
  outline: Pt[]
  closed: boolean
  /** Holes of a hatch inside its outline: its area is the outline less them. */
  holes?: Pt[][]
}

export function quantityOf(g: CadGeometry): ObjectQuantity {
  switch (g.kind) {
    case 'curve': {
      const closed = g.closed || (g.vertices.length > 2 && samePt(g.vertices[0], g.vertices[g.vertices.length - 1]))
      const verts = closed && g.vertices.length > 2 && samePt(g.vertices[0], g.vertices[g.vertices.length - 1]) && !g.closed
        ? g.vertices.slice(0, -1)
        : g.vertices
      return {
        length: bulgePolylineLength(verts, closed),
        area: closed && (verts.length > 2 || (verts.length === 2 && verts.some(v => v.bulge))) ? bulgePolylineArea(verts) : undefined,
        outline: tessellateBulgePolyline(verts, closed),
        closed
      }
    }
    case 'circle':
      return {
        length: 2 * Math.PI * g.radius,
        area: Math.PI * g.radius * g.radius,
        outline: circlePoints(g.center, g.radius),
        closed: true
      }
    case 'arc': {
      const sweep = arcSweep(g.start, g.end)
      const n = Math.max(8, Math.ceil(sweep / (Math.PI / 24)))
      const outline: Pt[] = []
      for (let i = 0; i <= n; i++) {
        const t = g.start + (sweep * i) / n
        outline.push({ x: g.center.x + g.radius * Math.cos(t), y: g.center.y + g.radius * Math.sin(t) })
      }
      return { length: arcLength(g.radius, g.start, g.end), outline, closed: false }
    }
    case 'region': {
      // one part: its outer ring with the holes in it; several (islands side by side): the largest ring as the outline
      const parts = g.parts ?? regionParts(g.loops)
      if (parts.length !== 1) return { area: g.area, outline: g.loops[0] ?? [], closed: true }
      const holes = parts[0].holes.map(i => g.loops[i])
      return { area: g.area, outline: g.loops[parts[0].outer] ?? [], closed: true, ...(holes.length ? { holes } : {}) }
    }
    case 'dimension':
      // QS often takes a length straight from the dimension: its measured value is the length
      return { length: g.value !== undefined && g.value > 0 ? g.value : undefined, outline: boxPts(g.box), closed: true }
    case 'block':
    case 'other':
      return { outline: boxPts(g.box), closed: true }
  }
}

export function boxPts(b: Box): Pt[] {
  return [
    { x: b.minX, y: b.minY },
    { x: b.maxX, y: b.minY },
    { x: b.maxX, y: b.maxY },
    { x: b.minX, y: b.maxY }
  ]
}

export function geometryBox(g: CadGeometry): Box | null {
  if (g.kind === 'block' || g.kind === 'other' || g.kind === 'dimension') return g.box
  return boxOf(quantityOf(g).outline)
}

const samePt = (a: Pt, b: Pt) => Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9

/** Linework of an object for highlighting, in layout coordinates; closed outlines end at their start. */
export function strokesOf(gs: readonly CadGeometry[]): Pt[][] {
  const close = (o: Pt[]) => (o.length > 2 ? [...o, o[0]] : o)
  return gs
    .flatMap(g => {
      // a hatch or region: every loop of it, the holes too
      if (g.kind === 'region') return g.loops.map(close)
      const q = quantityOf(g)
      return [q.closed ? close(q.outline) : q.outline]
    })
    .filter(s => s.length > 1)
}
