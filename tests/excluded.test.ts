import { describe, expect, it } from 'vitest'

import { checkCounts, projectChecks } from '../src/core/checks'
import { makeClip } from '../src/core/clipboard'
import { projectFromJson, projectToJson, quantitiesCsv } from '../src/core/exchange'
import { isCounted, isPending, type Project } from '../src/core/model'
import { emptyProject, LockedError, ProjectStore } from '../src/core/project'
import { quantitiesDoc } from '../src/core/quantities'
import { projectXlsx, REPORT_DEFAULTS } from '../src/core/report'
import { calcFor } from '../src/core/workbook'
import { openXlsx, readSheet } from '../src/core/xlsxRead'
import { colIndex, colName } from '../src/core/xlsx'

/** Walls: two lengths, 10 m and 4 m, on one drawing; a workbook row taking them. */
function make() {
  const st = new ProjectStore(emptyProject('x'))
  const d = st.addDrawing({ name: 'a.dxf', fileId: 'f', size: 1, insUnits: 6 })
  const walls = st.addGroup('length', 'Walls')
  const a = st.addLine({ drawingId: d.id, layoutId: 'M', layoutName: 'Model', groupId: walls.id, method: 'points', points: [], rawValue: 10 })
  const b = st.addLine({ drawingId: d.id, layoutId: 'M', layoutName: 'Model', groupId: walls.id, method: 'points', points: [], rawValue: 4 })
  const row = st.addWorkbookRow({ code: '1', description: 'Masonry', groupIds: [walls.id] })
  return { st, d, walls, a, b, row }
}

function grid(bytes: Uint8Array, name: string): (string | number | undefined)[][] {
  const s = readSheet(openXlsx(bytes), name)
  const last = Math.max(...s.rows.keys())
  return Array.from({ length: last }, (_, i) => {
    const r = s.rows.get(i + 1)
    if (!r) return []
    const width = Math.max(...[...r.keys()].map(colIndex)) + 1
    return Array.from({ length: width }, (_, c) => {
      const cell = r.get(colName(c))
      return cell?.num ?? cell?.text
    })
  })
}

describe('a measurement left out of the totals', () => {
  it('counts nowhere, stays in the project, and counts again when included; one undo step each', () => {
    const { st, walls, a, row } = make()
    expect(st.total(walls.id)).toBeCloseTo(14, 9)
    expect(st.setExcluded([a.id], true)).toBe(1)
    expect(st.setExcluded([a.id], true)).toBe(0)
    expect(st.project.lines).toHaveLength(2)
    expect(st.total(walls.id)).toBeCloseTo(4, 9)
    expect(st.pending(walls.id).n).toBe(0)
    expect(calcFor(st.project as Project).rows().get(row.id)!.qty).toBeCloseTo(4, 9)
    expect(st.groupTotals().find(t => t.groupId === walls.id)).toMatchObject({ value: 4, pending: 0 })
    st.undo()
    expect(st.total(walls.id)).toBeCloseTo(14, 9)
    st.redo()
    expect(st.setExcluded([a.id], false)).toBe(1)
    expect(st.project.lines.find(l => l.id === a.id)!.excluded).toBeUndefined()
    expect(st.total(walls.id)).toBeCloseTo(14, 9)
  })

  it('is a change by the user (who and when) and is refused on a frozen measurement', () => {
    const { st, a } = make()
    st.author = 'Ann'
    st.setExcluded([a.id], true)
    expect(st.project.lines.find(l => l.id === a.id)).toMatchObject({ excluded: true, updatedBy: 'Ann' })
    st.setLineStatus([a.id], 'approved')
    expect(() => st.setExcluded([a.id], false)).toThrow(LockedError)
    expect(st.project.lines.find(l => l.id === a.id)!.excluded).toBe(true)
  })

  it('a measurement both not accepted and excluded is neither counted nor pending', () => {
    expect(isCounted({ excluded: true })).toBe(false)
    expect(isPending({ review: 'check', excluded: true })).toBe(false)
    expect(isPending({ review: 'check' })).toBe(true)
    expect(isCounted({})).toBe(true)
  })

  it('survives export and import; a value other than true is dropped', () => {
    const { st, a } = make()
    st.setExcluded([a.id], true)
    const back = projectFromJson(projectToJson(st.project as Project))
    expect(back.lines.find(l => l.id === a.id)!.excluded).toBe(true)
    const json = JSON.parse(projectToJson(st.project as Project))
    json.lines[0].excluded = 'yes'
    expect(projectFromJson(JSON.stringify(json)).lines[0].excluded).toBeUndefined()
  })

  it('is marked in quantities.json, the CSV and the Excel measurements; its quantity is apart in the groups report', () => {
    const { st, walls, a } = make()
    st.setExcluded([a.id], true)
    const doc = quantitiesDoc(st.project as Project, 'test')
    expect(doc.groups.find(g => g.id === walls.id)).toMatchObject({ total: 4, pending: 0, excluded: 10 })
    expect(doc.lines.find(l => l.id === a.id)).toMatchObject({ counted: false, excluded: true })
    expect(doc.lines.find(l => l.id !== a.id)).not.toHaveProperty('excluded')
    const csv = quantitiesCsv(st.project as Project)
    expect(csv).toContain('Not in totals')
    const lines = grid(projectXlsx(st.project as Project, { ...REPORT_DEFAULTS, kind: 'lines' }), 'Measurements')
    expect(lines[3]).toContain('Status')
    expect(lines.find(r => r.includes(a.id))).toContain('Not in totals')
    const groups = grid(projectXlsx(st.project as Project, { ...REPORT_DEFAULTS, kind: 'groups', details: true }), 'Groups')
    expect(groups[3]).toContain('Not in totals')
    const walls4 = groups.find(r => r[0] === 'Walls')!
    expect(walls4[1]).toBe(4)
    expect(walls4[groups[3].indexOf('Not in totals')]).toBe(10)
  })

  it('merging areas keeps counted and excluded ones apart', () => {
    const st = new ProjectStore(emptyProject('m'))
    const d = st.addDrawing({ name: 'a.dxf', fileId: 'f', size: 1, insUnits: 6 })
    const g = st.addGroup('area', 'Floors')
    const sq = (x: number) => [{ x, y: 0 }, { x: x + 1, y: 0 }, { x: x + 1, y: 1 }, { x, y: 1 }]
    const a = st.addLine({ drawingId: d.id, layoutId: 'M', layoutName: 'Model', groupId: g.id, method: 'points', points: sq(0), rawValue: 1 })
    const b = st.addLine({ drawingId: d.id, layoutId: 'M', layoutName: 'Model', groupId: g.id, method: 'points', points: sq(1), rawValue: 1 })
    st.setExcluded([b.id], true)
    expect(st.mergeAreas([a.id, b.id])).toEqual({ refused: 'props' })
  })
})

describe('checks before export', () => {
  it('excluded measurements are a note, per drawing', () => {
    const { st, d, a } = make()
    st.setExcluded([a.id], true)
    const i = projectChecks(st.project as Project).find(x => x.kind === 'excluded')
    expect(i).toMatchObject({ severity: 'info', drawingId: d.id, lineIds: [a.id] })
  })

  it('measurements without a zone of a required category are a warning', () => {
    const { st, a, b } = make()
    const cat = st.addZoneCategory('Floor')
    const l1 = st.addZone(cat.id, 'L1')
    st.setLineZones([a.id], cat.id, l1)
    expect(projectChecks(st.project as Project).some(x => x.kind === 'missingZone')).toBe(false)
    st.setZoneCategoryRequired(cat.id, true)
    const i = projectChecks(st.project as Project).find(x => x.kind === 'missingZone')
    expect(i).toMatchObject({ severity: 'warning', categoryId: cat.id, lineIds: [b.id] })
  })

  it('a priced workbook: an item with a quantity and no rate is a warning; an unpriced one says nothing', () => {
    const { st, walls, row } = make()
    const other = st.addWorkbookRow({ code: '2', description: 'Plaster', groupIds: [walls.id] })
    expect(projectChecks(st.project as Project).some(x => x.kind === 'noRate')).toBe(false)
    st.updateWorkbookRow(row.id, { rate: '10' })
    const issues = projectChecks(st.project as Project)
    expect(issues.filter(x => x.kind === 'noRate').map(x => x.rowId)).toEqual([other.id])
    // the scale of the sheet was not checked either: a warning too; notes are not counted
    expect(issues.map(x => x.kind).sort()).toEqual(['noRate', 'scaleUnchecked'])
    expect(checkCounts(issues)).toEqual({ errors: 0, warnings: 2 })
  })
})

describe('the Excel report is a snapshot', () => {
  it('the measurements sheet has the project and the time on top, and the revision of each measurement', () => {
    const { st, d, a } = make()
    st.addRevision(d.id, { fileId: 'f2', name: 'a rev B.dxf', size: 1 }, { label: 'B' })
    st.acceptLines([a.id])
    const bytes = projectXlsx(st.project as Project, { ...REPORT_DEFAULTS, kind: 'lines' })
    const g = grid(bytes, 'Measurements')
    expect(g[0][0]).toBe('x')
    expect(String(g[1][0])).toMatch(/^Generated/)
    expect(g[3]).toContain('Revision')
    const rev = g[3].indexOf('Revision')
    expect(g.find(r => r.includes(a.id))![rev]).toBe('B')
  })
})

describe('review fixes', () => {
  it('a new order of the statuses or a dropped status is not an edit of each measurement; giving a status is', () => {
    const { st, a, b } = make()
    st.author = 'Ann'
    st.setLineStatus([b.id], 'checked')
    const stamped = (id: string) => st.project.lines.find(l => l.id === id)!.updatedBy
    expect(stamped(a.id)).toBeUndefined()
    expect(stamped(b.id)).toBe('Ann')
    st.author = 'Bob'
    const list = [...(st.project.statuses ?? [])]
    // "Checked" first: the measurement without a status keeps Draft, stored now — not changed by Bob
    expect(st.setStatuses([list[1], list[0], list[2]])).toBe(true)
    expect(st.project.lines.find(l => l.id === a.id)!.status).toBe('draft')
    expect(stamped(a.id)).toBeUndefined()
    // "Checked" dropped: its measurement gets the first status, still not an edit by Bob
    expect(st.setStatuses([list[0], list[2]])).toBe(true)
    expect(stamped(b.id)).toBe('Ann')
  })

  it('a copy of a measurement left out of the totals is left out too', () => {
    const { st, d, a } = make()
    st.setExcluded([a.id], true)
    const clip = makeClip(st.project as Project, [a.id], () => 1)!
    const r = st.pasteClip(clip, { drawingId: d.id, layoutId: 'M', layoutName: 'Model' }, { x: 5, y: 5 })
    expect(r.ids).toHaveLength(1)
    expect(st.project.lines.find(l => l.id === r.ids[0])!.excluded).toBe(true)
  })

  it('a copy of a group starts with the first status, as a paste does: it is not approved nor frozen', () => {
    const { st, walls, a } = make()
    st.setExcluded([a.id], true)
    st.setLineStatus([a.id], 'approved')
    const copy = st.duplicateGroup(walls.id, true)!
    const lines = st.linesOf(copy.id)
    expect(lines).toHaveLength(2)
    expect(lines.every(l => l.status === undefined)).toBe(true)
    // the copy keeps what makes its quantity, "not in totals" too
    expect(lines.filter(l => l.excluded)).toHaveLength(1)
    st.removeGroup(copy.id)
    expect(st.group(copy.id)).toBeUndefined()
  })

  it('a viewport scale that would change a frozen measurement is refused and changes nothing', () => {
    const st = new ProjectStore(emptyProject('v'))
    const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 10, insUnits: 4 })
    const g = st.addGroup('length')
    const vp = { id: 'V1', frame: { minX: 0, minY: 0, maxX: 200, maxY: 100 }, scale: 0.01 }
    st.syncViewportRegions(d.id, 'P1', 'M', [vp], { create: true, record: false })
    const l = st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'P1', layoutName: 'P1', method: 'points', points: [{ x: 10, y: 10 }, { x: 20, y: 10 }], rawValue: 10 })
    st.setLineStatus([l.id], 'approved')
    const before = st.project
    expect(() => st.syncViewportRegions(d.id, 'P1', 'M', [{ ...vp, scale: 0.02 }], { create: false, record: false })).toThrow(LockedError)
    expect(st.project).toBe(before)
  })
})
