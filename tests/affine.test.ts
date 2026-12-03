import { describe, expect, it } from 'vitest'

import { apply, compose, determinant, fromMatrix4, IDENTITY } from '../src/core/affine'

// column-major 4x4 for: rotate 90°, scale 2, translate (10, 20)
const m4 = [0, 2, 0, 0, -2, 0, 0, 0, 0, 0, 1, 0, 10, 20, 0, 1]

describe('affine (nested block transforms)', () => {
  it('reads a column-major 4x4 matrix', () => {
    const m = fromMatrix4(m4)
    expect(apply(m, { x: 1, y: 0 })).toEqual({ x: 10, y: 22 })
    expect(apply(m, { x: 0, y: 1 })).toEqual({ x: 8, y: 20 })
  })

  it('composes outer ∘ inner', () => {
    const inner = fromMatrix4(m4)
    const outer: [number, number, number, number, number, number] = [1, 0, 0, 1, 100, 0] // translate x+100
    const c = compose(outer, inner)
    expect(apply(c, { x: 1, y: 0 })).toEqual({ x: 110, y: 22 })
    expect(compose(IDENTITY, inner)).toEqual(inner)
  })

  it('mirror has negative determinant', () => {
    expect(determinant([-1, 0, 0, 1, 0, 0])).toBe(-1)
    expect(determinant(fromMatrix4(m4))).toBe(4)
  })
})
