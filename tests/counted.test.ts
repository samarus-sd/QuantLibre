import { describe, expect, it } from 'vitest'

import { matchInserts, matchInstances, matchObject } from '../src/app/counted'
import type { ObjectGeometry } from '../src/cad/engine'

// a door block inserted at (1000, 0): leaf and swing
const door = (x: number): ObjectGeometry => ({
  parts: [
    { kind: 'curve', vertices: [{ x, y: 0 }, { x, y: 900 }], closed: false },
    { kind: 'arc', center: { x, y: 0 }, radius: 900, start: 0, end: Math.PI / 2 }
  ],
  insert: { x, y: 0 }
})

describe('count by one object', () => {
  it('a block is kept while the point is at its insertion point', () => {
    const it = matchObject({ x: 1000, y: 0 }, door(1000), 300)
    expect(it?.box).toMatchObject({ minX: 1000, maxX: 1900, minY: 0, maxY: 900 })
    expect(it?.strokes.length).toBe(2)
  })
  it('a point dragged off the insertion point, or a missing object, keeps its marker', () => {
    expect(matchObject({ x: 1200, y: 100 }, door(1000), 300)).toBeUndefined()
    expect(matchObject({ x: 1000, y: 0 }, null, 300)).toBeUndefined()
  })
  it('a plain object is kept while the click point is near it', () => {
    const circle: ObjectGeometry = { parts: [{ kind: 'circle', center: { x: 0, y: 0 }, radius: 50 }] }
    expect(matchObject({ x: 120, y: 0 }, circle, 300)).toBeDefined()
    expect(matchObject({ x: 2000, y: 0 }, circle, 300)).toBeUndefined()
  })
})

describe('all such blocks', () => {
  it('points find their instances by place, whatever the order', () => {
    expect(matchInserts([{ x: 0, y: 0 }, { x: 5000, y: 0 }], [{ x: 5000, y: 0 }, { x: 0, y: 0 }])).toEqual([1, 0])
  })
  it('a block replaced by another one elsewhere (same count) is not taken for it', () => {
    // revision: the block at 5000 was deleted, one at 9000 added
    expect(matchInserts([{ x: 0, y: 0 }, { x: 5000, y: 0 }], [{ x: 0, y: 0 }, { x: 9000, y: 0 }])).toEqual([0, undefined])
  })
  it('two points on one place take two instances there, each once', () => {
    expect(matchInserts([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }], [{ x: 0, y: 0 }, { x: 0, y: 0 }])).toEqual([0, 1, undefined])
  })
  it('only the matched instances are looked up', () => {
    const asked: number[] = []
    const items = matchInstances([{ x: 1000, y: 0 }, { x: 7000, y: 0 }], [{ x: 3000, y: 0 }, { x: 1000, y: 0 }], i => {
      asked.push(i)
      return door(i === 1 ? 1000 : 3000)
    })
    expect(asked).toEqual([1])
    expect(items[0]?.box.minX).toBe(1000)
    expect(items[1]).toBeUndefined()
  })
})
