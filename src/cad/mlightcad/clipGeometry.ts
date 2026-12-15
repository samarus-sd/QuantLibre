import { anyShown, type ClipRegion, clipPolyline, visibleIn } from '../../core/clip'
import { arcSweep, type Box, circlePoints, pointInPolygon, pointSegmentDistance, polygonArea, regionParts, tessellateBulgePolyline } from '../../core/geometry'
import type { Pt } from '../../core/model'
import type { CadGeometry } from '../engine'
import { proximity } from './proximity'

const boxLoop = (b: Box): Pt[] => [
  { x: b.minX, y: b.minY },
  { x: b.maxX, y: b.minY },
  { x: b.maxX, y: b.maxY },
  { x: b.minX, y: b.maxY }
]

function arcPoints(c: Pt, r: number, start: number, end: number): Pt[] {
  const sweep = arcSweep(start, end)
  const n = Math.max(8, Math.ceil(sweep / (Math.PI / 48)))
  const out: Pt[] = []
  for (let i = 0; i <= n; i++) {
    const t = start + (sweep * i) / n
    out.push({ x: c.x + r * Math.cos(t), y: c.y + r * Math.sin(t) })
  }
  return out
}

/**
 * What of a geometry inside clipped block references is shown (`regions` in the same coordinates): a line, arc
 * or circle wholly shown comes back as it is, one crossing a boundary as the polylines of its shown pieces, one
 * wholly hidden as nothing. Hatches, texts, blocks and the like are kept whole while any of them shows.
 */
export function clipGeometry(g: CadGeometry, regions: readonly ClipRegion[]): CadGeometry[] {
  if (!regions.length) return [g]
  let pts: Pt[]
  let closed: boolean
  switch (g.kind) {
    case 'curve':
      pts = tessellateBulgePolyline(g.vertices, g.closed)
      closed = g.closed
      break
    case 'circle':
      pts = circlePoints(g.center, g.radius, 96)
      closed = true
      break
    case 'arc':
      pts = arcPoints(g.center, g.radius, g.start, g.end)
      closed = false
      break
    case 'region':
      return g.loops.length && anyShown(g.loops[0], regions) ? [g] : []
    default:
      return anyShown(boxLoop(g.box), regions) ? [g] : []
  }
  if (pts.length === 1) return visibleIn(pts[0], regions) ? [g] : []
  const pieces = clipPolyline(pts, closed, regions)
  // nothing cut off: one piece through every point from the first (a closed one back to it)
  const same = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-9
  const p = pieces[0]
  if (pieces.length === 1 && p.length === pts.length + (closed ? 1 : 0) && p.every((q, i) => same(q, pts[i % pts.length]))) return [g]
  // pieces of a circle, an arc or a smooth curve are samples: only their ends are ends
  const smooth = g.kind !== 'curve' || g.smooth === true
  // pieces of a sampled outline keep only its corners as ends
  const sampled = g.kind === 'curve' && g.sampled === true
  return pieces.map(p => ({ kind: 'curve', vertices: p.map(q => ({ x: q.x, y: q.y, bulge: 0 })), closed: false, ...(smooth ? { smooth } : sampled ? { sampled } : {}) }))
}

/**
 * The part of a hatch or region the cursor is on (inside its outer ring and outside its holes; otherwise the
 * nearest one), as a region of its own: its outer ring, its holes, and their area. A one-part one comes back
 * as it is, keeping the engine's exact area.
 */
export function regionPartAt(g: Extract<CadGeometry, { kind: 'region' }>, p: Pt): CadGeometry {
  const parts = g.parts ?? regionParts(g.loops)
  if (parts.length <= 1) return g
  const ring = (i: number) => g.loops[i]
  const edge = (r: readonly Pt[]) => {
    let d = Infinity
    for (let i = 0; i < r.length; i++) d = Math.min(d, pointSegmentDistance(p, r[i], r[(i + 1) % r.length]))
    return d
  }
  const part =
    parts.find(x => pointInPolygon(p, ring(x.outer)) && !x.holes.some(h => pointInPolygon(p, ring(h)))) ??
    parts.reduce((a, b) => (edge(ring(b.outer)) < edge(ring(a.outer)) ? b : a))
  const loops = [ring(part.outer), ...part.holes.map(ring)]
  const area = polygonArea(loops[0]) - loops.slice(1).reduce((s, h) => s + polygonArea(h), 0)
  return { kind: 'region', loops, area, parts: [{ outer: 0, holes: loops.slice(1).map((_, i) => i + 1) }] }
}

/**
 * What a click at `p` takes of an object (`regions` — the clips of the block references around it, in the same
 * coordinates): the shown piece of it nearest the cursor, and of a hatch the part under it. Null when none of it
 * is shown.
 */
export function pickedPart(g: CadGeometry, regions: readonly ClipRegion[], p: Pt, tol: number): CadGeometry | null {
  const pieces = clipGeometry(g, regions).map(x => (x.kind === 'region' ? regionPartAt(x, p) : x))
  if (pieces.length <= 1) return pieces[0] ?? null
  let best = pieces[0]
  let rank = proximity(best, p, tol)
  for (const x of pieces.slice(1)) {
    const r = proximity(x, p, tol)
    if (r.tier < rank.tier || (r.tier === rank.tier && (r.d < rank.d || (r.d === rank.d && r.a < rank.a)))) {
      best = x
      rank = r
    }
  }
  return best
}
