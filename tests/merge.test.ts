import { describe, expect, it } from 'vitest'

import { emptyProject, ProjectStore } from '../src/core/project'
import { shapeArea, unionShapes } from '../src/core/polygons'
import type { Pt } from '../src/core/model'

/** A rectangle of drawing units (millimetres: insUnits 4). */
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 }
]
const shape = (pts: Pt[]) => [{ outer: pts, holes: [] }]

function setup() {
  const st = new ProjectStore(emptyProject('merge'))
  const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 1, insUnits: 4 })
  const g = st.addGroup('area', 'Floor')
  const sheet = { drawingId: d.id, layoutId: 'M', layoutName: 'Model' }
  const add = (pts: Pt[], extra: Record<string, unknown> = {}) =>
    st.addLine({ groupId: g.id, ...sheet, method: 'points', points: pts, rawValue: Math.abs((pts[1].x - pts[0].x) * (pts[2].y - pts[1].y)), ...extra })
  return { st, d, g, sheet, add }
}

describe('unionShapes', () => {
  it('joins shapes sharing an edge, keeps apart ones apart, counts an overlap once', () => {
    const edge = unionShapes([shape(rect(0, 0, 10, 10)), shape(rect(10, 0, 20, 10))])
    expect(edge).toHaveLength(1)
    expect(shapeArea(edge[0])).toBeCloseTo(200, 9)
    expect(unionShapes([shape(rect(0, 0, 10, 10)), shape(rect(11, 0, 20, 10))])).toHaveLength(2)
    const over = unionShapes([shape(rect(0, 0, 10, 10)), shape(rect(5, 0, 15, 10))])
    expect(over).toHaveLength(1)
    expect(shapeArea(over[0])).toBeCloseTo(150, 9)
  })

  it('a ring of shapes leaves a hole', () => {
    const ring = unionShapes([shape(rect(0, 0, 30, 10)), shape(rect(0, 20, 30, 30)), shape(rect(0, 10, 10, 20)), shape(rect(20, 10, 30, 20))])
    expect(ring).toHaveLength(1)
    expect(ring[0].holes).toHaveLength(1)
    expect(shapeArea(ring[0])).toBeCloseTo(800, 9)
  })
})

describe('merge areas', () => {
  it('two areas sharing an edge become one; the others are deleted; one undo step', () => {
    const { st, g, add } = setup()
    const a = add(rect(0, 0, 4000, 3000)) // 12 m²
    const b = add(rect(4000, 0, 6000, 3000)) // 6 m²
    expect(st.total(g.id)).toBeCloseTo(18, 9)
    const r = st.mergeAreas([b.id, a.id])
    expect(r).toEqual({ id: a.id, n: 2 })
    expect(st.linesOf(g.id)).toHaveLength(1)
    const x = st.linesOf(g.id)[0]
    expect(x.id).toBe(a.id)
    expect(x.method).toBe('points')
    expect(x.value).toBeCloseTo(18, 9)
    expect(x.cutouts).toBeUndefined()
    st.undo()
    expect(st.linesOf(g.id)).toHaveLength(2)
    expect(st.total(g.id)).toBeCloseTo(18, 9)
  })

  it('an overlap is counted once; an object outline becomes points; notes are joined', () => {
    const { st, g, add } = setup()
    const a = add(rect(0, 0, 4000, 3000), { method: 'object', objects: [{ path: ['1F'], type: 'AcDbPolyline' }], note: 'hall' })
    const b = add(rect(2000, 0, 6000, 3000), { note: 'corridor' })
    const r = st.mergeAreas([a.id, b.id])
    expect('id' in r).toBe(true)
    const x = st.linesOf(g.id)[0]
    expect(x.value).toBeCloseTo(18, 9)
    expect(x.method).toBe('points')
    expect(x.objects).toBeUndefined()
    expect(x.note).toBe('hall · corridor')
  })

  it('a hole left between them is kept as a cut-out', () => {
    const { st, g, add } = setup()
    const ids = [rect(0, 0, 3000, 1000), rect(0, 2000, 3000, 3000), rect(0, 1000, 1000, 2000), rect(2000, 1000, 3000, 2000)].map(p => add(p).id)
    const r = st.mergeAreas(ids)
    expect('id' in r).toBe(true)
    const x = st.linesOf(g.id)[0]
    expect(x.cutouts).toHaveLength(1)
    expect(x.cutArea).toBeCloseTo(1e6, 3)
    expect(x.value).toBeCloseTo(8, 9)
  })

  it('after a revision: the union keeps no earlier state, so "restore" cannot bring back the first area alone', () => {
    const { st, d, g, add } = setup()
    const a = add(rect(0, 0, 4000, 3000))
    const b = add(rect(4000, 0, 6000, 3000))
    st.addRevision(d.id, { fileId: 'f2', name: 'a.dwg', size: 1 }, { label: 'B' })
    st.acceptLines([a.id, b.id])
    expect(st.linesOf(g.id).every(l => l.origin)).toBe(true)
    expect('id' in st.mergeAreas([a.id, b.id])).toBe(true)
    const x = st.linesOf(g.id)[0]
    expect(x.origin).toBeUndefined()
    expect(st.restoreLines([x.id])).toBe(0)
    expect(st.total(g.id)).toBeCloseTo(18, 9)
    st.undo()
    expect(st.linesOf(g.id).every(l => l.origin)).toBe(true)
  })

  it('refuses and changes nothing when the areas cannot be one', () => {
    const { st, d, g, sheet, add } = setup()
    const a = add(rect(0, 0, 1000, 1000))
    const apart = add(rect(2000, 0, 3000, 1000))
    expect(st.mergeAreas([a.id])).toEqual({ refused: 'few' })
    expect(st.mergeAreas([a.id, apart.id])).toEqual({ refused: 'apart' })
    const other = st.addGroup('area', 'Wall')
    const og = st.addLine({ groupId: other.id, ...sheet, method: 'points', points: rect(1000, 0, 2000, 1000), rawValue: 1e6 })
    expect(st.mergeAreas([a.id, og.id])).toEqual({ refused: 'group' })
    const len = st.addGroup('length', 'Skirting')
    const ll = st.addLine({ groupId: len.id, ...sheet, method: 'points', points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }], rawValue: 1000 })
    expect(st.mergeAreas([a.id, ll.id])).toEqual({ refused: 'kind' })
    const elsewhere = st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'L1', layoutName: 'Sheet 1', method: 'points', points: rect(1000, 0, 2000, 1000), rawValue: 1e6 })
    expect(st.mergeAreas([a.id, elsewhere.id])).toEqual({ refused: 'sheet' })
    const twice = add(rect(1000, 0, 2000, 1000), { multiplier: 2 })
    expect(st.mergeAreas([a.id, twice.id])).toEqual({ refused: 'props' })
    expect(st.linesOf(g.id)).toHaveLength(4)
    expect(st.canUndo ? st.undoLabel : undefined).not.toMatch(/merged/i)
  })
})
