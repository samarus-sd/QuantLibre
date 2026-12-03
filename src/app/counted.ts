// Counted objects of a count measurement: which object of the drawing stands for which point.
// The project keeps only the points and the object path; the objects are looked up in the drawing
// and kept only where they still are at their points (a dragged point, a block moved or replaced in
// a new revision → that point is shown by its marker). Pure: no DOM, no CAD engine.
import { type Box, boxOf } from '../core/geometry'
import type { Pt } from '../core/model'
import type { ObjectGeometry } from '../cad/engine'
import { strokesOf } from './quantity'

/** A counted object in drawing coordinates: its linework and box. */
export interface CountedItem {
  strokes: Pt[][]
  box: Box
}

/** Tolerance for "the same insertion point" (drawing units): the points are copies of the inserts. */
export const INSERT_EPS = 1e-3

function itemOf(g: ObjectGeometry): CountedItem | undefined {
  const strokes = strokesOf(g.parts)
  const box = boxOf(strokes.flat())
  return box ? { strokes, box } : undefined
}

/**
 * Count by one object: the object, when the point is still on it. A block is counted at its insertion
 * point; another object at the click, which was within the pick aperture of it (`near`, drawing units).
 */
export function matchObject(point: Pt, g: ObjectGeometry | null, near: number): CountedItem | undefined {
  if (!g) return undefined
  const it = itemOf(g)
  if (!it) return undefined
  if (g.insert) return Math.hypot(point.x - g.insert.x, point.y - g.insert.y) <= INSERT_EPS ? it : undefined
  const b = it.box
  const tol = Math.max(near, Math.hypot(b.maxX - b.minX, b.maxY - b.minY) * 0.5)
  return point.x >= b.minX - tol && point.x <= b.maxX + tol && point.y >= b.minY - tol && point.y <= b.maxY + tol ? it : undefined
}

/**
 * All such blocks: for each point, the index of the instance inserted at it (each instance used once);
 * undefined — no instance there any more.
 */
export function matchInserts(points: readonly Pt[], inserts: readonly (Pt | undefined)[], eps = INSERT_EPS): (number | undefined)[] {
  const cell = eps * 4
  const grid = new Map<string, number[]>()
  const key = (x: number, y: number) => `${x},${y}`
  inserts.forEach((q, i) => {
    if (!q) return
    const k = key(Math.floor(q.x / cell), Math.floor(q.y / cell))
    const list = grid.get(k)
    if (list) list.push(i)
    else grid.set(k, [i])
  })
  const used = new Set<number>()
  return points.map(p => {
    const cx = Math.floor(p.x / cell)
    const cy = Math.floor(p.y / cell)
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const i of grid.get(key(cx + dx, cy + dy)) ?? []) {
          const q = inserts[i]!
          if (!used.has(i) && Math.hypot(p.x - q.x, p.y - q.y) <= eps) {
            used.add(i)
            return i
          }
        }
    return undefined
  })
}

/** Objects of one instance each: the item for each point, or undefined where its object is gone. */
export function matchInstances(points: readonly Pt[], inserts: readonly (Pt | undefined)[], geometryOf: (i: number) => ObjectGeometry | null): (CountedItem | undefined)[] {
  return matchInserts(points, inserts).map(i => {
    const g = i === undefined ? null : geometryOf(i)
    return g ? itemOf(g) : undefined
  })
}
