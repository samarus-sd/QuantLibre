import { describe, expect, it } from 'vitest'

import { hitTarget, objectAnchor, placeCallout, type CalloutTarget } from '../src/app/callout'

const view = { w: 800, h: 600 }
const square = (x: number, y: number, s: number) => [
  { x, y },
  { x: x + s, y },
  { x: x + s, y: y + s },
  { x, y: y + s }
]

describe('measurement under the cursor', () => {
  const floor: CalloutTarget = { id: 'floor', kind: 'area', pts: square(100, 100, 400) }
  const room: CalloutTarget = { id: 'room', kind: 'area', pts: square(200, 200, 100) }
  const wall: CalloutTarget = { id: 'wall', kind: 'length', pts: [{ x: 120, y: 450 }, { x: 480, y: 450 }] }
  const doors: CalloutTarget = { id: 'doors', kind: 'count', pts: [{ x: 150, y: 150 }, { x: 400, y: 400 }], markerR: 6 }
  const all = [floor, room, wall, doors]

  it('inside nested areas picks the smallest one, anchored at its centre', () => {
    const h = hitTarget(all, { x: 220, y: 220 }, view)
    expect(h?.id).toBe('room')
    expect(h?.anchor).toEqual({ x: 250, y: 250 })
    expect(hitTarget(all, { x: 350, y: 150 }, view)?.id).toBe('floor')
  })
  it('a line or a marker wins over the inside of an area', () => {
    expect(hitTarget(all, { x: 300, y: 453 }, view)?.id).toBe('wall')
    const d = hitTarget(all, { x: 403, y: 402 }, view)
    expect(d?.id).toBe('doors')
    expect(d?.anchor).toEqual({ x: 400, y: 400 })
  })
  it('the key stays while the cursor moves over the same part', () => {
    const a = hitTarget(all, { x: 210, y: 210 }, view)
    const b = hitTarget(all, { x: 280, y: 270 }, view)
    expect(a?.key).toBe(b?.key)
    expect(hitTarget(all, { x: 151, y: 151 }, view)?.key).not.toBe(hitTarget(all, { x: 401, y: 401 }, view)?.key)
  })
  it('nothing outside every measurement', () => {
    expect(hitTarget(all, { x: 700, y: 50 }, view)).toBeNull()
  })
  it('an area much larger than the view is labelled at a visible point', () => {
    const big: CalloutTarget = { id: 'big', kind: 'area', pts: square(-5000, -5000, 10400) }
    const h = hitTarget([big], { x: 400, y: 300 }, view)
    expect(h?.id).toBe('big')
    expect(h!.anchor.x).toBeGreaterThanOrEqual(0)
    expect(h!.anchor.x).toBeLessThanOrEqual(view.w)
    expect(h!.anchor.y).toBeGreaterThanOrEqual(0)
    expect(h!.anchor.y).toBeLessThanOrEqual(view.h)
  })
})

describe('counted objects', () => {
  // a door: leaf line and swing, counted at its insert point (bottom left)
  const door = { strokes: [[{ x: 300, y: 300 }, { x: 300, y: 200 }], [{ x: 300, y: 200 }, { x: 400, y: 300 }]], box: { minX: 300, minY: 200, maxX: 400, maxY: 300 } }
  const doors: CalloutTarget = { id: 'doors', kind: 'count', pts: [{ x: 300, y: 300 }, { x: 600, y: 300 }], markerR: 6, items: [door, undefined] }

  it('the object answers anywhere on it, anchored on its linework', () => {
    const h = hitTarget([doors], { x: 360, y: 250 }, view)
    expect(h?.id).toBe('doors')
    expect(h?.key).toBe('doors#0')
    expect(h?.anchor).toEqual(objectAnchor(door))
    expect([{ x: 300, y: 200 }, { x: 400, y: 300 }, { x: 300, y: 300 }]).toContainEqual(h?.anchor)
  })
  it('a point without its object still answers at the marker; nothing away from both', () => {
    expect(hitTarget([doors], { x: 603, y: 302 }, view)?.key).toBe('doors#1')
    expect(hitTarget([doors], { x: 500, y: 250 }, view)).toBeNull()
  })
  it('an object off the view does not answer at its point', () => {
    const off: CalloutTarget = { ...doors, items: [null, undefined] }
    expect(hitTarget([off], { x: 301, y: 299 }, view)).toBeNull()
  })
  it('inside a large counted block, a smaller area still answers; inside a door box, the door does', () => {
    const big = { strokes: [square(0, 0, 700)], box: { minX: 0, minY: 0, maxX: 700, maxY: 500 } }
    const plant: CalloutTarget = { id: 'plant', kind: 'count', pts: [{ x: 0, y: 0 }], items: [big] }
    const room: CalloutTarget = { id: 'room', kind: 'area', pts: square(200, 150, 150) }
    expect(hitTarget([plant, room], { x: 260, y: 210 }, view)?.id).toBe('room')
    const hall: CalloutTarget = { id: 'hall', kind: 'area', pts: square(250, 150, 300) }
    expect(hitTarget([hall, doors], { x: 360, y: 250 }, view)?.id).toBe('doors')
  })
  it('a line drawn over the object wins', () => {
    const wall: CalloutTarget = { id: 'wall', kind: 'length', pts: [{ x: 250, y: 252 }, { x: 450, y: 252 }] }
    expect(hitTarget([doors, wall], { x: 360, y: 250 }, view)?.id).toBe('wall')
  })
})

describe('callout box', () => {
  it('goes up and right of the anchor, flips near the edges and stays on the view', () => {
    const b = placeCallout({ x: 100, y: 100 }, 120, 40, view)
    expect(b.x).toBeGreaterThan(100)
    expect(b.y + b.h).toBeLessThan(100)
    const c = placeCallout({ x: 790, y: 10 }, 120, 40, view)
    expect(c.x + c.w).toBeLessThan(790)
    expect(c.y).toBeGreaterThan(10)
    for (const k of [b, c]) {
      expect(k.x).toBeGreaterThanOrEqual(0)
      expect(k.y).toBeGreaterThanOrEqual(0)
    }
  })
})
