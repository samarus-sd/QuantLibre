import { describe, expect, it } from 'vitest'

import { mpuText } from '../src/app/scaleText'
import { projectFromJson, projectToJson } from '../src/core/exchange'
import type { Pt } from '../src/core/model'
import { emptyProject, ProjectStore } from '../src/core/project'
import { regionScaleTrust, scaleCheckResult, sheetScaleStatus, sheetScaleTrust, totalChanges, valueChanges } from '../src/core/scaleCheck'

const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 }
]

/** A millimetre drawing (sheet scale 0.001 m per unit from INSUNITS). */
function setup() {
  const st = new ProjectStore(emptyProject('t'))
  const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 10, insUnits: 4 })
  const length = st.addGroup('length')
  const area = st.addGroup('area')
  const count = st.addGroup('count')
  const on = { drawingId: d.id, layoutId: 'M', layoutName: 'Model' }
  const seg = (x: number, raw = 10) => st.addLine({ groupId: length.id, ...on, method: 'points', points: [{ x, y: 0 }, { x: x + raw, y: 0 }], rawValue: raw })
  return { st, d, length, area, count, on, seg }
}

describe('scale trust', () => {
  it('a sheet scale from INSUNITS is unchecked until checked; a check holds while the scale stays', () => {
    const { st, d } = setup()
    expect(sheetScaleTrust(st.project, d.id, 'M')).toBe('unchecked')
    st.markScaleChecked({ drawingId: d.id, layoutId: 'M' }, 5, 5.001)
    expect(sheetScaleTrust(st.project, d.id, 'M')).toBe('checked')
    // the record only holds the check: the scale still comes from the drawing units
    expect(st.scaleOf(d.id, 'M')?.source).toBe('insunits')
    st.setDrawingUnits(d.id, 6) // metres
    expect(st.metresPerUnit(d.id, 'M')).toBe(1)
    expect(sheetScaleTrust(st.project, d.id, 'M')).toBe('unchecked')
    st.undo()
    expect(st.scaleOf(d.id, 'M')).toBeUndefined()
  })

  it('calibrated, entered and checked scales', () => {
    const { st, d } = setup()
    st.setScale(d.id, 'M', 0.1, 'manual')
    expect(sheetScaleTrust(st.project, d.id, 'M')).toBe('manual')
    st.markScaleChecked({ drawingId: d.id, layoutId: 'M' }, 5, 5)
    expect(sheetScaleTrust(st.project, d.id, 'M')).toBe('checked')
    st.setScale(d.id, 'M', 0.05, 'manual')
    expect(sheetScaleTrust(st.project, d.id, 'M')).toBe('manual')
    st.setScale(d.id, 'M', 0.05, 'calibration')
    expect(sheetScaleTrust(st.project, d.id, 'M')).toBe('calibrated')
  })

  it('a viewport region follows its model sheet unless checked itself', () => {
    const { st, d } = setup()
    st.syncViewportRegions(d.id, 'P', 'M', [{ id: 'H1', frame: { minX: 0, minY: 0, maxX: 100, maxY: 100 }, scale: 0.01 }], { create: true, record: true })
    const r = st.scaleRegionsOf(d.id, 'P')[0]
    expect(regionScaleTrust(st.project, r)).toBe('unchecked')
    st.setScale(d.id, 'M', 0.001, 'calibration')
    expect(regionScaleTrust(st.project, st.scaleRegion(r.id)!)).toBe('calibrated')
    st.setScale(d.id, 'M', 0.002, 'manual')
    expect(regionScaleTrust(st.project, st.scaleRegion(r.id)!)).toBe('manual')
    st.markScaleChecked({ drawingId: d.id, layoutId: 'P', regionId: r.id }, 1, 1)
    expect(regionScaleTrust(st.project, st.scaleRegion(r.id)!)).toBe('checked')
    st.setScale(d.id, 'M', 0.003, 'manual') // the region's scale changes with the model sheet: the check no longer holds
    expect(regionScaleTrust(st.project, st.scaleRegion(r.id)!)).toBe('manual')
  })

  it('a paper sheet measured through its viewports: its own scale matters only when something uses it', () => {
    const { st, d, length } = setup()
    st.syncViewportRegions(d.id, 'P', 'M', [{ id: 'H1', frame: { minX: 0, minY: 0, maxX: 100, maxY: 100 }, scale: 0.01 }], { create: true, record: true })
    st.setScale(d.id, 'M', 0.001, 'calibration')
    let s = sheetScaleStatus(st.project, d.id, 'P')
    expect(s.sheetUsed).toBe(false)
    expect(s.ok).toBe(true)
    expect(s.verified).toBe(true)
    st.addLine({ groupId: length.id, drawingId: d.id, layoutId: 'P', layoutName: 'P', method: 'points', points: [{ x: 500, y: 0 }, { x: 510, y: 0 }], rawValue: 10 })
    s = sheetScaleStatus(st.project, d.id, 'P')
    expect(s.sheetUsed).toBe(true)
    expect(s.ok).toBe(false)
  })

  it('a region not to scale does not make a sheet unchecked', () => {
    const { st, d } = setup()
    st.setScale(d.id, 'M', 0.001, 'calibration')
    st.addScaleRegion(d.id, 'M', rect(0, 0, 10, 10), { notToScale: true })
    expect(sheetScaleStatus(st.project, d.id, 'M').verified).toBe(true)
  })

  it('a check passes within half a percent', () => {
    expect(scaleCheckResult(5.02, 5).ok).toBe(true)
    expect(scaleCheckResult(5.03, 5).ok).toBe(false)
    expect(scaleCheckResult(10, 5).deviation).toBeCloseTo(1, 12)
  })
})

describe('scale change preview', () => {
  it('simulate shows the result without changing the project or the history', () => {
    const { st, d, seg } = setup()
    seg(0)
    const before = st.project
    const after = st.simulate(() => st.setScale(d.id, 'M', 0.1, 'calibration'))
    expect(st.project).toBe(before)
    expect(st.canUndo).toBe(true) // only the earlier steps
    const undoLen = st.undoLog().undo.length
    expect(after.lines[0].value).toBeCloseTo(1, 12)
    expect(st.project.lines[0].value).toBeCloseTo(0.01, 12)
    expect(st.undoLog().undo.length).toBe(undoLen)
  })

  it('simulate passes errors on and leaves the project as it was', () => {
    const { st, d, seg } = setup()
    seg(0)
    const before = st.project
    expect(() => st.simulate(() => st.addScaleRegion(d.id, 'M', rect(-5, -5, 100, 100), { notToScale: true }))).toThrow()
    expect(st.project).toBe(before)
  })

  it('lists the values that change, was → now, and the group totals', () => {
    const { st, d, seg, count, on } = setup()
    seg(0)
    seg(100, 20)
    st.addLine({ groupId: count.id, ...on, method: 'count', points: [{ x: 1, y: 1 }], rawValue: 1 })
    const after = st.simulate(() => st.setScale(d.id, 'M', 0.002, 'calibration'))
    const ch = valueChanges(st.project as never, after)
    expect(ch).toHaveLength(2)
    expect(ch[0].before).toBeCloseTo(0.01, 12)
    expect(ch[0].after).toBeCloseTo(0.02, 12)
    expect(ch[0].mpuBefore).toBeCloseTo(0.001, 12)
    expect(ch[0].mpuAfter).toBeCloseTo(0.002, 12)
    const tot = totalChanges(st.project as never, after, ch)
    expect(tot).toHaveLength(1)
    expect(tot[0].before).toBeCloseTo(0.03, 12)
    expect(tot[0].after).toBeCloseTo(0.06, 12)
  })
})

describe('the scale a measurement was taken with', () => {
  it('is set when measured, kept by a recalculation, renewed when the points are edited', () => {
    const { st, d, seg, count, on } = setup()
    const l = seg(0)
    expect(l.takenScale?.metresPerUnit).toBeCloseTo(0.001, 12)
    expect(l.takenScale?.regionId).toBeUndefined()
    st.setScale(d.id, 'M', 0.002, 'calibration')
    expect(st.project.lines[0].takenScale?.metresPerUnit).toBeCloseTo(0.001, 12)
    st.editLinePoints(l.id, [{ x: 0, y: 0 }, { x: 30, y: 0 }])
    expect(st.project.lines[0].takenScale?.metresPerUnit).toBeCloseTo(0.002, 12)
    const c = st.addLine({ groupId: count.id, ...on, method: 'count', points: [{ x: 1, y: 1 }], rawValue: 1 })
    expect(c.takenScale).toBeUndefined()
  })

  it('points dragged back to where they were change nothing: no undo step, the same taken scale', () => {
    const { st, seg } = setup()
    const l = seg(0)
    const before = st.project
    const steps = st.undoLog().undo.length
    expect(st.editLinePoints(l.id, l.points.map(q => ({ ...q })))).toBe(l)
    expect(st.project).toBe(before)
    expect(st.undoLog().undo.length).toBe(steps)
  })

  it('a scale that is not a whole ratio reads with its significant digits', () => {
    expect(mpuText(0.001, 4)).toBe('1:1')
    expect(mpuText(0.1, 4)).toBe('1:100')
    expect(mpuText(0.0005, 4)).toBe('2:1')
    expect(mpuText(0.00100013, 4)).toContain('0.00100013')
  })

  it('records the region', () => {
    const { st, d, seg } = setup()
    const { region } = st.addScaleRegion(d.id, 'M', rect(-1, -1, 50, 50), { metresPerUnit: 0.02, source: 'manual' })
    const l = seg(0)
    expect(l.takenScale).toMatchObject({ metresPerUnit: 0.02, regionId: region.id })
  })

  it('checks and taken scales survive export and import; bad ones are rejected', () => {
    const { st, d, seg } = setup()
    seg(0)
    st.markScaleChecked({ drawingId: d.id, layoutId: 'M' }, 5, 5)
    const back = projectFromJson(projectToJson(st.project as never))
    expect(back.scales[0].checked).toMatchObject({ known: 5, measured: 5, metresPerUnit: 0.001 })
    expect(back.lines[0].takenScale?.metresPerUnit).toBeCloseTo(0.001, 12)
    const bad = JSON.parse(projectToJson(st.project as never))
    bad.scales[0].checked.metresPerUnit = -1
    expect(() => projectFromJson(JSON.stringify(bad))).toThrow()
  })
})
