import { describe, expect, it } from 'vitest'

import { projectFromJson, projectToJson, quantitiesCsv, repairProject } from '../src/core/exchange'
import { factorOf, parseMultiplier, quantityOf } from '../src/core/multiplier'
import { emptyProject, ProjectStore, ReadOnlyError } from '../src/core/project'
import { totalChanges, valueChanges } from '../src/core/scaleCheck'
import { roundQty } from '../src/core/units'
import type { Project } from '../src/core/model'

const sq = [
  { x: 0, y: 0 },
  { x: 1000, y: 0 },
  { x: 1000, y: 1000 },
  { x: 0, y: 1000 }
]

function setup() {
  const st = new ProjectStore(emptyProject('mult'))
  const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 1, insUnits: 4 })
  const g = st.addGroup('area', 'Floors')
  // 1 m² on the model sheet, 1 m² on the paper sheet
  const a = st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'M', layoutName: 'Model', method: 'points', points: sq, rawValue: 1e6 })
  const b = st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'P', layoutName: 'Sheet 1', method: 'points', points: sq, rawValue: 1e6 })
  return { st, d, g, a, b }
}

describe('multipliers', () => {
  it('reads what the user types', () => {
    expect(parseMultiplier('2')).toBe(2)
    expect(parseMultiplier('1,5')).toBe(1.5)
    expect(parseMultiplier(' 2 x 3 ')).toBe(6)
    expect(parseMultiplier('×4')).toBe(4)
    expect(parseMultiplier('1/3')).toBe(0.333333)
    expect(parseMultiplier('')).toBeUndefined()
    expect(parseMultiplier('0')).toBeUndefined()
    expect(parseMultiplier('-2')).toBeUndefined()
    expect(parseMultiplier('20000')).toBeUndefined()
    expect(parseMultiplier('two')).toBeUndefined()
  })

  it('the quantity is the value times the multipliers of the measurement, drawing and sheet', () => {
    const { st, d, g, a, b } = setup()
    expect(st.total(g.id)).toBeCloseTo(2, 9)
    expect(st.setLineMultiplier([a.id], 3)).toBe(1)
    expect(st.total(g.id)).toBeCloseTo(4, 9)
    expect(st.setDrawingMultiplier(d.id, 2)).toBe(true)
    expect(st.total(g.id)).toBeCloseTo(8, 9) // 3·2 + 1·2
    expect(st.setDrawingMultiplier(d.id, 5, 'P')).toBe(true)
    expect(st.total(g.id)).toBeCloseTo(16, 9) // 3·2 + 1·2·5
    const line = st.project.lines.find(l => l.id === b.id)!
    expect(st.factor(line)).toBe(10)
    expect(st.quantity(line)).toBeCloseTo(10, 9)
    // the measured value itself does not change
    expect(line.value).toBeCloseTo(1, 9)
    // a multiplier of 1 is none
    st.setLineMultiplier([a.id], 1)
    expect(st.project.lines.find(l => l.id === a.id)!.multiplier).toBeUndefined()
    st.setDrawingMultiplier(d.id, undefined, 'P')
    expect(st.drawing(d.id)!.sheetMultipliers).toBeUndefined()
    expect(st.total(g.id)).toBeCloseTo(4, 9)
  })

  it('every change is one undo step; an unusable multiplier is refused', () => {
    const { st, g, a, b } = setup()
    st.setLineMultiplier([a.id, b.id], 2)
    expect(st.total(g.id)).toBeCloseTo(4, 9)
    expect(st.undoLabel).toMatch(/×2/)
    st.undo()
    expect(st.total(g.id)).toBeCloseTo(2, 9)
    expect(() => st.setLineMultiplier([a.id], 0)).toThrow()
    expect(() => st.setLineMultiplier([a.id], 1e5)).toThrow()
    expect(() => st.setLineMultiplier([a.id], Number.NaN)).toThrow()
    expect(st.setLineMultiplier([a.id], 1)).toBe(0) // nothing changes: no step
  })

  it('pending and manual parts are multiplied too; release totals as well', () => {
    const { st, d, g } = setup()
    st.addManualLine(g.id, { drawingId: d.id, layoutId: 'M', layoutName: 'Model' }, '5')
    st.setDrawingMultiplier(d.id, 2)
    expect(st.manualTotal(g.id)).toEqual({ n: 1, value: 10 })
    expect(st.total(g.id)).toBeCloseTo(14, 9)
    const r = st.addRelease('R1')
    expect(r.totals[0].value).toBeCloseTo(14, 9)
  })

  it('a new revision keeps the sheet multipliers on the sheets they belong to', () => {
    const { st, d, g } = setup()
    st.setDrawingMultiplier(d.id, 4, 'P')
    st.addRevision(d.id, { fileId: 'f2', name: 'a2.dwg', size: 1 }, { label: 'B', sheetMap: { P: 'P2', M: 'M2' } })
    expect(st.drawing(d.id)!.sheetMultipliers).toEqual({ P2: 4 })
    st.acceptUntouched()
    expect(st.total(g.id)).toBeCloseTo(5, 9)
  })

  it('a scale change lists totals with the multipliers', () => {
    const { st, d, g, a } = setup()
    st.setLineMultiplier([a.id], 3)
    const before = st.project as Project
    const after = st.simulate(() => void st.setScale(d.id, 'M', 0.002, 'manual'))
    const ch = valueChanges(before, after)
    expect(ch).toHaveLength(1)
    const tot = totalChanges(before, after, ch)
    expect(tot[0].group.id).toBe(g.id)
    expect(tot[0].before).toBeCloseTo(4, 9) // 1·3 + 1
    expect(tot[0].after).toBeCloseTo(13, 9) // 4·3 + 1
  })

  it('saved and imported with the project; an invalid one rejects the file', () => {
    const { st, d, a } = setup()
    st.setLineMultiplier([a.id], 2.5)
    st.setDrawingMultiplier(d.id, 3)
    st.setDrawingMultiplier(d.id, 2, 'P')
    const back = projectFromJson(projectToJson(st.project as Project))
    expect(back.lines.find(l => l.id === a.id)!.multiplier).toBe(2.5)
    expect(back.drawings[0].multiplier).toBe(3)
    expect(back.drawings[0].sheetMultipliers).toEqual({ P: 2 })
    const f = factorOf(back)
    expect(f(back.lines.find(l => l.id === a.id)!)).toBe(7.5)
    expect(quantityOf(back)(back.lines.find(l => l.id !== a.id)!)).toBeCloseTo(6, 9)
    const bad = JSON.parse(projectToJson(st.project as Project))
    bad.lines[0].multiplier = -1
    expect(() => projectFromJson(JSON.stringify(bad))).toThrow()
    // from this browser's storage: the one bad line is dropped, the rest kept
    expect(repairProject(bad).project.lines).toHaveLength(1)
    bad.lines[0].multiplier = 1
    expect(projectFromJson(JSON.stringify(bad)).lines[0].multiplier).toBeUndefined()
  })

  it('CSV: measured value, multiplier and quantity', () => {
    const { st, a } = setup()
    st.setLineMultiplier([a.id], 3)
    const csv = quantitiesCsv(st.project as Project, {}, '.')
    const rows = csv.trim().split('\r\n')
    expect(rows[0]).toContain('Measured;×;Exact;Rounded up;')
    expect(rows.find(r => r.includes(a.id))).toContain(';1;3;3;3;m²;')
    // total: the quantities
    expect(rows.find(r => r.includes(';Total;'))).toContain(';4;4;m²;')
  })
})

describe('rounding', () => {
  it('up to a whole number, up to 0.01, or none', () => {
    expect(roundQty(2.0000000001, 'integer')).toBe(2)
    expect(roundQty(2.01, undefined)).toBe(3)
    expect(roundQty(2.001, 'cent')).toBe(2.01)
    expect(roundQty(2.0000000001, 'cent')).toBe(2)
    expect(roundQty(0.1 + 0.2, 'cent')).toBe(0.3)
    expect(roundQty(2.5, 'none')).toBeUndefined()
  })

  it('a project setting: undoable, saved, used by the CSV', () => {
    const { st } = setup()
    st.setRounding('cent')
    expect(st.project.rounding).toBe('cent')
    expect(quantitiesCsv(st.project as Project, {}, '.').split('\r\n')[0]).toContain('Exact;Rounded up (0.01);')
    st.setRounding('none')
    const head = quantitiesCsv(st.project as Project, {}, '.').split('\r\n')[0]
    expect(head).toContain('Exact;Unit')
    expect(projectFromJson(projectToJson(st.project as Project)).rounding).toBe('none')
    st.undo()
    st.undo()
    expect(st.project.rounding).toBeUndefined()
    const bad = JSON.parse(projectToJson(st.project as Project))
    bad.rounding = 'tenth'
    expect(() => projectFromJson(JSON.stringify(bad))).toThrow()
  })
})

describe('who and when', () => {
  it('a new measurement keeps its author; a change keeps when and by whom; undo brings the marks back', () => {
    const st = new ProjectStore(emptyProject('who'))
    st.author = 'Ann'
    const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 1, insUnits: 4 })
    const g = st.addGroup('area', 'Floors')
    const l = st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'M', layoutName: 'Model', method: 'points', points: sq, rawValue: 1e6 })
    let x = st.project.lines[0]
    expect(x.author).toBe('Ann')
    expect(x.updatedAt).toBeUndefined()
    st.author = 'Bob'
    st.setLineNote(l.id, 'checked')
    x = st.project.lines[0]
    expect(x.author).toBe('Ann')
    expect(x.updatedBy).toBe('Bob')
    expect(x.updatedAt).toBeTruthy()
    st.undo()
    x = st.project.lines[0]
    expect(x.updatedAt).toBeUndefined()
    expect(x.note).toBeUndefined()
    // no name set: no author, a change still has its time
    st.author = ''
    st.setLineMultiplier([l.id], 2)
    x = st.project.lines[0]
    expect(x.updatedAt).toBeTruthy()
    expect(x.updatedBy).toBeUndefined()
    const back = projectFromJson(projectToJson(st.project as Project))
    expect(back.lines[0]).toMatchObject({ author: 'Ann', updatedAt: x.updatedAt })
  })

  it('what follows by itself is not an edit: a scale, a new revision; accepting is', () => {
    const st = new ProjectStore(emptyProject('who'))
    st.author = 'Ann'
    const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 1, insUnits: 4 })
    const g = st.addGroup('area', 'Floors')
    st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'M', layoutName: 'Model', method: 'points', points: sq, rawValue: 1e6 })
    st.setScale(d.id, 'M', 0.002, 'calibration')
    expect(st.project.lines[0].value).toBeCloseTo(4, 9)
    expect(st.project.lines[0].updatedAt).toBeUndefined()
    st.addRevision(d.id, { fileId: 'f2', name: 'a2.dwg', size: 1 }, { label: 'B', sheetMap: { M: 'M2' } })
    expect(st.project.lines[0].review).toBe('pending')
    expect(st.project.lines[0].updatedAt).toBeUndefined()
    st.author = 'Bob'
    st.acceptUntouched()
    expect(st.project.lines[0]).toMatchObject({ updatedBy: 'Bob' })
  })

  it('changes of other things leave the measurements unmarked', () => {
    const st = new ProjectStore(emptyProject('who'))
    st.author = 'Ann'
    const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 1, insUnits: 4 })
    const g = st.addGroup('area', 'Floors')
    st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'M', layoutName: 'Model', method: 'points', points: sq, rawValue: 1e6 })
    st.addGroup('length', 'Walls')
    st.rename('Other')
    expect(st.project.lines[0].updatedAt).toBeUndefined()
  })
})

describe('read only', () => {
  it('refuses recorded changes, batches, undo and redo; view state still changes', () => {
    const { st, g, a } = setup()
    const before = st.project
    st.readOnly = true
    expect(() => st.setLineMultiplier([a.id], 2)).toThrow(ReadOnlyError)
    expect(() => st.batch('x', () => st.removeLines([a.id]))).toThrow(ReadOnlyError)
    expect(st.canUndo).toBe(false)
    expect(st.undo()).toBeUndefined()
    expect(st.project).toBe(before)
    const c = st.project.zoneCategories[0]
    st.readOnly = false
    const z = st.addZone(c.id, 'L1')
    st.readOnly = true
    st.setCurrentZone(c.id, undefined) // not recorded: allowed
    expect(st.project.currentZones[c.id]).toBeUndefined()
    st.readOnly = false
    expect(st.canUndo).toBe(true)
    st.setLineMultiplier([a.id], 2)
    expect(st.total(g.id)).toBeCloseTo(3, 9)
    expect(z).toBeTruthy()
  })
})

describe('saved views', () => {
  it('keep the turn of the view', () => {
    const { st, d } = setup()
    st.addView({ name: 'Turned', drawingId: d.id, layoutId: 'M', box: { minX: 0, minY: 0, maxX: 1, maxY: 1 }, rotation: 90 })
    const back = projectFromJson(projectToJson(st.project as Project))
    expect(back.views?.[0].rotation).toBe(90)
    const bad = JSON.parse(projectToJson(st.project as Project))
    bad.views[0].rotation = 45
    expect(() => projectFromJson(JSON.stringify(bad))).toThrow()
  })
})
