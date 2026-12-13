import { describe, expect, it } from 'vitest'

import type { CadGeometry } from '../src/cad/engine'
import { quantityOf } from '../src/app/quantity'
import { clipGeometry, pickedPart, regionPartAt } from '../src/cad/mlightcad/clipGeometry'
import { polygonArea, regionParts, ringInside, sameOutline, sameRing, uniqueRings } from '../src/core/geometry'
import { anyShown, clipPolyline, mapRegion, visibleIn, type ClipRegion } from '../src/core/clip'

const square = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 }
]
const clip: ClipRegion = { polygon: square(0, 0, 10, 10), inverted: false }
const inv: ClipRegion = { ...clip, inverted: true }

describe('clipped block references (XCLIP)', () => {
  it('a point is shown inside the boundary, or outside an inverted one', () => {
    expect(visibleIn({ x: 5, y: 5 }, [clip])).toBe(true)
    expect(visibleIn({ x: 15, y: 5 }, [clip])).toBe(false)
    expect(visibleIn({ x: 15, y: 5 }, [inv])).toBe(true)
    expect(visibleIn({ x: 15, y: 5 }, [])).toBe(true)
    // nested clips: shown only where every one shows it
    expect(visibleIn({ x: 5, y: 5 }, [clip, { polygon: square(6, 6, 20, 20), inverted: false }])).toBe(false)
  })

  it('a line crossing the boundary keeps the part inside', () => {
    expect(clipPolyline([{ x: -5, y: 5 }, { x: 15, y: 5 }], false, [clip])).toEqual([[{ x: 0, y: 5 }, { x: 10, y: 5 }]])
    expect(clipPolyline([{ x: -5, y: 5 }, { x: 15, y: 5 }], false, [inv])).toEqual([
      [{ x: -5, y: 5 }, { x: 0, y: 5 }],
      [{ x: 10, y: 5 }, { x: 15, y: 5 }]
    ])
    expect(clipPolyline([{ x: 20, y: 5 }, { x: 30, y: 5 }], false, [clip])).toEqual([])
    expect(clipPolyline([{ x: 2, y: 2 }, { x: 8, y: 2 }, { x: 8, y: 8 }], false, [clip])).toEqual([[{ x: 2, y: 2 }, { x: 8, y: 2 }, { x: 8, y: 8 }]])
  })

  it('a closed outline shown across its start comes back as one piece', () => {
    // a box from (5,2) to (15,8) starting inside: its left half is shown, through its first point
    const pieces = clipPolyline(square(5, 2, 15, 8), true, [clip])
    expect(pieces).toEqual([[{ x: 10, y: 8 }, { x: 5, y: 8 }, { x: 5, y: 2 }, { x: 10, y: 2 }]])
  })

  it('an outline is hidden only when none of it shows', () => {
    expect(anyShown(square(20, 20, 30, 30), [clip])).toBe(false)
    expect(anyShown(square(5, 5, 30, 30), [clip])).toBe(true)
    // a hatch around the whole boundary: its edge is hidden, its inside is shown
    expect(anyShown(square(-10, -10, 30, 30), [clip])).toBe(true)
    expect(anyShown(square(2, 2, 8, 8), [inv])).toBe(false)
  })

  it('a boundary goes along with a transform', () => {
    const moved = mapRegion(clip, p => ({ x: p.x + 100, y: p.y }))
    expect(visibleIn({ x: 105, y: 5 }, [moved])).toBe(true)
    expect(moved.inverted).toBe(false)
  })
})

describe('geometry of objects inside a clipped block reference', () => {
  const line: CadGeometry = { kind: 'curve', vertices: [{ x: -5, y: 5 }, { x: 15, y: 5 }], closed: false }

  it('a line crossing the boundary becomes its shown piece; one wholly shown stays as it is', () => {
    expect(clipGeometry(line, [clip])).toEqual([{ kind: 'curve', vertices: [{ x: 0, y: 5, bulge: 0 }, { x: 10, y: 5, bulge: 0 }], closed: false }])
    const inside: CadGeometry = { kind: 'curve', vertices: [{ x: 1, y: 1, bulge: 0.5 }, { x: 4, y: 1 }], closed: false }
    expect(clipGeometry(inside, [clip])[0]).toBe(inside)
    expect(clipGeometry(line, [])[0]).toBe(line)
  })

  it('a circle across the boundary is cut, one outside is gone', () => {
    const across = clipGeometry({ kind: 'circle', center: { x: 10, y: 5 }, radius: 2 }, [clip])
    expect(across).toHaveLength(1)
    expect(across[0].kind).toBe('curve')
    expect(clipGeometry({ kind: 'circle', center: { x: 30, y: 5 }, radius: 2 }, [clip])).toEqual([])
  })

  it('a hatch or a box is kept whole while any of it shows', () => {
    const hatch: CadGeometry = { kind: 'region', loops: [square(8, 8, 20, 20)], area: 144 }
    expect(clipGeometry(hatch, [clip])).toEqual([hatch])
    expect(clipGeometry({ kind: 'other', box: { minX: 20, minY: 20, maxX: 30, maxY: 30 } }, [clip])).toEqual([])
  })
})

describe('review fixes: parts of hatches, nested clips, the picked piece', () => {
  it('a hole touching the outline, or with all its corners on it, is still inside', () => {
    const outer = square(0, 0, 10, 10)
    expect(ringInside([{ x: 0, y: 5 }, { x: 3, y: 4 }, { x: 3, y: 6 }], outer)).toBe(true)
    expect(ringInside([{ x: 5, y: 0 }, { x: 10, y: 5 }, { x: 5, y: 10 }, { x: 0, y: 5 }], outer)).toBe(true)
    expect(ringInside(square(20, 0, 30, 10), outer)).toBe(false)
    expect(ringInside(outer, outer)).toBe(false)
  })

  it('rings sort into parts: holes go to the ring around them, an island in a hole is a part', () => {
    const rings = [square(0, 0, 10, 10), square(1, 1, 9, 9), square(3, 3, 5, 5), square(20, 0, 22, 2)]
    expect(regionParts(rings)).toEqual([
      { outer: 0, holes: [1] },
      { outer: 2, holes: [] },
      { outer: 3, holes: [] }
    ])
  })

  it('a hole whose first corner lies on the outline is a cut-out of the measurement', () => {
    const hole = [{ x: 0, y: 5 }, { x: 3, y: 4 }, { x: 3, y: 6 }]
    const q = quantityOf({ kind: 'region', loops: [square(0, 0, 10, 10), hole], area: 97 })
    expect(q.holes).toEqual([hole])
  })

  it('a hatch of two parts gives the part under the cursor with its own area', () => {
    const g = { kind: 'region' as const, loops: [square(0, 0, 10, 10), square(20, 0, 24, 4), square(2, 2, 4, 4)], area: 112 }
    const right = regionPartAt(g, { x: 21, y: 1 })
    expect(right).toMatchObject({ kind: 'region', loops: [square(20, 0, 24, 4)], area: 16 })
    const left = regionPartAt(g, { x: 6, y: 6 })
    expect(left).toMatchObject({ loops: [square(0, 0, 10, 10), square(2, 2, 4, 4)], area: 96 })
    // the model's rule: the value plus what the cut-outs take is the outline's area
    const q = quantityOf(left)
    expect(q.area! + q.holes!.reduce((s, h) => s + polygonArea(h), 0)).toBe(polygonArea(q.outline))
  })

  it('nested clips: what neither shows is hidden, even inside a large outline', () => {
    const a: ClipRegion = { polygon: square(0, 0, 10, 10), inverted: false }
    const b: ClipRegion = { polygon: square(20, 0, 30, 10), inverted: false }
    expect(anyShown(square(-10, -10, 40, 40), [a, b])).toBe(false)
    expect(anyShown(square(-10, -10, 40, 40), [a, { polygon: square(5, 5, 30, 30), inverted: false }])).toBe(true)
  })

  it('a click takes the shown piece of a clipped line nearest the cursor', () => {
    const line: CadGeometry = { kind: 'curve', vertices: [{ x: -5, y: 5 }, { x: 25, y: 5 }], closed: false }
    const both: ClipRegion[] = [{ polygon: square(8, 0, 12, 10), inverted: true }]
    const g = pickedPart(line, both, { x: 15, y: 5 }, 0.5)
    expect(g).toEqual({ kind: 'curve', vertices: [{ x: 12, y: 5, bulge: 0 }, { x: 25, y: 5, bulge: 0 }], closed: false })
    expect(pickedPart(line, [{ polygon: square(30, 0, 40, 10), inverted: false }], { x: 0, y: 5 }, 0.5)).toBeNull()
  })
})

describe('sameOutline', () => {
  it('same points in the same order, to a millionth of the size', () => {
    const a = square(0, 0, 10, 10)
    expect(sameOutline(a, a.map(p => ({ x: p.x + 1e-7, y: p.y })))).toBe(true)
    expect(sameOutline(a, a.map(p => ({ x: p.x + 0.1, y: p.y })))).toBe(false)
    expect(sameOutline(a, a.slice(1))).toBe(false)
  })
})

describe('repeated hatch rings', () => {
  it('a ring written twice, from another vertex or the other way round, is the same ring', () => {
    const a = square(0, 0, 10, 10)
    expect(sameRing(a, [a[2], a[3], a[0], a[1]])).toBe(true)
    expect(sameRing(a, [...a].reverse())).toBe(true)
    expect(sameRing(a, square(0, 0, 10, 11))).toBe(false)
  })

  it('repeats are dropped, a hole of the same size elsewhere is kept', () => {
    const outer = square(0, 0, 10, 10)
    const rings = uniqueRings([outer, [...outer].reverse(), square(1, 1, 3, 3), square(5, 5, 7, 7)])
    expect(rings).toEqual([outer, square(1, 1, 3, 3), square(5, 5, 7, 7)])
    expect(regionParts(rings)).toEqual([{ outer: 0, holes: [1, 2] }])
  })
})
