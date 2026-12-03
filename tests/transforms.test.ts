import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'

import { quantityOf } from '../src/app/quantity'
import { normalizeMinusZ, normalizeModel } from '../src/cad/mlightcad/ocs'
import { arcAnglesThrough, bulgePolylineArea, circlePoints, polygonArea, similarityOf, tessellateBulgePolyline } from '../src/core/geometry'
import { emptyProject } from '../src/core/project'
import { isKnownInsUnits, metresPerUnitFromInsUnits } from '../src/core/units'
import { autosaver, type LocalStore } from '../src/storage/localStore'

const Z = { x: 0, y: 0, z: -1 }

describe('entities with the extrusion −Z become world coordinates', () => {
  it('lightweight polyline: X mirrored, arcs reversed, extrusion +Z', () => {
    const e = { type: 'LWPOLYLINE', extrusionDirection: Z, vertices: [{ x: 1, y: 2, bulge: 0.5 }, { x: 3, y: 4 }] }
    expect(normalizeMinusZ([e])).toBe(1)
    expect(e.vertices).toEqual([{ x: -1, y: 2, bulge: -0.5 }, { x: -3, y: 4 }])
    expect(e.extrusionDirection).toEqual({ x: 0, y: 0, z: 1 })
    expect(normalizeMinusZ([e])).toBe(0) // done once
  })

  it('arc: the centre was converted already, angles are mirrored (π − t) and swapped', () => {
    // OCS arc from 0 to 90°: in the world it goes from 90° to 180°
    const e = { type: 'ARC', extrusionDirection: Z, center: { x: 5, y: 1, z: 0 }, startAngle: 0, endAngle: Math.PI / 2 }
    normalizeMinusZ([e])
    expect(e.center.x).toBe(-5)
    expect(e.startAngle).toBeCloseTo(Math.PI / 2, 12)
    expect(e.endAngle).toBeCloseTo(Math.PI, 12)
  })

  it('other normals and other entities are left as they are; the whole parse result is walked', () => {
    const tilted = { type: 'LWPOLYLINE', extrusionDirection: { x: 0.5, y: 0, z: -0.8 }, vertices: [{ x: 1, y: 1 }] }
    const text = { type: 'TEXT', extrusionDirection: Z }
    const model = { tables: { BLOCK_RECORD: { entries: [{ entities: [tilted, text] }, { entities: [{ type: 'CIRCLE', extrusionDirection: Z, center: { x: 2, y: 0 } }] }] } } }
    expect(normalizeModel(model)).toBe(1)
    expect(tilted.vertices[0].x).toBe(1)
  })
})

describe('arcs and circles under block transforms', () => {
  const scale = (sx: number, sy: number) => (p: { x: number; y: number }) => ({ x: p.x * sx, y: p.y * sy })

  it('a similarity keeps circles exact; a mirror reverses arc angles', () => {
    const rotMirror = (p: { x: number; y: number }) => ({ x: -2 * p.x, y: 2 * p.y }) // mirror in X, scale 2
    const s = similarityOf(rotMirror)!
    expect(s.scale).toBeCloseTo(2, 12)
    expect(s.mirror).toBe(true)
    const a = arcAnglesThrough(0, Math.PI / 2, s)
    expect([a.start, a.end].map(x => +x.toFixed(9))).toEqual([+(Math.PI / 2).toFixed(9), +Math.PI.toFixed(9)])
  })

  it('a non-uniform scale is not a similarity: the tessellated ellipse has the ellipse area', () => {
    expect(similarityOf(scale(2, 1))).toBeNull()
    const ellipse = circlePoints({ x: 0, y: 0 }, 1, 256).map(scale(2, 1))
    expect(Math.abs(polygonArea(ellipse) / (2 * Math.PI) - 1)).toBeLessThan(2e-4) // π·a·b, 256 segments: 0.01 %
    // a bulge polyline circle (two half arcs) scaled 2 × 1, tessellated finely
    const ring = tessellateBulgePolyline([{ x: -1, y: 0, bulge: 1 }, { x: 1, y: 0, bulge: 1 }], true, Math.PI / 128).map(scale(2, 1))
    expect(Math.abs(polygonArea(ring) / (2 * Math.PI) - 1)).toBeLessThan(2e-4)
  })

  it('a closed polyline of two vertices with arcs (a round column) has an area', () => {
    const q = quantityOf({ kind: 'curve', vertices: [{ x: -1, y: 0, bulge: 1 }, { x: 1, y: 0, bulge: 1 }], closed: true })
    expect(q.area).toBeCloseTo(Math.PI, 9)
    expect(bulgePolylineArea([{ x: -1, y: 0, bulge: 1 }, { x: 1, y: 0, bulge: 1 }])).toBeCloseTo(Math.PI, 9)
  })
})

describe('drawing units', () => {
  it('every INSUNITS code of the specification; unknown codes are reported', () => {
    expect(metresPerUnitFromInsUnits(21)).toBeCloseTo(0.3048006096, 9) // US survey foot
    expect(metresPerUnitFromInsUnits(15)).toBe(10)
    for (let c = 0; c <= 24; c++) expect(isKnownInsUnits(c)).toBe(true)
    expect(isKnownInsUnits(99)).toBe(false)
    expect(metresPerUnitFromInsUnits(99)).toBe(0.001)
  })
})

describe('autosave', () => {
  it('an error is reported once, the state is saved again with the next flush, recovery is reported', async () => {
    let fail = true
    const saved: string[] = []
    const store = { saveProject: async (p: { name: string }) => (fail ? Promise.reject(new Error('quota')) : void saved.push(p.name)) } as unknown as LocalStore
    const events: string[] = []
    const s = autosaver(store, () => undefined, 10_000, { onError: e => events.push(`error ${e.message}`), onRecovered: () => events.push('ok') })
    s.schedule({ ...emptyProject('a') })
    await s.flush()
    await s.flush() // still failing: not reported twice
    fail = false
    await s.flush()
    expect(events).toEqual(['error quota', 'ok'])
    expect(saved).toEqual(['a'])
  })
})
