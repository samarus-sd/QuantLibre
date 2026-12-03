import { describe, expect, it } from 'vitest'

import { quantityOf } from '../src/app/quantity'

const box = { minX: 0, minY: 0, maxX: 10, maxY: 2 }

describe('dimension as an object', () => {
  it('gives its measured value as a length and no area', () => {
    const q = quantityOf({ kind: 'dimension', value: 2400, box })
    expect(q.length).toBe(2400)
    expect(q.area).toBeUndefined()
    expect(q.outline).toHaveLength(4)
  })
  it('without a measured value it has no length (still highlightable / countable)', () => {
    const q = quantityOf({ kind: 'dimension', box })
    expect(q.length).toBeUndefined()
    expect(q.outline).toHaveLength(4)
  })
})
