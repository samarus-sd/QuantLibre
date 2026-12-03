import { describe, expect, it } from 'vitest'

import { distanceTransform, findRoom, offsetRing, simplify, traceLoops } from '../src/core/room'
import { polygonArea } from '../src/core/geometry'
import type { Pt } from '../src/core/model'

const seg = (a: [number, number], b: [number, number]): [Pt, Pt] => [{ x: a[0], y: a[1] }, { x: b[0], y: b[1] }]
const rectSegs = (x0: number, y0: number, x1: number, y1: number): [Pt, Pt][] => [seg([x0, y0], [x1, y0]), seg([x1, y0], [x1, y1]), seg([x1, y1], [x0, y1]), seg([x0, y1], [x0, y0])]

/** A 10 × 8 m room, walls 0.2 m thick, a 0.9 m door in the bottom wall, a 0.4 m column; the next room to the right. */
function plan(): [Pt, Pt][] {
  return [
    // inner faces, bottom with the door between x = 4 and 4.9
    seg([0, 0], [4, 0]),
    seg([4.9, 0], [10, 0]),
    seg([10, 0], [10, 8]),
    seg([10, 8], [0, 8]),
    seg([0, 8], [0, 0]),
    // outer faces and the jambs
    seg([-0.2, -0.2], [4, -0.2]),
    seg([4.9, -0.2], [10.2, -0.2]),
    seg([10.2, -0.2], [10.2, 8.2]),
    seg([10.2, 8.2], [-0.2, 8.2]),
    seg([-0.2, 8.2], [-0.2, -0.2]),
    seg([4, 0], [4, -0.2]),
    seg([4.9, 0], [4.9, -0.2]),
    // the column
    ...rectSegs(3, 3, 3.4, 3.4),
    // the next room
    ...rectSegs(10.2, -0.2, 16, 8.2)
  ]
}

describe('room by click', () => {
  it('distance transform and loops of a small mask', () => {
    const W = 5
    const m = new Uint8Array(W * W)
    m[12] = 1
    const d = distanceTransform(m, W, W)
    expect(d[12]).toBe(0)
    expect(d[0]).toBe(8)
    const loops = traceLoops(m, W, W)
    expect(loops).toHaveLength(1)
    expect(polygonArea(loops[0])).toBe(1)
    expect(simplify(loops[0], 0.1)).toHaveLength(4)
  })

  it('offsets a square outwards', () => {
    const sq = [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }]
    const o = offsetRing(sq, 0.5)
    expect(polygonArea(o)).toBeCloseTo(9, 9)
  })

  it('finds the room, closes the door and keeps the column as a hole', () => {
    const r = findRoom(plan(), { x: 5, y: 5 }, { minX: -3, minY: -3, maxX: 19, maxY: 11 }, { gap: 1 })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    // the corners land on the ends of the wall lines
    for (const c of [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 8 }, { x: 0, y: 8 }]) expect(r.outline.some(p => p.x === c.x && p.y === c.y)).toBe(true)
    // the doorway is closed by a straight line between the jambs (on the line of the wall: no extra points)
    expect(r.outline).toHaveLength(4)
    expect(polygonArea(r.outline)).toBeCloseTo(80, 6)
    expect(r.holes).toHaveLength(1)
    expect(polygonArea(r.holes[0])).toBeCloseTo(0.16, 2)
  })

  it('a door wider than the gap leaves the room open; a click on a wall finds nothing', () => {
    expect(findRoom(plan(), { x: 5, y: 5 }, { minX: -3, minY: -3, maxX: 19, maxY: 11 }, { gap: 0.6 })).toEqual({ ok: false, error: 'open' })
    expect(findRoom(plan(), { x: 5, y: 0.05 }, { minX: -3, minY: -3, maxX: 19, maxY: 11 }, { gap: 1 })).toEqual({ ok: false, error: 'onWall' })
  })

  it('the next room is found by itself', () => {
    const r = findRoom(plan(), { x: 13, y: 4 }, { minX: -3, minY: -3, maxX: 19, maxY: 11 }, { gap: 1 })
    expect(r.ok).toBe(true)
    if (r.ok) expect(polygonArea(r.outline)).toBeCloseTo(5.8 * 8.4, 1)
  })
})
