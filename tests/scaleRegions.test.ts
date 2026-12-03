import { describe, expect, it } from 'vitest'

import { projectFromJson, projectToJson, repairProject } from '../src/core/exchange'
import type { Pt } from '../src/core/model'
import { emptyProject, ProjectStore } from '../src/core/project'
import { inRegion, regionFor, scaleRatio } from '../src/core/scaleRegions'

const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 }
]

/** A millimetre drawing: sheet scale 0.001 m per unit. */
function setup() {
  const st = new ProjectStore(emptyProject('t'))
  const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 10, insUnits: 4 })
  const area = st.addGroup('area')
  const length = st.addGroup('length')
  const count = st.addGroup('count')
  const on = { drawingId: d.id, layoutId: 'M', layoutName: 'Model' }
  return { st, d, area, length, count, on }
}

describe('scale regions: choosing the region', () => {
  const big = { id: 'big', polygon: rect(0, 0, 1000, 1000) }
  const small = { id: 'small', polygon: rect(100, 100, 200, 200) }
  const regions = [big, small].map(r => ({ ...r, drawingId: 'd', layoutId: 'M', n: 1, source: 'manual' as const, metresPerUnit: 1, createdAt: '' }))

  it('takes the smallest region holding all points', () => {
    const c = regionFor(regions, rect(120, 120, 180, 180))
    expect(c.region?.id).toBe('small')
    expect(c.crossing).toBe(false)
  })

  it('a point on the frame counts as inside', () => {
    expect(inRegion({ x: 100, y: 150 }, small)).toBe(true)
    expect(inRegion({ x: 99.9, y: 150 }, small)).toBe(false)
  })

  it('most points decide; the others make it crossing', () => {
    const pts = [{ x: 150, y: 150 }, { x: 160, y: 150 }, { x: 500, y: 500 }]
    const c = regionFor(regions, pts)
    expect(c.region?.id).toBe('big') // all three are in the big one
    const out = regionFor([regions[1]], pts)
    expect(out.region?.id).toBe('small')
    expect(out.crossing).toBe(true)
  })

  it('less than half inside: the sheet scale, crossing', () => {
    const c = regionFor([regions[1]], [{ x: 150, y: 150 }, { x: 500, y: 500 }, { x: 600, y: 600 }])
    expect(c.region).toBeUndefined()
    expect(c.crossing).toBe(true)
  })

  it('a viewport id picks the region of that viewport', () => {
    const vp = { ...regions[1], id: 'vp', viewportId: 'H1' }
    expect(regionFor([regions[0], vp], [{ x: 5000, y: 5000 }], 'H1').region?.id).toBe('vp')
  })

  it('reads the scale as a ratio against the drawing units', () => {
    expect(scaleRatio(0.02, 4)).toEqual({ a: 1, b: 20 }) // mm drawing, 1:20
    expect(scaleRatio(0.0005, 4)).toEqual({ a: 2, b: 1 })
    expect(scaleRatio(0.1, 4)).toEqual({ a: 1, b: 100 })
  })
})

describe('scale regions in the project', () => {
  it('a measurement in a region uses its scale; outside — the sheet scale', () => {
    const { st, d, area, on } = setup()
    st.addScaleRegion(d.id, 'M', rect(0, 0, 100, 100), { metresPerUnit: 0.02, source: 'manual' }) // 1:20 detail
    const inside = st.addLine({ groupId: area.id, ...on, method: 'points', points: rect(10, 10, 20, 20), rawValue: 100 })
    const outside = st.addLine({ groupId: area.id, ...on, method: 'points', points: rect(500, 500, 510, 510), rawValue: 100 })
    expect(inside.value).toBeCloseTo(100 * 0.02 ** 2, 12)
    expect(inside.scaleRegionId).toBeDefined()
    expect(outside.value).toBeCloseTo(100 * 0.001 ** 2, 12)
    expect(outside.scaleRegionId).toBeUndefined()
  })

  it('a new region recomputes the measurements already in it, as one undo step', () => {
    const { st, d, length, on } = setup()
    const l = st.addLine({ groupId: length.id, ...on, method: 'points', points: [{ x: 10, y: 10 }, { x: 60, y: 10 }], rawValue: 50 })
    expect(l.value).toBeCloseTo(0.05, 12)
    const { region, changed } = st.addScaleRegion(d.id, 'M', rect(0, 0, 100, 100), { metresPerUnit: 0.05, source: 'manual' })
    expect(changed).toBe(1)
    const now = st.project.lines[0]
    expect(now.value).toBeCloseTo(2.5, 12)
    expect(now.scaleRegionId).toBe(region.id)
    st.undo()
    expect(st.project.lines[0].value).toBeCloseTo(0.05, 12)
    expect(st.project.scaleRegions ?? []).toHaveLength(0)
  })

  it('changing and deleting a region recomputes; counts and manual values stay', () => {
    const { st, d, length, count, on } = setup()
    const { region } = st.addScaleRegion(d.id, 'M', rect(0, 0, 100, 100), { metresPerUnit: 0.01, source: 'manual' })
    st.addLine({ groupId: length.id, ...on, method: 'points', points: [{ x: 10, y: 10 }, { x: 20, y: 10 }], rawValue: 10 })
    const c = st.addLine({ groupId: count.id, ...on, method: 'count', points: [{ x: 50, y: 50 }], rawValue: 1 })
    st.addLine({ groupId: length.id, ...on, method: 'manual', points: [], rawValue: 7 })
    expect(c.scaleRegionId).toBeUndefined()
    expect(st.setScaleRegionScale(region.id, { metresPerUnit: 0.02, source: 'calibration' })).toBe(1)
    expect(st.project.lines.find(l => l.method === 'points')!.value).toBeCloseTo(0.2, 12)
    expect(st.removeScaleRegion(region.id)).toBe(1)
    const back = st.project.lines.find(l => l.method === 'points')!
    expect(back.value).toBeCloseTo(0.01, 12)
    expect(back.scaleRegionId).toBeUndefined()
    expect(st.project.lines.find(l => l.method === 'manual')!.value).toBe(7)
    expect(st.project.lines.find(l => l.method === 'count')!.value).toBe(1)
  })

  it('the sheet scale does not change measurements in a region with its own scale', () => {
    const { st, d, length, on } = setup()
    st.addScaleRegion(d.id, 'M', rect(0, 0, 100, 100), { metresPerUnit: 0.02, source: 'manual' })
    st.addLine({ groupId: length.id, ...on, method: 'points', points: [{ x: 10, y: 10 }, { x: 20, y: 10 }], rawValue: 10 })
    st.addLine({ groupId: length.id, ...on, method: 'points', points: [{ x: 500, y: 10 }, { x: 510, y: 10 }], rawValue: 10 })
    expect(st.setScale(d.id, 'M', 0.1, 'calibration')).toBe(1)
    const [a, b] = st.project.lines
    expect(a.value).toBeCloseTo(0.2, 12)
    expect(b.value).toBeCloseTo(1, 12)
  })

  it('not to scale: measuring in it is refused, and so is marking a region with measurements', () => {
    const { st, d, length, on } = setup()
    const { region } = st.addScaleRegion(d.id, 'M', rect(0, 0, 100, 100), { notToScale: true })
    expect(() => st.addLine({ groupId: length.id, ...on, method: 'points', points: [{ x: 10, y: 10 }, { x: 20, y: 10 }], rawValue: 10 })).toThrow()
    expect(st.scaleFor(d.id, 'M', [{ x: 10, y: 10 }]).notToScale).toBe(true)
    // a measurement outside may not be dragged in
    const l = st.addLine({ groupId: length.id, ...on, method: 'points', points: [{ x: 500, y: 10 }, { x: 510, y: 10 }], rawValue: 10 })
    expect(st.editLinePoints(l.id, [{ x: 10, y: 10 }, { x: 20, y: 10 }])).toBeUndefined()
    st.setScaleRegionScale(region.id, { metresPerUnit: 0.02, source: 'manual' })
    st.addLine({ groupId: length.id, ...on, method: 'points', points: [{ x: 10, y: 10 }, { x: 20, y: 10 }], rawValue: 10 })
    expect(() => st.setScaleRegionScale(region.id, { notToScale: true })).toThrow()
    expect(() => st.addScaleRegion(d.id, 'M', rect(0, 0, 50, 50), { notToScale: true })).toThrow()
  })

  it('editing points moves a measurement into or out of a region', () => {
    const { st, d, length, on } = setup()
    st.addScaleRegion(d.id, 'M', rect(0, 0, 100, 100), { metresPerUnit: 0.02, source: 'manual' })
    const l = st.addLine({ groupId: length.id, ...on, method: 'points', points: [{ x: 500, y: 10 }, { x: 510, y: 10 }], rawValue: 10 })
    const moved = st.editLinePoints(l.id, [{ x: 10, y: 10 }, { x: 20, y: 10 }])!
    expect(moved.value).toBeCloseTo(0.2, 12)
    expect(moved.scaleRegionId).toBeDefined()
  })

  it('viewport regions follow the model scale and are made once per sheet', () => {
    const { st, d, length } = setup()
    const vps = [
      { id: 'V1', frame: { minX: 0, minY: 0, maxX: 200, maxY: 100 }, scale: 0.01 }, // 1:100 in mm
      { id: 'V2', frame: { minX: 300, minY: 0, maxX: 400, maxY: 100 }, scale: 0.05 } // 1:20
    ]
    const r = st.syncViewportRegions(d.id, 'P1', 'M', vps, { create: true, record: false })
    expect(r.added).toBe(2)
    expect(st.viewportSheetDone(d.id, 'P1')).toBe(true)
    // a length of 10 paper mm in the 1:100 viewport is 1 m
    const l = st.addLine({ groupId: length.id, drawingId: d.id, layoutId: 'P1', layoutName: 'P1', method: 'points', points: [{ x: 10, y: 10 }, { x: 20, y: 10 }], rawValue: 10 })
    expect(l.value).toBeCloseTo(1, 12)
    // an object picked through V2 uses V2 even if its outline runs outside the frame
    const o = st.addLine({ groupId: length.id, drawingId: d.id, layoutId: 'P1', layoutName: 'P1', method: 'object', points: [{ x: 350, y: 50 }, { x: 900, y: 50 }], rawValue: 10, objects: [{ path: ['x'], type: 'Line', viewport: 'V2' }] })
    expect(o.value).toBeCloseTo(0.2, 12)
    // the model calibrated (it was really in cm): the viewports follow
    expect(st.setScale(d.id, 'M', 0.01, 'calibration')).toBe(2)
    expect(st.project.lines.find(x => x.id === l.id)!.value).toBeCloseTo(10, 12)
    // showing the sheet again changes nothing; a changed viewport is taken again
    expect(st.syncViewportRegions(d.id, 'P1', 'M', vps, { create: false, record: false }).updated).toBe(0)
    expect(st.syncViewportRegions(d.id, 'P1', 'M', [{ ...vps[0], scale: 0.02 }, vps[1]], { create: false, record: false }).updated).toBe(1)
    // a deleted viewport region is not made again on showing the sheet (only by the command)
    const v1 = st.scaleRegionsOf(d.id, 'P1').find(x => x.viewportId === 'V1')!
    st.removeScaleRegion(v1.id)
    expect(st.syncViewportRegions(d.id, 'P1', 'M', vps, { create: false, record: false }).added).toBe(0)
    expect(st.syncViewportRegions(d.id, 'P1', 'M', vps, { create: true, record: true }).added).toBe(1)
  })

  it('regions go with their drawing and follow its sheets to a new revision', () => {
    const { st, d } = setup()
    st.addScaleRegion(d.id, 'P1', rect(0, 0, 100, 100), { metresPerUnit: 0.02, source: 'manual' })
    st.syncViewportRegions(d.id, 'P1', 'M', [{ id: 'V1', frame: { minX: 200, minY: 0, maxX: 300, maxY: 100 }, scale: 0.01 }], { create: true, record: false })
    st.addRevision(d.id, { fileId: 'f2', name: 'a.dwg', size: 11 }, { label: 'B', sheetMap: { P1: 'P1b', M: 'Mb' } })
    const regs = st.project.scaleRegions!
    expect(regs.every(r => r.layoutId === 'P1b')).toBe(true)
    expect(regs.find(r => r.viewportId)!.modelLayoutId).toBe('Mb')
    expect(st.drawing(d.id)!.viewportSheets).toEqual(['P1b'])
    st.removeDrawing(d.id)
    expect(st.project.scaleRegions).toHaveLength(0)
  })
})

describe('scale regions: review fixes', () => {
  it('deleting a region that would leave measurements in a region not to scale is refused', () => {
    const { st, d, length, on } = setup()
    const { region: nts } = st.addScaleRegion(d.id, 'M', rect(0, 0, 1000, 1000), { notToScale: true })
    // a scaled detail inside the region that is not to scale, with a measurement in it
    const { region: detail } = st.addScaleRegion(d.id, 'M', rect(100, 100, 200, 200), { metresPerUnit: 0.02, source: 'manual' })
    st.addLine({ groupId: length.id, ...on, method: 'points', points: [{ x: 120, y: 150 }, { x: 180, y: 150 }], rawValue: 60 })
    expect(() => st.removeScaleRegion(detail.id)).toThrow()
    expect(st.scaleRegion(detail.id)).toBeDefined()
    expect(st.linesNotToScale()).toHaveLength(0)
    expect(st.scaleRegion(nts.id)?.notToScale).toBe(true)
  })

  it('a measurement in a region not to scale is found, also when its file did not say so', () => {
    const { st, d, length, on } = setup()
    st.addLine({ groupId: length.id, ...on, method: 'points', points: [{ x: 10, y: 10 }, { x: 20, y: 10 }], rawValue: 10 })
    const p = JSON.parse(projectToJson(st.project))
    p.scaleRegions = [{ id: 'r', drawingId: d.id, layoutId: 'M', n: 1, polygon: rect(0, 0, 100, 100), source: 'manual', notToScale: true, createdAt: '' }]
    const loaded = new ProjectStore(projectFromJson(JSON.stringify(p)))
    expect(loaded.linesNotToScale()).toHaveLength(1)
    // recomputing keeps it tied to that region (shown as wrong), not quietly taken as the sheet's
    loaded.setScale(d.id, 'M', 0.001, 'manual')
    expect(loaded.project.lines[0].scaleRegionId).toBe('r')
  })

  it('a new project has a list of regions: undoing the first region keeps regions made quietly later', () => {
    const st = new ProjectStore(emptyProject('u'))
    expect(st.project.scaleRegions).toEqual([])
    const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 1, insUnits: 4 })
    st.addScaleRegion(d.id, 'M', rect(0, 0, 100, 100), { metresPerUnit: 0.02, source: 'manual' })
    st.syncViewportRegions(d.id, 'P1', 'M', [{ id: 'V1', frame: { minX: 0, minY: 0, maxX: 100, maxY: 100 }, scale: 0.01 }], { create: true, record: false })
    st.undo()
    const left = st.project.scaleRegions!
    expect(left).toHaveLength(1)
    expect(left[0].viewportId).toBe('V1')
    // a project saved before regions existed loads with an empty list too
    const old = JSON.parse(projectToJson(emptyProject('o')))
    delete old.scaleRegions
    expect(projectFromJson(JSON.stringify(old)).scaleRegions).toEqual([])
  })

  it('a viewport scale changed in the drawing: the recalculation is an undoable step', () => {
    const { st, d, length } = setup()
    const vp = { id: 'V1', frame: { minX: 0, minY: 0, maxX: 200, maxY: 100 }, scale: 0.01 }
    st.syncViewportRegions(d.id, 'P1', 'M', [vp], { create: true, record: false })
    st.addLine({ groupId: length.id, drawingId: d.id, layoutId: 'P1', layoutName: 'P1', method: 'points', points: [{ x: 10, y: 10 }, { x: 20, y: 10 }], rawValue: 10 })
    expect(st.project.lines[0].value).toBeCloseTo(1, 12)
    const r = st.syncViewportRegions(d.id, 'P1', 'M', [{ ...vp, scale: 0.02 }], { create: false, record: false })
    expect(r.recorded).toBe(true)
    expect(r.changed).toBe(1)
    expect(st.project.lines[0].value).toBeCloseTo(0.5, 12)
    st.undo()
    expect(st.project.lines[0].value).toBeCloseTo(1, 12)
    // a frame that moved without touching any value stays quiet
    const quiet = st.syncViewportRegions(d.id, 'P1', 'M', [{ ...vp, frame: { ...vp.frame, maxX: 250 } }], { create: false, record: false })
    expect(quiet.recorded).toBe(false)
  })

  it('a viewport gone from the drawing: an empty region is deleted, one with measurements is kept and reported', () => {
    const { st, d, length } = setup()
    const vps = [
      { id: 'V1', frame: { minX: 0, minY: 0, maxX: 100, maxY: 100 }, scale: 0.01 },
      { id: 'V2', frame: { minX: 200, minY: 0, maxX: 300, maxY: 100 }, scale: 0.01 }
    ]
    st.syncViewportRegions(d.id, 'P1', 'M', vps, { create: true, record: false })
    st.addLine({ groupId: length.id, drawingId: d.id, layoutId: 'P1', layoutName: 'P1', method: 'points', points: [{ x: 210, y: 10 }, { x: 220, y: 10 }], rawValue: 10 })
    const r = st.syncViewportRegions(d.id, 'P1', 'M', [], { create: false, record: false })
    expect(r.removed).toBe(1)
    expect(r.orphans.map(x => x.viewportId)).toEqual(['V2'])
    expect(st.scaleRegionsOf(d.id, 'P1').map(x => x.viewportId)).toEqual(['V2'])
    expect(st.project.lines[0].value).toBeCloseTo(1, 12)
  })
})

describe('scale regions in files', () => {
  it('JSON round trip keeps regions and the region of each measurement', () => {
    const { st, d, length, on } = setup()
    st.addScaleRegion(d.id, 'M', rect(0, 0, 100, 100), { metresPerUnit: 0.02, source: 'manual' }, 'Detail A')
    st.addLine({ groupId: length.id, ...on, method: 'points', points: [{ x: 10, y: 10 }, { x: 20, y: 10 }], rawValue: 10 })
    const back = projectFromJson(projectToJson(st.project))
    expect(back.scaleRegions![0].name).toBe('Detail A')
    expect(back.lines[0].scaleRegionId).toBe(back.scaleRegions![0].id)
  })

  it('rejects a region without a usable scale; a lost region is dropped from its measurements', () => {
    const { st, d, length, on } = setup()
    st.addScaleRegion(d.id, 'M', rect(0, 0, 100, 100), { metresPerUnit: 0.02, source: 'manual' })
    st.addLine({ groupId: length.id, ...on, method: 'points', points: [{ x: 10, y: 10 }, { x: 20, y: 10 }], rawValue: 10 })
    const p = JSON.parse(projectToJson(st.project))
    const bad = JSON.parse(JSON.stringify(p))
    delete bad.scaleRegions[0].metresPerUnit
    expect(() => projectFromJson(JSON.stringify(bad))).toThrow()
    const short = JSON.parse(JSON.stringify(p))
    short.scaleRegions[0].polygon = short.scaleRegions[0].polygon.slice(0, 2)
    expect(() => projectFromJson(JSON.stringify(short))).toThrow()
    // in this browser's storage a broken region is dropped and its measurements lose the reference
    const fixed = repairProject(bad).project
    expect(fixed.scaleRegions).toHaveLength(0)
    expect(fixed.lines[0].scaleRegionId).toBeUndefined()
  })
})
