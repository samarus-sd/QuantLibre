import { describe, expect, it } from 'vitest'

import { bulgeArc, snapPointsFrom } from '../src/core/snap'
import { constrainDirection } from '../src/app/tools'

const modes = new Set(['perpendicular', 'tangent'] as const)

describe('perpendicular and tangent from the last point', () => {
  it('the foot of the perpendicular on a segment, only within it', () => {
    const pts = snapPointsFrom({ kind: 'curve', vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }], closed: false }, { x: 3, y: 5 }, modes)
    expect(pts).toEqual([{ kind: 'perpendicular', p: { x: 3, y: 0 } }])
    expect(snapPointsFrom({ kind: 'curve', vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }], closed: false }, { x: 30, y: 5 }, modes)).toEqual([])
  })

  it('tangent points of a circle from outside, perpendicular points on it', () => {
    const pts = snapPointsFrom({ kind: 'circle', center: { x: 0, y: 0 }, radius: 1 }, { x: 2, y: 0 }, modes)
    const tan = pts.filter(p => p.kind === 'tangent')
    expect(tan).toHaveLength(2)
    for (const p of tan) {
      // the radius to a tangent point is square to the line from the base point
      expect(p.p.x * (p.p.x - 2) + p.p.y * p.p.y).toBeCloseTo(0, 9)
    }
    expect(pts.filter(p => p.kind === 'perpendicular').map(p => Math.round(p.p.x))).toEqual([1, -1])
    // from inside: no tangent
    expect(snapPointsFrom({ kind: 'circle', center: { x: 0, y: 0 }, radius: 1 }, { x: 0.5, y: 0 }, modes).some(p => p.kind === 'tangent')).toBe(false)
  })

  it('a bulged segment is an arc: points only on it', () => {
    // a half circle from (−1,0) to (1,0) through (0,−1) (bulge 1: counter-clockwise)
    const arc = bulgeArc({ x: -1, y: 0 }, { x: 1, y: 0 }, 1)!
    expect(arc.radius).toBeCloseTo(1, 9)
    expect(arc.center.x).toBeCloseTo(0, 9)
    expect(arc.center.y).toBeCloseTo(0, 9)
    const pts = snapPointsFrom({ kind: 'curve', vertices: [{ x: -1, y: 0, bulge: 1 }, { x: 1, y: 0 }], closed: false }, { x: 0, y: -3 }, modes)
    const perp = pts.filter(p => p.kind === 'perpendicular')
    expect(perp).toHaveLength(1)
    expect(perp[0].p.y).toBeCloseTo(-1, 9)
  })
})

describe('ortho and polar', () => {
  it('ortho takes the nearer axis', () => {
    expect(constrainDirection({ x: 0, y: 0 }, { x: 10, y: 2 }, { ortho: true })).toEqual({ x: 10, y: 0 })
    expect(constrainDirection({ x: 0, y: 0 }, { x: 1, y: -7 }, { ortho: true })).toEqual({ x: 0, y: -7 })
  })
  it('polar projects onto the nearest ray of the step', () => {
    const p = constrainDirection({ x: 0, y: 0 }, { x: 10, y: 9 }, { polar: true, polarStep: 45 })
    expect(p.x).toBeCloseTo(9.5, 9)
    expect(p.y).toBeCloseTo(9.5, 9)
    expect(constrainDirection({ x: 1, y: 1 }, { x: 5, y: 5 }, {})).toEqual({ x: 5, y: 5 })
  })
})
