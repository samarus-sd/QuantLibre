// Editing the points of a measurement on the drawing: which line can be edited and where its handles are.
// Pure geometry (no DOM); the overlay draws the handles, the app drags them.
import { type GroupKind, isAreaKind, type MeasureLine, type Pt } from '../core/model'

/** Fewest points a measurement of this kind keeps (count: points are only moved). */
export function minPoints(kind: GroupKind): number {
  return isAreaKind(kind) ? 3 : kind === 'length' ? 2 : Infinity
}

export interface EditHandles {
  /** Every point: drag to move, right click to delete. */
  vertices: Pt[]
  /** Middle of every segment (area: the closing one too): drag to insert a point there. */
  mids: { after: number; p: Pt }[]
}

export function editHandles(points: readonly Pt[], kind: GroupKind): EditHandles {
  const vertices = [...points]
  if (kind === 'count') return { vertices, mids: [] }
  const mids: EditHandles['mids'] = []
  const n = points.length
  const segs = isAreaKind(kind) ? n : n - 1
  for (let i = 0; i < segs; i++) {
    const a = points[i]
    const b = points[(i + 1) % n]
    mids.push({ after: i, p: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } })
  }
  return { vertices, mids }
}

export type HandleHit = { kind: 'vertex'; index: number } | { kind: 'mid'; after: number; p: Pt }

/** The handle under a screen point (vertices first), within `tolPx` screen pixels. */
export function handleAt(h: EditHandles, screen: Pt, toScreen: (p: Pt) => Pt, tolPx = 8): HandleHit | null {
  let best: HandleHit | null = null
  let bestD = tolPx
  h.vertices.forEach((v, index) => {
    const s = toScreen(v)
    const d = Math.hypot(s.x - screen.x, s.y - screen.y)
    if (d <= bestD) {
      bestD = d
      best = { kind: 'vertex', index }
    }
  })
  if (best) return best
  for (const m of h.mids) {
    const s = toScreen(m.p)
    const d = Math.hypot(s.x - screen.x, s.y - screen.y)
    if (d <= bestD) {
      bestD = d
      best = { kind: 'mid', after: m.after, p: m.p }
    }
  }
  return best
}

/** A measurement whose points can be edited: drawn by points or from an object; not a manual value. */
export function isEditable(l: MeasureLine): boolean {
  return l.method !== 'manual' && l.points.length > 0
}

/** The handles of one outline of what is edited: a measurement (-1), one of its cut-outs (0, 1, ...), a region frame. */
export interface RingHandles {
  ring: number
  h: EditHandles
}

/**
 * The handle under a screen point among several outlines: a point of any outline before the middle of a
 * segment (a corner of a cut-out on the edge of an area is still a corner), the nearest within `tolPx`.
 */
export function handleAtRings(rings: readonly RingHandles[], screen: Pt, toScreen: (p: Pt) => Pt, tolPx = 8): { ring: number; hit: HandleHit } | null {
  let best: { ring: number; hit: HandleHit } | null = null
  let bestD = tolPx
  for (const r of rings)
    r.h.vertices.forEach((v, index) => {
      const s = toScreen(v)
      const d = Math.hypot(s.x - screen.x, s.y - screen.y)
      if (d <= bestD) {
        bestD = d
        best = { ring: r.ring, hit: { kind: 'vertex', index } }
      }
    })
  if (best) return best
  for (const r of rings)
    for (const m of r.h.mids) {
      const s = toScreen(m.p)
      const d = Math.hypot(s.x - screen.x, s.y - screen.y)
      if (d <= bestD) {
        bestD = d
        best = { ring: r.ring, hit: { kind: 'mid', after: m.after, p: m.p } }
      }
    }
  return best
}

/** The outlines of a measurement whose points can be dragged: its own, then each cut-out of an area. */
export function lineRings(l: Pick<MeasureLine, 'points' | 'cutouts'>, kind: GroupKind): RingHandles[] {
  const rings: RingHandles[] = [{ ring: -1, h: editHandles(l.points, kind) }]
  if (isAreaKind(kind)) (l.cutouts ?? []).forEach((c, k) => rings.push({ ring: k, h: editHandles(c, 'area') }))
  return rings
}
