import { describe, expect, it } from 'vitest'

import { projectFromJson, projectToJson, quantitiesCsv, repairProject } from '../src/core/exchange'
import { evalManual, isPlainManual, manualText, normalizeManual } from '../src/core/manualInput'
import { emptyProject, ProjectStore } from '../src/core/project'

const sheet = (drawingId: string) => ({ drawingId, layoutId: 'M', layoutName: 'Model' })

function setup() {
  const st = new ProjectStore(emptyProject('manual'))
  const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 1, insUnits: 4 })
  const area = st.addGroup('area', 'Floors')
  const count = st.addGroup('count', 'Doors')
  return { st, d, area, count }
}

describe('manual input', () => {
  it('a value or dimensions, with a point or a comma as the decimal separator', () => {
    expect(evalManual('12.5', 'area')).toEqual({ ok: true, value: 12.5 })
    expect(evalManual('12,5', 'area')).toEqual({ ok: true, value: 12.5 })
    expect(evalManual('3,2 × 4,5', 'area')).toMatchObject({ ok: true, value: expect.closeTo(14.4, 12) })
    expect(evalManual('3.2*4.5', 'area')).toMatchObject({ value: expect.closeTo(14.4, 12) })
    expect(evalManual('3.2x4.5', 'area')).toMatchObject({ value: expect.closeTo(14.4, 12) })
    // Cyrillic "х" from a Russian layout
    expect(evalManual('3х4', 'area')).toEqual({ ok: true, value: 12 })
    expect(evalManual('3 Х 4', 'area')).toEqual({ ok: true, value: 12 })
    expect(manualText('3,2х4,5')).toBe('3,2 × 4,5')
    expect(evalManual('3 × 4 + 2 × 1,5', 'area')).toEqual({ ok: true, value: 15 })
    expect(evalManual('2.1 + 3.6 + 1.7', 'length')).toMatchObject({ value: expect.closeTo(7.4, 12) })
    expect(evalManual('(4 + 2) × 3 − 1', 'length')).toEqual({ ok: true, value: 17 })
    expect(evalManual('10 ÷ 4', 'length')).toEqual({ ok: true, value: 2.5 })
    expect(evalManual('10 - -2', 'length')).toEqual({ ok: true, value: 12 })
    expect(evalManual('.5', 'length')).toEqual({ ok: true, value: 0.5 })
  })

  it('rejects what is not a positive value', () => {
    expect(evalManual('', 'area')).toEqual({ ok: false, error: 'empty' })
    expect(evalManual('   ', 'area')).toEqual({ ok: false, error: 'empty' })
    expect(evalManual('3 4', 'area')).toEqual({ ok: false, error: 'syntax' })
    expect(evalManual('1,234.5', 'area')).toEqual({ ok: false, error: 'syntax' })
    expect(evalManual('3 ×', 'area')).toEqual({ ok: false, error: 'syntax' })
    expect(evalManual('(3 + 4', 'area')).toEqual({ ok: false, error: 'syntax' })
    expect(evalManual('3 + 4)', 'area')).toEqual({ ok: false, error: 'syntax' })
    expect(evalManual('alert(1)', 'area')).toEqual({ ok: false, error: 'syntax' })
    expect(evalManual('1e3', 'area')).toEqual({ ok: false, error: 'syntax' })
    expect(evalManual('5 / 0', 'area')).toEqual({ ok: false, error: 'divZero' })
    expect(evalManual('2 - 2', 'area')).toEqual({ ok: false, error: 'notPositive' })
    expect(evalManual('-3', 'area')).toEqual({ ok: false, error: 'notPositive' })
    expect(evalManual('99999 × 99999', 'area')).toEqual({ ok: false, error: 'tooBig' })
    expect(evalManual('1+'.repeat(150) + '1', 'area')).toEqual({ ok: false, error: 'tooLong' })
    expect(evalManual('('.repeat(60) + '1' + ')'.repeat(60), 'area')).toEqual({ ok: false, error: 'syntax' })
  })

  it('a count must be whole', () => {
    expect(evalManual('2 × 3 + 1', 'count')).toEqual({ ok: true, value: 7 })
    expect(evalManual('0.3 × 10', 'count')).toEqual({ ok: true, value: 3 }) // 3.0000000000000004
    expect(evalManual('2.5', 'count')).toEqual({ ok: false, error: 'notWhole' })
  })

  it('display and plain values', () => {
    expect(manualText('3,2*4,5')).toBe('3,2 × 4,5')
    expect(manualText(' -2+(3x4)/2 ')).toBe('−2 + (3 × 4) ÷ 2')
    expect(normalizeManual('  3  ×   4 ')).toBe('3 × 4')
    expect(isPlainManual(' 12,5 ')).toBe(true)
    expect(isPlainManual('3 × 4')).toBe(false)
    expect(isPlainManual('-3')).toBe(false)
  })
})

describe('manual measurements in the project', () => {
  it('are added with their input, placed or not, and do not follow the scale', () => {
    const { st, d, area } = setup()
    const placed = st.addManualLine(area.id, sheet(d.id), '3,2 × 4,5', { x: 10, y: 20 }, ' from the schedule ')
    const loose = st.addManualLine(area.id, sheet(d.id), '6')
    expect(placed).toMatchObject({ method: 'manual', points: [{ x: 10, y: 20 }], manual: { input: '3,2 × 4,5' }, note: 'from the schedule' })
    expect(placed.value).toBeCloseTo(14.4, 12)
    expect(placed.takenScale).toBeUndefined()
    expect(loose.points).toEqual([])
    expect(st.total(area.id)).toBeCloseTo(20.4, 12)
    expect(st.manualTotal(area.id)).toEqual({ n: 2, value: expect.closeTo(20.4, 12) })
    // a new scale changes measured values, never typed ones
    expect(st.setScale(d.id, 'M', 0.05, 'manual')).toBe(0)
    expect(st.total(area.id)).toBeCloseTo(20.4, 12)
  })

  it('an input that gives no value is refused with a readable error', () => {
    const { st, d, area, count } = setup()
    expect(() => st.addManualLine(area.id, sheet(d.id), '3 ×')).toThrow(/numbers/)
    expect(() => st.addManualLine(count.id, sheet(d.id), '1.5')).toThrow(/whole/)
    expect(st.project.lines).toHaveLength(0)
  })

  it('editing is one undo step; unchanged input makes none', () => {
    const { st, d, area } = setup()
    const l = st.addManualLine(area.id, sheet(d.id), '12')
    expect(st.editManualLine(l.id, ' 12 ')).toBe(false)
    expect(st.editManualLine(l.id, '3 × 5', 'checked on site')).toBe(true)
    expect(st.project.lines[0]).toMatchObject({ value: 15, rawValue: 15, manual: { input: '3 × 5' }, note: 'checked on site' })
    st.undo()
    expect(st.project.lines[0]).toMatchObject({ value: 12, manual: { input: '12' } })
    expect(st.project.lines[0].note).toBeUndefined()
    expect(() => st.editManualLine(l.id, '0')).toThrow()
  })

  it('a new revision keeps the input in the origin; restore brings it back; an edit waits for Accept', () => {
    const { st, d, area } = setup()
    const l = st.addManualLine(area.id, sheet(d.id), '2 × 5')
    st.addRevision(d.id, { fileId: 'f2', name: 'a.dwg', size: 1 }, { label: 'B' })
    expect(st.project.lines[0].origin?.manual).toEqual({ input: '2 × 5' })
    expect(st.project.lines[0].review).toBe('pending')
    st.acceptLines([l.id])
    st.editManualLine(l.id, '2 × 6')
    expect(st.project.lines[0].review).toBeUndefined()
    // after a revision the edited value is not accepted until checked
    st.addRevision(d.id, { fileId: 'f3', name: 'a.dwg', size: 1 }, { label: 'C', reviews: [{ lineId: l.id, status: 'check', reason: 'area' }] })
    st.editManualLine(l.id, '2 × 7')
    expect(st.project.lines[0]).toMatchObject({ value: 14, review: 'pending' })
    st.restoreLines([l.id])
    expect(st.project.lines[0]).toMatchObject({ value: 12, manual: { input: '2 × 6' }, review: 'check' })
  })

  it('round trip; the value is taken from the input; a bad input rejects the file', () => {
    const { st, d, area } = setup()
    st.addManualLine(area.id, sheet(d.id), '3 × 4')
    const back = projectFromJson(projectToJson(st.project))
    expect(back.lines[0]).toMatchObject({ method: 'manual', value: 12, rawValue: 12, manual: { input: '3 × 4' } })

    const tampered = JSON.parse(projectToJson(st.project))
    tampered.lines[0].value = 999
    expect(projectFromJson(JSON.stringify(tampered)).lines[0].value).toBe(12)

    tampered.lines[0].manual = { input: '3 × )' }
    expect(() => projectFromJson(JSON.stringify(tampered))).toThrow(/lines\[id=.+\]\.manual\.input/)
    expect(repairProject(tampered)).toMatchObject({ dropped: 1, project: { lines: [] } })

    tampered.lines[0].manual = { input: 'x'.repeat(201) }
    expect(() => projectFromJson(JSON.stringify(tampered))).toThrow()

    // an input on a measured line means nothing: dropped
    const measured = JSON.parse(projectToJson(st.project))
    measured.lines[0].method = 'points'
    measured.lines[0].manual = { input: '1' }
    expect(projectFromJson(JSON.stringify(measured)).lines[0].manual).toBeUndefined()
  })

  it('the input before a revision is checked too: Restore never brings back an input that gives no value', () => {
    const { st, d, area } = setup()
    st.addManualLine(area.id, sheet(d.id), '2 × 5')
    st.addRevision(d.id, { fileId: 'f2', name: 'a.dwg', size: 1 }, { label: 'B' })
    st.editManualLine(st.project.lines[0].id, '2 × 6')

    // the value before the revision is taken from its input as well
    const json = JSON.parse(projectToJson(st.project))
    json.lines[0].origin.value = 999
    const back = projectFromJson(JSON.stringify(json))
    expect(back.lines[0].origin).toMatchObject({ value: 10, rawValue: 10, manual: { input: '2 × 5' } })
    const restored = new ProjectStore(back)
    restored.restoreLines([back.lines[0].id])
    expect(restored.project.lines[0]).toMatchObject({ value: 10, manual: { input: '2 × 5' } })

    json.lines[0].origin.manual = { input: '3 × )' }
    expect(() => projectFromJson(JSON.stringify(json))).toThrow(/origin\.manual\.input/)
    expect(repairProject(json)).toMatchObject({ dropped: 1 })
  })

  it('CSV: the input column and the manual part of the total', () => {
    const { st, d, area } = setup()
    st.addLine({ groupId: area.id, ...sheet(d.id), method: 'points', points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }], rawValue: 1e6 })
    st.addManualLine(area.id, sheet(d.id), '3*4')
    const csv = quantitiesCsv(st.project, {}, '.')
    const rows = csv.split('\r\n')
    expect(rows[0]).toContain(';Method;Input;')
    expect(rows.find(r => r.includes(';Manual;'))).toContain(';Manual;3 × 4;')
    expect(rows.find(r => r.includes(';Total;'))).toContain(';13;13;m²')
    expect(rows.find(r => r.includes('of which manual (1)'))).toContain(';12;12;m²')
  })
})
