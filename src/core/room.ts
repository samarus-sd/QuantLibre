// Room by click: the outline of the space around a point, bounded by the linework of the drawing (walls),
// with openings up to `gap` wide (doors) closed. Raster method: the lines are drawn on a grid, everything
// closer than gap/2 to a line is a wall (a distance transform), the free space around the point is filled,
// its boundary traced and simplified, moved back to the wall faces by gap/2, and its corners snapped to the
// nearest ends of the lines. Pure: no DOM, no engine. Experimental (research item B10).
import { type Box, dist, signedArea } from './geometry'
import type { Pt } from './model'

export interface RoomOptions {
  /** Widest opening closed, drawing units (a door: about a metre). */
  gap: number
  /** Grid cells along the longer side of the box (resolution). */
  cells?: number
}

export type RoomResult = { ok: true; outline: Pt[]; holes: Pt[][] } | { ok: false; error: 'onWall' | 'open' | 'empty' | 'tooSmall' }

/** Finds the room around `seed` within `box`, bounded by `segments`. */
export function findRoom(segments: readonly (readonly [Pt, Pt])[], seed: Pt, box: Box, opts: RoomOptions): RoomResult {
  const w0 = box.maxX - box.minX
  const h0 = box.maxY - box.minY
  if (!(w0 > 0) || !(h0 > 0) || !segments.length) return { ok: false, error: 'empty' }
  const cells = Math.max(64, Math.min(4096, opts.cells ?? 2048))
  const px = Math.max(w0, h0) / cells
  const W = Math.ceil(w0 / px) + 2
  const H = Math.ceil(h0 / px) + 2
  const ox = box.minX - px
  const oy = box.minY - px
  const toCell = (p: Pt) => ({ x: (p.x - ox) / px, y: (p.y - oy) / px })
  const N = W * H
  // 1. the lines, one cell thick
  const wall = new Uint8Array(N)
  for (const [a, b] of segments) {
    const ca = toCell(a)
    const cb = toCell(b)
    const steps = Math.max(1, Math.ceil(Math.hypot(cb.x - ca.x, cb.y - ca.y) * 2))
    for (let i = 0; i <= steps; i++) {
      const x = Math.floor(ca.x + ((cb.x - ca.x) * i) / steps)
      const y = Math.floor(ca.y + ((cb.y - ca.y) * i) / steps)
      if (x >= 0 && y >= 0 && x < W && y < H) wall[y * W + x] = 1
    }
  }
  // 2. closer than gap/2 to a line is blocked (at least the line and its 8 neighbours: no leaks between diagonal cells)
  const r = Math.max(1, opts.gap / 2 / px)
  const d2 = distanceTransform(wall, W, H)
  const blocked = (i: number) => d2[i] <= r * r
  // 3. the free space around the point
  const s = toCell(seed)
  const sx = Math.floor(s.x)
  const sy = Math.floor(s.y)
  if (sx < 0 || sy < 0 || sx >= W || sy >= H) return { ok: false, error: 'open' }
  if (blocked(sy * W + sx)) return { ok: false, error: 'onWall' }
  const inside = new Uint8Array(N)
  const stack = [sy * W + sx]
  inside[stack[0]] = 1
  let count = 0
  while (stack.length) {
    const i = stack.pop()!
    count++
    const x = i % W
    const y = (i - x) / W
    if (x === 0 || y === 0 || x === W - 1 || y === H - 1) return { ok: false, error: 'open' }
    for (const j of [i - 1, i + 1, i - W, i + W]) {
      if (inside[j] || blocked(j)) continue
      inside[j] = 1
      stack.push(j)
    }
  }
  if (count < 4) return { ok: false, error: 'tooSmall' }
  // 4. its boundary: loops along cell edges; the outer one has the largest area, the others are islands (columns)
  const loops = traceLoops(inside, W, H).map(l => simplify(l, 1.2))
  if (!loops.length) return { ok: false, error: 'empty' }
  loops.sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)))
  const toWorld = (c: Pt) => ({ x: ox + c.x * px, y: oy + c.y * px })
  // 5. back to the wall faces: the free space ends gap/2 (and half a cell) before the lines
  const back = opts.gap / 2 + px / 2
  const ends = endpointIndex(segments, px * 3)
  const finish = (loop: Pt[], outer: boolean) => {
    let pts = loop.map(toWorld)
    // outer ring counter-clockwise, holes clockwise: the offset then always moves away from the room
    if (signedArea(pts) > 0 !== outer) pts = pts.reverse()
    pts = offsetRing(pts, back)
    // corners onto the ends of the lines; across an opening (two corners on line ends no farther apart than
    // the gap, with only free points between them) a straight line from jamb to jamb
    const ring = pts.map(p => {
      const q = ends.snap(p)
      return { p: q ?? p, snapped: !!q }
    })
    return dedupe(bridgeOpenings(ring, opts.gap * 1.05), px / 4)
  }
  const outline = finish(loops[0], true)
  if (outline.length < 3) return { ok: false, error: 'tooSmall' }
  const holes = loops
    .slice(1)
    .map(l => finish(l, false))
    .filter(l => l.length >= 3 && Math.abs(signedArea(l)) > px * px * 4)
  return { ok: true, outline, holes }
}

/** Squared distance (cells) of every cell to the nearest set cell (Felzenszwalb–Huttenlocher, exact). */
export function distanceTransform(mask: Uint8Array, W: number, H: number): Float64Array {
  const INF = 1e20
  const out = new Float64Array(W * H)
  const f = new Float64Array(Math.max(W, H))
  const d = new Float64Array(Math.max(W, H))
  const v = new Int32Array(Math.max(W, H))
  const z = new Float64Array(Math.max(W, H) + 1)
  const pass = (n: number) => {
    let k = 0
    v[0] = 0
    z[0] = -INF
    z[1] = INF
    for (let q = 1; q < n; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
      while (s <= z[k]) {
        k--
        s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
      }
      k++
      v[k] = q
      z[k] = s
      z[k + 1] = INF
    }
    k = 0
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++
      d[q] = (q - v[k]) * (q - v[k]) + f[v[k]]
    }
  }
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) f[y] = mask[y * W + x] ? 0 : INF
    pass(H)
    for (let y = 0; y < H; y++) out[y * W + x] = d[y]
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) f[x] = out[y * W + x]
    pass(W)
    for (let x = 0; x < W; x++) out[y * W + x] = d[x]
  }
  return out
}

/** Closed loops along the edges between set and unset cells (corner coordinates), each a ring of corners. */
export function traceLoops(mask: Uint8Array, W: number, H: number): Pt[][] {
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && mask[y * W + x] === 1
  // directed edges with the set cell on the left: start corner → end corner
  const next = new Map<number, number[]>()
  const key = (x: number, y: number) => y * (W + 1) + x
  const add = (x0: number, y0: number, x1: number, y1: number) => {
    const k = key(x0, y0)
    const list = next.get(k)
    const e = key(x1, y1)
    if (list) list.push(e)
    else next.set(k, [e])
  }
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (!at(x, y)) continue
      if (!at(x, y - 1)) add(x, y, x + 1, y) // bottom edge, going +x
      if (!at(x + 1, y)) add(x + 1, y, x + 1, y + 1) // right edge, going +y
      if (!at(x, y + 1)) add(x + 1, y + 1, x, y + 1) // top edge, going −x
      if (!at(x - 1, y)) add(x, y + 1, x, y) // left edge, going −y
    }
  const loops: Pt[][] = []
  const pt = (k: number) => ({ x: k % (W + 1), y: Math.floor(k / (W + 1)) })
  for (const start of [...next.keys()]) {
    while (next.get(start)?.length) {
      const ring: Pt[] = []
      let cur = start
      let prevDir: Pt | undefined
      for (let guard = 0; guard < 4 * W * H + 4; guard++) {
        const list = next.get(cur)
        if (!list?.length) break
        // at a corner touched twice (two cells meeting diagonally) keep the turn to the left
        let pick = 0
        if (list.length > 1 && prevDir) {
          const c = pt(cur)
          const score = (e: number) => {
            const p = pt(e)
            const dx = p.x - c.x
            const dy = p.y - c.y
            return prevDir!.x * dy - prevDir!.y * dx
          }
          pick = list.reduce((best, e, i) => (score(e) > score(list[best]) ? i : best), 0)
        }
        const nxt = list.splice(pick, 1)[0]
        const a = pt(cur)
        const b = pt(nxt)
        prevDir = { x: b.x - a.x, y: b.y - a.y }
        ring.push(a)
        cur = nxt
        if (cur === start) break
      }
      if (ring.length >= 4) loops.push(ring)
    }
  }
  return loops
}

/** Douglas–Peucker on a closed ring (cell units); also drops points on a straight run. */
export function simplify(ring: readonly Pt[], tol: number): Pt[] {
  if (ring.length < 4) return [...ring]
  // split the ring at its two farthest points and simplify both halves
  const i0 = 0
  let i1 = 0
  let best = -1
  for (let i = 0; i < ring.length; i++) {
    const d = dist(ring[0], ring[i])
    if (d > best) [best, i1] = [d, i]
  }
  const keep = new Uint8Array(ring.length)
  keep[i0] = keep[i1] = 1
  const dp = (a: number, b: number) => {
    // points strictly between a and b, going forward around the ring
    const n = ring.length
    let far = -1
    let fd = tol
    const pa = ring[a]
    const pb = ring[b]
    for (let i = (a + 1) % n; i !== b; i = (i + 1) % n) {
      const d = lineDistance(ring[i], pa, pb)
      if (d > fd) [fd, far] = [d, i]
    }
    if (far < 0) return
    keep[far] = 1
    dp(a, far)
    dp(far, b)
  }
  dp(i0, i1)
  dp(i1, i0)
  return ring.filter((_, i) => keep[i])
}

function lineDistance(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const l = Math.hypot(dx, dy)
  if (!l) return dist(p, a)
  return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / l
}

/**
 * A ring moved by `d` to the right of its direction (outwards for a counter-clockwise ring): each edge is
 * shifted and the corners are where the shifted edges meet (a very sharp corner is cut at 4 d).
 */
export function offsetRing(ring: readonly Pt[], d: number): Pt[] {
  const n = ring.length
  if (n < 3) return [...ring]
  const shifted = ring.map((a, i) => {
    const b = ring[(i + 1) % n]
    const l = Math.hypot(b.x - a.x, b.y - a.y) || 1
    const nx = (b.y - a.y) / l
    const ny = -(b.x - a.x) / l
    return { a: { x: a.x + nx * d, y: a.y + ny * d }, b: { x: b.x + nx * d, y: b.y + ny * d } }
  })
  return ring.map((p, i) => {
    const e0 = shifted[(i - 1 + n) % n]
    const e1 = shifted[i]
    const x = lineIntersection(e0.a, e0.b, e1.a, e1.b)
    if (!x || dist(x, p) > 4 * Math.abs(d)) return e1.a
    return x
  })
}

function lineIntersection(a: Pt, b: Pt, c: Pt, e: Pt): Pt | null {
  const r = { x: b.x - a.x, y: b.y - a.y }
  const s = { x: e.x - c.x, y: e.y - c.y }
  const den = r.x * s.y - r.y * s.x
  if (Math.abs(den) < 1e-12 * (Math.hypot(r.x, r.y) * Math.hypot(s.x, s.y) || 1)) return null
  const t = ((c.x - a.x) * s.y - (c.y - a.y) * s.x) / den
  return { x: a.x + t * r.x, y: a.y + t * r.y }
}

/** Points between two snapped corners no farther apart than `gap` are dropped (the opening is closed straight). */
function bridgeOpenings(ring: { p: Pt; snapped: boolean }[], gap: number): Pt[] {
  const n = ring.length
  const idx = ring.map((r, i) => (r.snapped ? i : -1)).filter(i => i >= 0)
  if (idx.length < 2 || idx.length === n) return ring.map(r => r.p)
  const drop = new Uint8Array(n)
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k]
    const j = idx[(k + 1) % idx.length]
    const between = (j - i + n) % n - 1
    if (between < 1 || between > n - 3) continue
    if (dist(ring[i].p, ring[j].p) > gap) continue
    for (let m = (i + 1) % n; m !== j; m = (m + 1) % n) drop[m] = 1
  }
  return ring.filter((_, i) => !drop[i]).map(r => r.p)
}

/** The ends of the lines on a grid: the nearest end within `tol` of a point, or undefined. */
function endpointIndex(segments: readonly (readonly [Pt, Pt])[], tol: number): { snap(p: Pt): Pt | undefined } {
  const cell = tol
  const grid = new Map<string, Pt[]>()
  const k = (x: number, y: number) => `${x},${y}`
  for (const s of segments)
    for (const p of s) {
      const key = k(Math.floor(p.x / cell), Math.floor(p.y / cell))
      const list = grid.get(key)
      if (list) list.push(p)
      else grid.set(key, [p])
    }
  return {
    snap(p: Pt): Pt | undefined {
      const cx = Math.floor(p.x / cell)
      const cy = Math.floor(p.y / cell)
      let best: Pt | undefined
      let bd = tol
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (const q of grid.get(k(cx + dx, cy + dy)) ?? []) {
            const d = dist(p, q)
            if (d <= bd) [bd, best] = [d, q]
          }
      return best ? { x: best.x, y: best.y } : undefined
    }
  }
}

function dedupe(pts: Pt[], tol: number): Pt[] {
  const out: Pt[] = []
  for (const p of pts) if (!out.length || dist(out[out.length - 1], p) > tol) out.push(p)
  while (out.length > 1 && dist(out[0], out[out.length - 1]) <= tol) out.pop()
  // points on a straight line between their neighbours
  return out.filter((p, i) => {
    const a = out[(i - 1 + out.length) % out.length]
    const b = out[(i + 1) % out.length]
    return lineDistance(p, a, b) > tol || out.length <= 3
  })
}
