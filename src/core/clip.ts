// Clipped block references (XCLIP): what of a block's contents is shown. Pure geometry, no CAD engine.
import { pointInPolygon } from './geometry'
import type { Pt } from './model'

/**
 * A clip boundary of one block reference, in the coordinates its contents are tested in. `inverted` — the
 * part inside the boundary is hidden (XCLIP "invert"), otherwise the part outside it.
 */
export interface ClipRegion {
  polygon: Pt[]
  inverted: boolean
}

/** Is a point shown through every clip around it? */
export function visibleIn(p: Pt, regions: readonly ClipRegion[]): boolean {
  for (const r of regions) if (pointInPolygon(p, r.polygon) === r.inverted) return false
  return true
}

/** A clip boundary carried to other coordinates (a block transform, a viewport). */
export function mapRegion(r: ClipRegion, f: (p: Pt) => Pt): ClipRegion {
  return { polygon: r.polygon.map(f), inverted: r.inverted }
}

/** Where segment a–b crosses the edges of a polygon, as parameters strictly between 0 and 1. */
function crossings(a: Pt, b: Pt, poly: readonly Pt[], out: number[]): void {
  const dx = b.x - a.x
  const dy = b.y - a.y
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]
    const q = poly[(i + 1) % poly.length]
    const ex = q.x - p.x
    const ey = q.y - p.y
    const den = dx * ey - dy * ex
    if (Math.abs(den) < 1e-15) continue
    const t = ((p.x - a.x) * ey - (p.y - a.y) * ex) / den
    const u = ((p.x - a.x) * dy - (p.y - a.y) * dx) / den
    if (t > 1e-12 && t < 1 - 1e-12 && u >= 0 && u <= 1) out.push(t)
  }
}

/**
 * The shown pieces of a polyline (closed: back to its first point) through clips: the line is cut where it
 * crosses a boundary and the pieces between are kept when their middle is shown. A line wholly shown comes
 * back as one piece; one wholly hidden as none.
 */
export function clipPolyline(pts: readonly Pt[], closed: boolean, regions: readonly ClipRegion[]): Pt[][] {
  if (!regions.length || pts.length < 2) return pts.length ? [[...pts]] : []
  const path = closed ? [...pts, pts[0]] : [...pts]
  const out: Pt[][] = []
  let cur: Pt[] | undefined
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i]
    const b = path[i + 1]
    const ts = [0, 1]
    for (const r of regions) crossings(a, b, r.polygon, ts)
    ts.sort((x, y) => x - y)
    const at = (t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
    for (let k = 0; k + 1 < ts.length; k++) {
      if (ts[k + 1] - ts[k] < 1e-12) continue
      const shown = visibleIn(at((ts[k] + ts[k + 1]) / 2), regions)
      if (!shown) {
        cur = undefined
        continue
      }
      const s = at(ts[k])
      const e = at(ts[k + 1])
      if (!cur) out.push((cur = [s]))
      cur.push(e)
    }
  }
  // a closed line shown across its start: its first and last pieces are one
  if (closed && out.length > 1) {
    const first = out[0]
    const last = out[out.length - 1]
    const f = first[0]
    const l = last[last.length - 1]
    if (Math.hypot(f.x - l.x, f.y - l.y) < 1e-12) {
      out.pop()
      out[0] = [...last, ...first.slice(1)]
    }
  }
  return out
}

/**
 * Is any part of the inside of a closed outline (a box, a hatch) shown? Either some of its edge is, or a shown
 * part lies wholly inside it — and the edge of such a part is made of boundaries, so some boundary is then shown
 * (through all the other clips) inside the outline. False when it is wholly hidden.
 */
export function anyShown(outline: readonly Pt[], regions: readonly ClipRegion[]): boolean {
  if (!regions.length) return true
  if (clipPolyline(outline, true, regions).length) return true
  const inside: ClipRegion = { polygon: [...outline], inverted: false }
  return regions.some((r, i) => clipPolyline(r.polygon, true, [...regions.filter((_, j) => j !== i), inside]).length > 0)
}
