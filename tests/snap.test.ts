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
