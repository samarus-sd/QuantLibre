import { describe, expect, it } from 'vitest'

import { projectFromJson, projectToJson } from '../src/core/exchange'
import { derivedOf, derivedTotals, linePerimeterRaw, netAreaRaw } from '../src/core/derived'
import { emptyProject, ProjectStore } from '../src/core/project'
import { cutShape, shapeArea } from '../src/core/polygons'
import type { Pt } from '../src/core/model'

/** A rectangle of drawing units (millimetres: insUnits 4). */
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 }
]

function setup(kind: 'area' | 'volume' = 'area') {
  const st = new ProjectStore(emptyProject('cut'))
  const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 1, insUnits: 4 })
  const g = st.addGroup(kind, 'Floor', undefined, kind === 'volume' ? { height: 0.2 } : {})
  const sheet = { drawingId: d.id, layoutId: 'M', layoutName: 'Model' }
  // 10 m × 10 m
  const l = st.addLine({ groupId: g.id, ...sheet, method: 'points', points: rect(0, 0, 10000, 10000), rawValue: 1e8 })
  return { st, d, g, l, sheet }
}

const line = (st: ProjectStore, id: string) => st.project.lines.find(x => x.id === id)!

describe('polygons', () => {
  it('cuts a hole and a notch', () => {
    const hole = cutShape(rect(0, 0, 10, 10), [rect(2, 2, 4, 4)])
    expect(hole).toHaveLength(1)
    expect(hole[0].holes).toHaveLength(1)
    expect(shapeArea(hole[0])).toBeCloseTo(96, 9)
    const notch = cutShape(rect(0, 0, 10, 10), [rect(8, -5, 20, 20)])
    expect(notch).toHaveLength(1)
    expect(shapeArea(notch[0])).toBeCloseTo(80, 9)
    const split = cutShape(rect(0, 0, 10, 10), [rect(4, -1, 6, 11)])
    expect(split).toHaveLength(2)
    expect(cutShape(rect(0, 0, 10, 10), [rect(-1, -1, 11, 11)])).toHaveLength(0)
  })
})

describe('cut-outs', () => {
  it('a hole inside an area: the value is less by its area, the perimeter has its edges', () => {
    const { st, g, l } = setup()
    const r = st.cutAreas([l.id], rect(2000, 2000, 4000, 5000)) // 2 × 3 m
    expect(r).toMatchObject({ changed: 1, split: 0, removed: 0 })
    const x = line(st, l.id)
    expect(x.value).toBeCloseTo(94, 9)
    expect(x.cutouts).toHaveLength(1)
    expect(x.cutArea).toBeCloseTo(6e6, 3)
    expect(st.total(g.id)).toBeCloseTo(94, 9)
    expect(linePerimeterRaw(x)).toBeCloseTo(40000 + 10000, 6)
    expect(derivedOf(st.project, x, g).perimeter).toBeCloseTo(50, 9)
    // undo brings the whole area back
    st.undo()
    expect(line(st, l.id).value).toBeCloseTo(100, 9)
    expect(line(st, l.id).cutouts).toBeUndefined()
  })

  it('a cut over the edge is a notch; one inside an earlier cut-out takes nothing', () => {
    const { st, l } = setup()
    st.cutAreas([l.id], rect(8000, -1000, 12000, 11000))
    expect(line(st, l.id).value).toBeCloseTo(80, 9)
    const steps = st.undoLabels().length
    expect(st.cutAreas([l.id], rect(9000, 1000, 9500, 2000)).changed).toBe(0)
    expect(st.undoLabels().length).toBe(steps)
    // a cut that does not touch the area changes nothing
    expect(st.cutAreas([l.id], rect(20000, 0, 30000, 10000)).changed).toBe(0)
  })

  it('an area cut in two becomes two measurements with the same group, zones and note', () => {
    const { st, g, l } = setup()
    st.setLineNote(l.id, 'slab')
    const r = st.cutAreas([l.id], rect(3000, -1000, 4000, 11000))
    expect(r).toMatchObject({ changed: 1, split: 1 })
    const lines = st.linesOf(g.id)
    expect(lines).toHaveLength(2)
    const vals = lines.map(x => x.value).sort((a, b) => a - b)
    expect(vals[0]).toBeCloseTo(30, 9)
    expect(vals[1]).toBeCloseTo(60, 9)
    expect(lines.every(x => x.note === 'slab' && x.method === 'points' && !x.cutouts)).toBe(true)
    // the original measurement is the larger piece
    expect(line(st, l.id).value).toBeCloseTo(60, 9)
    expect(st.total(g.id)).toBeCloseTo(90, 9)
    // one undo step brings back one measurement
    st.undo()
    expect(st.linesOf(g.id)).toHaveLength(1)
  })

  it('an area cut away entirely is deleted', () => {
    const { st, g, l } = setup()
    expect(st.cutAreas([l.id], rect(-1, -1, 10001, 10001)).removed).toBe(1)
    expect(st.linesOf(g.id)).toHaveLength(0)
  })

  it('an object area keeps its exact outline area: rawValue + cutArea', () => {
    const { st, g, sheet } = setup()
    // an object whose exact area is a little more than its polyline (arcs)
    const o = st.addLine({ groupId: g.id, ...sheet, method: 'object', points: rect(20000, 0, 30000, 10000), rawValue: 1.01e8, objects: [{ path: ['1A'], type: 'Polyline' }] })
    st.cutAreas([o.id], rect(22000, 2000, 23000, 3000))
    const x = line(st, o.id)
    expect(x.method).toBe('object')
    expect(x.rawValue + x.cutArea!).toBeCloseTo(1.01e8, 3)
    expect(x.value).toBeCloseTo(100, 9)
    // taking the cut-outs back gives the exact area again
    st.removeCutouts([o.id])
    expect(line(st, o.id).rawValue).toBeCloseTo(1.01e8, 3)
    expect(line(st, o.id).cutouts).toBeUndefined()
  })

  it('dragging the outline keeps the cut-outs', () => {
    const { st, l } = setup()
    st.cutAreas([l.id], rect(2000, 2000, 4000, 4000))
    st.editLinePoints(l.id, rect(0, 0, 20000, 10000))
    const x = line(st, l.id)
    expect(x.value).toBeCloseTo(196, 9)
    expect(netAreaRaw(x)).toBeCloseTo(196e6, 1)
  })

  it('cut-outs are saved and validated', () => {
    const { st, l } = setup()
    st.cutAreas([l.id], rect(2000, 2000, 4000, 4000))
    const back = projectFromJson(projectToJson(st.project as never))
    const x = back.lines.find(y => y.id === l.id)!
    expect(x.cutouts).toHaveLength(1)
    expect(x.cutArea).toBeCloseTo(4e6, 3)
    const bad = JSON.parse(projectToJson(st.project as never))
    bad.lines[0].cutouts = [[{ x: 0, y: 0 }]]
    expect(() => projectFromJson(JSON.stringify(bad))).toThrow()
  })

  it('a revision keeps the cut-outs to restore them', () => {
    const { st, d, l } = setup()
    st.cutAreas([l.id], rect(2000, 2000, 4000, 4000))
    st.addRevision(d.id, { fileId: 'f2', name: 'a.dwg', size: 2 }, { label: 'B' })
    st.removeCutouts([l.id])
    expect(line(st, l.id).value).toBeCloseTo(100, 9)
    st.restoreLines([l.id])
    expect(line(st, l.id).value).toBeCloseTo(96, 9)
    expect(line(st, l.id).cutouts).toHaveLength(1)
  })
})

describe('heights, widths and volumes', () => {
  it('a volume is the area times the group height; a measurement may have its own', () => {
    const { st, g, l } = setup('volume')
    expect(line(st, l.id).value).toBeCloseTo(20, 9) // 100 m² × 0.2 m
    expect(derivedOf(st.project, line(st, l.id), st.group(g.id)).baseArea).toBeCloseTo(100, 9)
    st.updateGroup(g.id, { height: 0.3 })
    expect(line(st, l.id).value).toBeCloseTo(30, 9)
    st.setLineDims([l.id], { height: 0.5 })
    expect(line(st, l.id).value).toBeCloseTo(50, 9)
    st.setLineDims([l.id], { height: null })
    expect(line(st, l.id).value).toBeCloseTo(30, 9)
    expect(() => st.updateGroup(g.id, { height: null })).toThrow()
    // cut-outs of a volume
    st.cutAreas([l.id], rect(0, 0, 5000, 10000))
    expect(line(st, l.id).value).toBeCloseTo(15, 9)
  })

  it('a volume group without a height counts 1 m', () => {
    const st = new ProjectStore(emptyProject())
    expect(st.addGroup('volume', 'V').height).toBe(1)
  })

  it('derived quantities of lengths, areas and counts', () => {
    const st = new ProjectStore(emptyProject())
    const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 1, insUnits: 6 })
    const sheet = { drawingId: d.id, layoutId: 'M', layoutName: 'Model' }
    const walls = st.addGroup('length', 'Walls', undefined, { height: 3 })
    const footing = st.addGroup('length', 'Footing', undefined, { height: 0.5, width: 0.6 })
    const floors = st.addGroup('area', 'Floors', undefined, { height: 0.1 })
    const cols = st.addGroup('count', 'Columns', undefined, { height: 3.2 })
    const w = st.addLine({ groupId: walls.id, ...sheet, method: 'points', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], rawValue: 10 })
    const f = st.addLine({ groupId: footing.id, ...sheet, method: 'points', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], rawValue: 10 })
    st.addLine({ groupId: floors.id, ...sheet, method: 'points', points: rect(0, 0, 4, 5), rawValue: 20 })
    st.addLine({ groupId: cols.id, ...sheet, method: 'count', points: [{ x: 0, y: 0 }], rawValue: 1 })
    st.addLine({ groupId: cols.id, ...sheet, method: 'count', points: [{ x: 1, y: 0 }], rawValue: 1 })
    const p = st.project
    expect(derivedOf(p, line(st, w.id), walls).wallArea).toBeCloseTo(30, 9)
    expect(derivedOf(p, line(st, f.id), footing)).toMatchObject({ wallArea: 5, planArea: 6 })
    expect(derivedOf(p, line(st, f.id), footing).volume).toBeCloseTo(3, 9)
    expect(derivedTotals(p, [floors.id])).toMatchObject({ perimeter: 18, volume: 2 })
    expect(derivedTotals(p, [cols.id]).heightLength).toBeCloseTo(6.4, 9)
    // own height over the group's; multipliers apply to derived quantities too
    st.setLineDims([w.id], { height: 2.5 })
    st.setLineMultiplier([w.id], 2)
    expect(derivedTotals(st.project, [walls.id]).wallArea).toBeCloseTo(50, 9)
    // a width only belongs to lengths
    expect(st.addGroup('area', 'X', undefined, { width: 2 }).width).toBeUndefined()
    expect(() => st.setLineDims([w.id], { height: -1 })).toThrow()
  })

  it('heights and widths are saved and validated', () => {
    const st = new ProjectStore(emptyProject())
    const g = st.addGroup('length', 'Walls', undefined, { height: 3, width: 0.2 })
    const json = JSON.parse(projectToJson(st.project as never))
    expect(projectFromJson(JSON.stringify(json)).groups[0]).toMatchObject({ height: 3, width: 0.2 })
    json.groups[0].height = 0
    expect(() => projectFromJson(JSON.stringify(json))).toThrow()
    expect(g.id).toBeTruthy()
  })
})
