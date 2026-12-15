import { describe, expect, it } from 'vitest'

import { bulgeMidpoint, chooseSnap, intersectionsNear, type SnapKind, snapPointsOf } from '../src/core/snap'

const all = new Set<SnapKind>(['end', 'mid', 'center', 'quadrant', 'intersection', 'nearest', 'insertion'])
const line = (x1: number, y1: number, x2: number, y2: number) => ({ kind: 'curve' as const, vertices: [{ x: x1, y: y1 }, { x: x2, y: y2 }], closed: false })

describe('snap points', () => {
  it('line: ends, middle, nearest', () => {
    const pts = snapPointsOf(line(0, 0, 10, 0), all, { x: 3, y: 1 })
    expect(pts.filter(p => p.kind === 'end').map(p => p.p)).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }])
    expect(pts.find(p => p.kind === 'mid')!.p).toEqual({ x: 5, y: 0 })
    expect(pts.find(p => p.kind === 'nearest')!.p).toEqual({ x: 3, y: 0 })
  })

  it('only the enabled modes', () => {
    const pts = snapPointsOf(line(0, 0, 10, 0), new Set<SnapKind>(['end']), { x: 3, y: 1 })
    expect(pts.every(p => p.kind === 'end')).toBe(true)
  })

  it('middle of a half-circle bulge lies on the arc', () => {
    // from (-1,0) to (1,0) with bulge 1 (CCW, 180°): the arc passes through (0,-1)
    const m = bulgeMidpoint({ x: -1, y: 0 }, { x: 1, y: 0 }, 1)
    expect(m.x).toBeCloseTo(0, 12)
    expect(m.y).toBeCloseTo(-1, 12)
  })

  it('circle: centre and quadrants; arc: only quadrants on the arc', () => {
    const c = snapPointsOf({ kind: 'circle', center: { x: 0, y: 0 }, radius: 2 }, all, { x: 5, y: 0 })
    expect(c.filter(p => p.kind === 'quadrant')).toHaveLength(4)
    expect(c.find(p => p.kind === 'center')!.p).toEqual({ x: 0, y: 0 })
    const a = snapPointsOf({ kind: 'arc', center: { x: 0, y: 0 }, radius: 1, start: 0, end: Math.PI / 2 }, all, { x: 1, y: 1 })
    expect(a.filter(p => p.kind === 'quadrant')).toHaveLength(2)
    expect(a.find(p => p.kind === 'mid')!.p.x).toBeCloseTo(Math.SQRT1_2, 12)
  })

  it('intersection of two crossing lines near the cursor', () => {
    const xs = intersectionsNear([line(-5, 0, 5, 0), line(0, -5, 0, 5)], { x: 0.2, y: 0.1 }, 1)
    expect(xs).toHaveLength(1)
    expect(xs[0].p.x).toBeCloseTo(0, 12)
    expect(xs[0].p.y).toBeCloseTo(0, 12)
  })

  it('choice: closest real snap point wins over nearest; nothing beyond the aperture', () => {
    const cursor = { x: 0.3, y: 0.2 }
    const pts = [...snapPointsOf(line(0, 0, 10, 0), all, cursor)]
    expect(chooseSnap(pts, cursor, 1)!.kind).toBe('end')
    const c2 = { x: 3, y: 0.2 }
    expect(chooseSnap(snapPointsOf(line(0, 0, 10, 0), all, c2), c2, 1)!.kind).toBe('nearest')
    const c3 = { x: 3, y: 5 }
    expect(chooseSnap(snapPointsOf(line(0, 0, 10, 0), all, c3), c3, 1)).toBeNull()
  })
})

describe('snap points of sampled outlines (hatch rings)', () => {
  const all = new Set(['end', 'mid'] as const)

  it('only corners are ends; each edge between corners has one middle, arcs included', () => {
    // a quarter disc of radius 10: two straight edges and an arc sampled in 16 steps
    const ring = [{ x: 0, y: 0 }, { x: 10, y: 0 }]
    for (let k = 1; k <= 16; k++) ring.push({ x: 10 * Math.cos((Math.PI * k) / 32), y: 10 * Math.sin((Math.PI * k) / 32) })
    const pts = snapPointsOf({ kind: 'curve', vertices: ring, closed: true, sampled: true }, all, { x: 0, y: 0 })
    const ends = pts.filter(p => p.kind === 'end').map(p => p.p)
    expect(ends.map(p => [Math.round(p.x * 1e9) / 1e9, Math.round(p.y * 1e9) / 1e9])).toEqual([[0, 0], [10, 0], [0, 10]])
    const mids = pts.filter(p => p.kind === 'mid').map(p => p.p)
    expect(mids).toHaveLength(3)
    expect(mids[0]).toEqual({ x: 5, y: 0 })
    // the middle of the arc's sampled length
    expect(mids[1].x).toBeCloseTo(10 * Math.SQRT1_2, 6)
    expect(mids[1].y).toBeCloseTo(10 * Math.SQRT1_2, 6)
    expect(mids[2].x).toBeCloseTo(0, 9)
    expect(mids[2].y).toBeCloseTo(5, 9)
  })

  it('a sampled circle has no corners', () => {
    const ring = Array.from({ length: 32 }, (_, k) => ({ x: Math.cos((Math.PI * k) / 16), y: Math.sin((Math.PI * k) / 16) }))
    expect(snapPointsOf({ kind: 'curve', vertices: ring, closed: true, sampled: true }, all, { x: 0, y: 0 })).toEqual([])
  })
})

describe('snap points of smooth curves', () => {
  it('samples of an ellipse or a spline: ends and middle of the curve, not of every sample', () => {
    const arc = Array.from({ length: 17 }, (_, i) => ({ x: Math.cos((i * Math.PI) / 16) * 10, y: Math.sin((i * Math.PI) / 16) * 5 }))
    const pts = snapPointsOf({ kind: 'curve', vertices: arc, closed: false, smooth: true }, all, { x: 0, y: 6 })
    expect(pts.filter(p => p.kind === 'end')).toHaveLength(2)
    const mid = pts.find(p => p.kind === 'mid')!.p
    expect(mid.x).toBeCloseTo(0, 6)
    expect(mid.y).toBeCloseTo(5, 6)
    expect(pts.find(p => p.kind === 'nearest')).toBeDefined()
    // a closed one has no ends
    const ring = arc.concat(arc.slice(1, -1).map(p => ({ x: p.x, y: -p.y })).reverse())
    expect(snapPointsOf({ kind: 'curve', vertices: ring, closed: true, smooth: true }, all, { x: 0, y: 6 }).filter(p => p.kind !== 'nearest')).toEqual([])
  })
})
