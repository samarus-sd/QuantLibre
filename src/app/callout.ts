// Measurement callouts on the drawing: which measurement is under the cursor, where its callout is
// anchored and where the callout box goes. Close to a measurement (a few px) counts as on it.
// Screen coordinates only; no DOM, no CAD engine.
import { type Box, centroid, pointInPolygon, pointSegmentDistance, signedArea } from '../core/geometry'
import { type GroupKind, isAreaKind, type Pt } from '../core/model'

export interface CalloutTarget {
  id: string
  kind: GroupKind
  /** Points on the screen. */
  pts: Pt[]
  /** Half size of a count marker on the screen (px). */
  markerR?: number
  /** Count by object: the counted object of each point (screen); null — it is off the view, undefined — not found. */
  items?: (CalloutItem | null | undefined)[]
}

/** A counted object on the screen: its linework and box. */
export interface CalloutItem {
  strokes: Pt[][]
  box: Box
}

export interface CalloutHit {
  id: string
  /** Where the leader starts (screen). */
  anchor: Pt
  /** Stable while the cursor stays on the same part: a redraw is needed only when it changes. */
  key: string
}

/**
 * The measurement under the cursor. Markers and lines (also the lines of counted objects) win over
 * insides; of several insides — areas and the boxes of counted objects — the smallest one wins (a room
 * inside a floor outline). Later targets are drawn on top and win ties.
 */
export function hitTarget(targets: readonly CalloutTarget[], p: Pt, view: { w: number; h: number }, tolPx = 8): CalloutHit | null {
  let edge: { hit: CalloutHit; d: number } | null = null
  let inside: { hit: CalloutHit; area: number } | null = null
  const better = (d: number) => !edge || d <= edge.d
  for (const tg of targets) {
    const { pts } = tg
    if (!pts.length) continue
    if (tg.kind === 'count') {
      const r = Math.max(tolPx + 2, (tg.markerR ?? 0) + 2)
      pts.forEach((q, i) => {
        const key = `${tg.id}#${i}`
        const it = tg.items?.[i]
        if (it === null) return
        if (it) {
          // the object itself: near its lines like a line; inside its box like the inside of an area
          // (so a room inside a large counted block still answers, and a door inside a room wins)
          const b = it.box
          if (p.x < b.minX - tolPx || p.x > b.maxX + tolPx || p.y < b.minY - tolPx || p.y > b.maxY + tolPx) return
          const d = strokeDistance(it.strokes, p)
          if (d <= tolPx) {
            if (better(d)) edge = { hit: { id: tg.id, anchor: objectAnchor(it), key }, d }
          } else if (p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY) {
            const area = (b.maxX - b.minX) * (b.maxY - b.minY)
            if (!inside || area <= inside.area) inside = { hit: { id: tg.id, anchor: objectAnchor(it), key }, area }
          }
          return
        }
        const d = Math.hypot(q.x - p.x, q.y - p.y)
        if (d <= r && better(d)) edge = { hit: { id: tg.id, anchor: q, key }, d }
      })
      continue
    }
    const closed = isAreaKind(tg.kind)
    const n = closed ? pts.length : pts.length - 1
    for (let i = 0; i < n; i++) {
      const a = pts[i]
      const b = pts[(i + 1) % pts.length]
      const d = pointSegmentDistance(p, a, b)
      if (d > tolPx || !better(d)) continue
      // an area is labelled at its inner point; a line at the middle of the segment under the cursor
      const anchor = closed ? areaAnchor(pts, view) ?? nearestOn(p, a, b) : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      edge = { hit: { id: tg.id, anchor, key: `${tg.id}#${closed ? 'a' : i}` }, d }
    }
    if (closed && pts.length > 2 && pointInPolygon(p, pts)) {
      const area = Math.abs(signedArea(pts))
      if (!inside || area <= inside.area) {
        const at = areaAnchor(pts, view)
        inside = { hit: at ? { id: tg.id, anchor: at, key: `${tg.id}#a` } : { id: tg.id, anchor: p, key: `${tg.id}@${Math.round(p.x)},${Math.round(p.y)}` }, area }
      }
    }
  }
  return (edge as { hit: CalloutHit } | null)?.hit ?? (inside as { hit: CalloutHit } | null)?.hit ?? null
}

function strokeDistance(strokes: readonly Pt[][], p: Pt): number {
  let d = Infinity
  for (const s of strokes) for (let i = 0; i + 1 < s.length; i++) d = Math.min(d, pointSegmentDistance(p, s[i], s[i + 1]))
  return d
}

/** A point of the object's linework nearest to the top right corner of its box: the callout goes up and right. */
export function objectAnchor(it: CalloutItem): Pt {
  const c = { x: it.box.maxX, y: it.box.minY }
  let best: Pt | undefined
  let bd = Infinity
  for (const s of it.strokes)
    for (const q of s) {
      const d = (q.x - c.x) ** 2 + (q.y - c.y) ** 2
      if (d < bd) (bd = d), (best = q)
    }
  return best ?? c
}

/** Inner point of an area visible on the view: its centroid when inside, else the middle of a visible edge. */
function areaAnchor(pts: readonly Pt[], view: { w: number; h: number }): Pt | null {
  const c = centroid(pts)
  if (pts.length > 2 && pointInPolygon(c, pts) && onView(c, view)) return c
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    if (onView(m, view)) return m
  }
  return null
}

export interface CalloutBox {
  x: number
  y: number
  w: number
  h: number
  /** End of the leader on the box. */
  elbow: Pt
}

/**
 * Place a callout box of size w×h for an anchor: up and to the right by a short leader, flipped to the
 * other side when it would leave the view.
 */
export function placeCallout(anchor: Pt, w: number, h: number, view: { w: number; h: number }, leader = 14): CalloutBox {
  const right = anchor.x + leader + w <= view.w - 2 || anchor.x - leader - w < 2
  const up = anchor.y - leader - h >= 2 || anchor.y + leader + h > view.h - 2
  const ex = anchor.x + (right ? leader : -leader)
  const ey = anchor.y + (up ? -leader : leader)
  const x = clamp(right ? ex : ex - w, 2, view.w - w - 2)
  const y = clamp(up ? ey - h : ey, 2, view.h - h - 2)
  return { x, y, w, h, elbow: { x: ex, y: ey } }
}

function onView(p: Pt, v: { w: number; h: number }): boolean {
  return p.x >= 0 && p.y >= 0 && p.x <= v.w && p.y <= v.h
}

function nearestOn(p: Pt, a: Pt, b: Pt): Pt {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const l2 = dx * dx + dy * dy
  const k = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0
  return { x: a.x + k * dx, y: a.y + k * dy }
}


function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}
