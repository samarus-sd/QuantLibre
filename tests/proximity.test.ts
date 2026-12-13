import { describe, expect, it } from 'vitest'

import type { CadGeometry } from '../src/cad/engine'
import { proximity } from '../src/cad/mlightcad/proximity'
import { quantityOf, strokesOf } from '../src/app/quantity'

const rank = <T extends { tier: number; d: number; a: number }>(xs: T[]): T[] => [...xs].sort((x, y) => x.tier - y.tier || x.d - y.d || x.a - y.a)

describe('proximity: ranking objects under the cursor', () => {
  const big: CadGeometry = { kind: 'other', box: { minX: 0, minY: 0, maxX: 100, maxY: 100 } }
  const line: CadGeometry = { kind: 'curve', vertices: [{ x: 10, y: 50.5 }, { x: 90, y: 50.5 }], closed: false }
  const p = { x: 50, y: 50 }
  const tol = 1

  it('a line near the cursor beats a large ACIS body whose box holds it', () => {
    const body = { id: 'body', ...proximity(big, p, tol, true) }
    const l = { id: 'line', ...proximity(line, p, tol) }
    expect(body.tier).toBe(1)
    expect(rank([body, l])[0].id).toBe('line')
  })

  it('a body is still picked inside its box when nothing else is there, and on its edge as on a curve', () => {
    expect(proximity(big, p, tol, true)).toEqual({ tier: 1, d: 0, a: 10000 })
    expect(proximity(big, { x: 0.5, y: 50 }, tol, true).tier).toBe(0)
    expect(proximity(big, { x: 120, y: 50 }, tol, true).tier).toBe(2)
  })

  it('texts and other small objects keep counting as hit anywhere on their box', () => {
    const text: CadGeometry = { kind: 'other', box: { minX: 40, minY: 49, maxX: 60, maxY: 52 } }
    expect(proximity(text, p, tol)).toEqual({ tier: 0, d: 0, a: 60 })
  })

  it('of two bodies holding the cursor the smaller wins', () => {
    const small: CadGeometry = { kind: 'other', box: { minX: 45, minY: 45, maxX: 55, maxY: 55 } }
    const a = { id: 'big', ...proximity(big, p, tol, true) }
    const b = { id: 'small', ...proximity(small, p, tol, true) }
    expect(rank([a, b])[0].id).toBe('small')
  })
})

describe('proximity and quantity of hatches by their loops', () => {
  const L = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 4 },
    { x: 4, y: 4 },
    { x: 4, y: 10 },
    { x: 0, y: 10 }
  ]
  const hole = [
    { x: 1, y: 1 },
    { x: 3, y: 1 },
    { x: 3, y: 3 },
    { x: 1, y: 3 }
  ]
  const hatch: CadGeometry = { kind: 'region', loops: [L, hole], area: 64 - 4 }

  it('the empty corner of an L-shaped hatch and its hole are not on it', () => {
    expect(proximity(hatch, { x: 8, y: 8 }, 0.1).tier).toBe(2)
    expect(proximity(hatch, { x: 2, y: 2 }, 0.1).tier).toBe(2)
    expect(proximity(hatch, { x: 6, y: 2 }, 0.1)).toEqual({ tier: 1, d: 0, a: 60 })
  })

  it('holes of a hatch come with its outline; an island beside it does not make holes', () => {
    expect(quantityOf(hatch)).toMatchObject({ area: 60, outline: L, holes: [hole] })
    const island = hole.map(q => ({ x: q.x + 20, y: q.y }))
    expect(quantityOf({ ...hatch, loops: [L, island] }).holes).toBeUndefined()
  })

  it('highlighting draws every loop closed', () => {
    const s = strokesOf([hatch])
    expect(s).toHaveLength(2)
    expect(s[1]).toEqual([...hole, hole[0]])
  })
})
