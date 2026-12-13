// Revisions, second part: comparison by geometry (redrawn sheets, PDF pages), changes of an external reference in
// the drawings that show it, totals "A → B", approval statuses with locking.
import { describe, expect, it } from 'vitest'

import { projectFromJson, projectToJson, quantitiesCsv } from '../src/core/exchange'
import type { MeasureLine, Project } from '../src/core/model'
import { emptyProject, LockedError, ProjectStore } from '../src/core/project'
import { compareDigests, diffByGeometry, diffDigests, type DrawingDigest, insertsOfXref, type ObjectDigest, reviewByXref, reviewLines, xrefBaseName, xrefChangesIn } from '../src/core/revisions'
import { isLocked, statusesOf, statusOf, usesStatuses } from '../src/core/lineStatus'
import { compareTotals, defaultPair, totalsSources, totalsXlsx } from '../src/core/totalsReport'

const box = (x: number, y: number, s = 1) => ({ minX: x, minY: y, maxX: x + s, maxY: y + s })
const o = (h: string, hash: string, b = box(0, 0), space = 'Model', type = 'Line'): ObjectDigest => ({ h, type, layer: '0', space, hash, box: b })
const digest = (objects: ObjectDigest[], extra: Partial<DrawingDigest> = {}): DrawingDigest => ({ objects, modelSheet: 'Model', viewports: [], sheets: { Model: 'm' }, ...extra })

describe('comparing by geometry', () => {
  // the same sheet drawn again: every handle is new
  const prev = digest([o('A', 'a', box(0, 0)), o('B', 'b', box(10, 0)), o('C', 'c', box(20, 0)), o('D', 'd', box(30, 0)), o('E', 'e', box(40, 0)), o('F', 'f', box(100, 100))])
  const next = digest([o('1', 'a', box(0, 0)), o('2', 'b', box(10, 0)), o('3', 'c', box(20, 0)), o('4', 'd', box(30, 0)), o('5', 'e2', box(40.1, 0)), o('6', 'g', box(200, 200))])

  it('finds objects again by content and place, pairs the rest as changed, renumbers keys', () => {
    const d = diffByGeometry(prev, next)
    expect(d.method).toBe('geometry')
    expect(d.handleMatch).toBeCloseTo(4 / 6)
    expect(d.renumbered).toMatchObject({ A: '1', B: '2', C: '3', D: '4', E: '5' })
    expect(d.modified.map(m => [m.before.h, m.after.h])).toEqual([['E', '5']])
    expect(d.deleted.map(x => x.h)).toEqual(['F'])
    expect(d.added.map(x => x.h)).toEqual(['6'])
  })

  it('is used when few handles are found again, and only when it explains more', () => {
    // redrawn with slightly other coordinates: no handle, no hash in common, the same places
    const a = digest([o('A', 'a', box(0, 0)), o('B', 'b', box(10, 0)), o('C', 'c', box(20, 0)), o('D', 'd', box(30, 0))])
    const b = digest([o('1', 'a1', box(0, 0.01)), o('2', 'b1', box(10, 0.01)), o('3', 'c1', box(20, 0.01)), o('4', 'd', box(30, 0))])
    expect(diffDigests(a, b).handleMatch).toBe(0.25)
    const d = compareDigests(a, b)
    expect(d.method).toBe('geometry')
    expect(d.modified).toHaveLength(3)
    expect(d.added.length + d.deleted.length).toBe(0)
    // handles kept: the comparison by handle stays
    expect(compareDigests(a, a).method).toBeUndefined()
  })

  it('a moved copy is not the same object; duplicates are paired once each', () => {
    const a = digest([o('A', 'x', box(0, 0)), o('B', 'x', box(0, 0))])
    const b = digest([o('1', 'x', box(0, 0)), o('2', 'x', box(500, 500))])
    const d = diffByGeometry(a, b)
    expect(d.handleMatch).toBe(0.5)
    expect(d.added.map(x => x.h)).toEqual(['2'])
    expect(d.deleted.map(x => x.h)).toEqual(['B'])
  })

  it('PDF pages: measurements by object are judged by their area', () => {
    const d = diffByGeometry(digest([o('page-1:A', 'a', box(0, 0), 'Page 1')], { sheets: { 'Page 1': 'page-1' } }), digest([o('page-1:Z', 'z', box(50, 50), 'Page 1')], { sheets: { 'Page 1': 'page-1' } }))
    const line = { id: 'l', layoutName: 'Page 1', method: 'object', points: [{ x: 49, y: 49 }, { x: 52, y: 52 }], objects: [{ path: ['page-1:A'], type: 'Line' }] } as unknown as MeasureLine
    const n = digest([o('page-1:Z', 'z', box(50, 50), 'Page 1')], { sheets: { 'Page 1': 'page-1' } })
    expect(reviewLines([line], d, n, () => 0, { byArea: true })[0]).toMatchObject({ status: 'check', reason: 'area' })
    expect(reviewLines([line], d, n, () => 0)[0]).toMatchObject({ status: 'invalid', reason: 'deleted' })
  })
})

describe('a new revision of an external reference', () => {
  // the reference: one object changed at (10,10) in its model space
  const xPrev = digest([o('K', 'k', box(10, 10, 2))])
  const xNext = digest([o('K', 'k2', box(10, 10, 2))])
  const diff = diffDigests(xPrev, xNext)
  // the host inserts it moved by (100, 0) in model space; a paper sheet shows the model at 1:2
  const host = digest([], {
    sheets: { Model: 'm', A1: 'a1' },
    xrefInserts: [{ name: 'Base-Plan', path: '..\\XREF\\Base-Plan.dwg', space: 'Model', m: [1, 0, 0, 1, 100, 0] }],
    viewports: [{ sheet: 'A1', frame: { minX: 0, minY: 0, maxX: 500, maxY: 500 }, m: [0.5, 0, 0, 0.5, 0, 0] }]
  })

  it('names a file as a reference does', () => {
    expect(xrefBaseName('..\\XREF\\Base-Plan.DWG')).toBe('base-plan')
    expect(xrefBaseName('base-plan.dxf')).toBe('base-plan')
  })

  it('maps the changes through the insert and the viewports', () => {
    const ch = xrefChangesIn(host, 'Base-Plan.dwg', diff, xPrev, xNext)
    expect(ch.get('Model')?.[0]).toEqual({ minX: 110, minY: 10, maxX: 112, maxY: 12 })
    expect(ch.get('A1')?.[0]).toEqual({ minX: 55, minY: 5, maxX: 56, maxY: 6 })
    expect(xrefChangesIn(host, 'Other.dwg', diff, xPrev, xNext).size).toBe(0)
  })

  it('flags the measurements over the changes for checking, and marks them in the project', () => {
    const ch = xrefChangesIn(host, 'Base-Plan.dwg', diff, xPrev, xNext)
    const st = new ProjectStore(emptyProject('X'))
    const g = st.addGroup('area', 'Floors')
    const ref = st.addDrawing({ name: 'Base-Plan.dwg', fileId: 'a'.repeat(64), size: 1, insUnits: 6 })
    const h = st.addDrawing({ name: 'Host.dwg', fileId: 'b'.repeat(64), size: 1, insUnits: 6 })
    const sq = (x: number, y: number) => [{ x, y }, { x: x + 4, y }, { x: x + 4, y: y + 4 }, { x, y: y + 4 }]
    const hit = st.addLine({ groupId: g.id, drawingId: h.id, layoutId: 'm', layoutName: 'Model', points: sq(109, 9), rawValue: 16, method: 'points' })
    const onSheet = st.addLine({ groupId: g.id, drawingId: h.id, layoutId: 'a1', layoutName: 'A1', points: sq(54, 4), rawValue: 16, method: 'points' })
    const away = st.addLine({ groupId: g.id, drawingId: h.id, layoutId: 'm', layoutName: 'Model', points: sq(300, 300), rawValue: 16, method: 'points' })
    const reviews = reviewByXref(st.project.lines.filter(l => l.drawingId === h.id), ch, () => 0)
    expect(reviews.map(r => r.lineId).sort()).toEqual([hit.id, onSheet.id].sort())
    st.addRevision(ref.id, { fileId: 'c'.repeat(64), name: 'Base-Plan.dwg', size: 1 }, { label: 'B', xrefReviews: reviews })
    const line = (id: string) => st.project.lines.find(l => l.id === id)!
    expect(line(hit.id)).toMatchObject({ review: 'check', reviewReason: 'xref' })
    expect(line(away.id).review).toBeUndefined()
    // pending measurements are not in the totals
    expect(st.groupTotals().find(x => x.groupId === g.id)).toMatchObject({ value: 16, pending: 32 })
    // one undo step takes the revision and the flags back
    st.undo()
    expect(line(hit.id).review).toBeUndefined()
    // what the drawing gave before its revision is kept, and the format keeps the reason
    st.redo()
    const back = projectFromJson(projectToJson(st.project as Project))
    expect(back.lines.find(l => l.id === hit.id)?.reviewReason).toBe('xref')
  })
})

describe('totals A → B', () => {
  const make = () => {
    const st = new ProjectStore(emptyProject('T'))
    const g = st.addGroup('length', 'Walls')
    const g2 = st.addGroup('count', 'Doors')
    const d = st.addDrawing({ name: 'A.dwg', fileId: 'a'.repeat(64), size: 1, insUnits: 6 })
    const add = (group: string, v: number) => st.addLine({ groupId: group, drawingId: d.id, layoutId: 'm', layoutName: 'Model', points: [{ x: 0, y: 0 }, { x: v, y: 0 }], rawValue: v, method: 'points' })
    return { st, g, g2, d, add }
  }

  it('compares group by group, skips groups empty on both sides, keeps groups that are gone', () => {
    const rows = compareTotals(
      [
        { groupId: 'a', name: 'A', kind: 'length', value: 10, pending: 0 },
        { groupId: 'gone', name: 'Gone', kind: 'area', value: 5, pending: 0 },
        { groupId: 'zero', name: 'Zero', kind: 'area', value: 0, pending: 0 }
      ],
      [
        { groupId: 'a', name: 'A', kind: 'length', value: 12.5, pending: 1 },
        { groupId: 'new', name: 'New', kind: 'count', value: 3, pending: 0 },
        { groupId: 'zero', name: 'Zero', kind: 'area', value: 0, pending: 0 }
      ]
    )
    expect(rows.map(r => [r.groupId, r.from, r.to, r.diff])).toEqual([
      ['a', 10, 12.5, 2.5],
      ['new', undefined, 3, 3],
      ['gone', 5, undefined, -5]
    ])
    expect(rows[0].share).toBe(0.25)
    expect(rows[0].toPending).toBe(1)
  })

  it('a release and now; the revisions of a drawing as they were', () => {
    const { st, g, d, add } = make()
    add(g.id, 10)
    st.addRelease('R1')
    const five = add(g.id, 5)
    // revision B: what the drawing gave before it is kept on it
    st.addRevision(d.id, { fileId: 'b'.repeat(64), name: 'A.dwg', size: 1 }, { label: 'B' })
    st.acceptUntouched(d.id)
    st.removeLines([five.id])
    const now = (id?: string) => (id ? st.drawingTotals(id) : st.groupTotals())
    const sources = totalsSources(st.project, now)
    expect(sources.map(s => s.key)).toEqual(['now', `release:${st.project.releases![0].id}`, ...st.revisionsOf(st.drawing(d.id)!).map(r => `rev:${d.id}:${r.id}`).reverse()])
    const [from, to] = defaultPair(sources, d.id)!
    expect(from.totals.find(x => x.groupId === g.id)?.value).toBe(15)
    expect(to.totals.find(x => x.groupId === g.id)?.value).toBe(10)
    // without a drawing: the last release and now
    const [a, b] = defaultPair(sources)!
    expect(compareTotals(a.totals, b.totals)[0].diff).toBe(0)
    expect(totalsXlsx(a.label, b.label, compareTotals(a.totals, b.totals), 'x').byteLength).toBeGreaterThan(1000)
  })

  it('nothing to compare without a release or a revision', () => {
    const { st } = make()
    expect(defaultPair(totalsSources(st.project, () => st.groupTotals()))).toBeUndefined()
  })
})

describe('approval statuses', () => {
  const make = () => {
    const st = new ProjectStore(emptyProject('S'))
    const g = st.addGroup('length', 'Walls')
    const d = st.addDrawing({ name: 'A.dwg', fileId: 'a'.repeat(64), size: 1, insUnits: 6 })
    const l = st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'm', layoutName: 'Model', points: [{ x: 0, y: 0 }, { x: 5, y: 0 }], rawValue: 5, method: 'points' })
    return { st, g, d, l }
  }

  it('draft, checked, approved by default; the first is not stored on a measurement', () => {
    const { st, l } = make()
    expect(statusesOf(st.project).map(s => s.id)).toEqual(['draft', 'checked', 'approved'])
    expect(statusOf(st.project, l).id).toBe('draft')
    expect(usesStatuses(st.project)).toBe(false)
    st.setLineStatus([l.id], 'checked')
    expect(st.project.lines[0].status).toBe('checked')
    st.setLineStatus([l.id], 'draft')
    expect(st.project.lines[0].status).toBeUndefined()
  })

  it('an approved measurement is frozen: its quantity cannot change, its note and status can', () => {
    const { st, l } = make()
    st.setLineStatus([l.id], 'approved')
    expect(isLocked(st.project, st.project.lines[0])).toBe(true)
    expect(() => st.editLinePoints(l.id, [{ x: 0, y: 0 }, { x: 9, y: 0 }])).toThrow(LockedError)
    expect(() => st.removeLines([l.id])).toThrow(LockedError)
    expect(st.project.lines[0].value).toBe(5)
    st.setLineNote(l.id, 'seen on site')
    expect(st.project.lines[0].note).toBe('seen on site')
    st.setLineStatus([l.id], 'checked')
    st.editLinePoints(l.id, [{ x: 0, y: 0 }, { x: 9, y: 0 }])
    expect(st.project.lines[0].points[1].x).toBe(9)
  })

  it('a new revision starts the check again for the measurements it touches', () => {
    const { st, d, l } = make()
    st.setLineStatus([l.id], 'approved')
    st.addRevision(d.id, { fileId: 'b'.repeat(64), name: 'A.dwg', size: 1 }, { label: 'B', reviews: [{ lineId: l.id, status: 'check', reason: 'area' }] })
    expect(st.project.lines[0]).toMatchObject({ review: 'check' })
    expect(st.project.lines[0].status).toBeUndefined()
  })

  it('own statuses: renamed, removed (its measurements back to the first), checked when read', () => {
    const { st, l } = make()
    st.setStatuses([...statusesOf(st.project), { id: 'priced', name: 'Priced', color: '#aa5500', locks: true }])
    st.setLineStatus([l.id], 'priced')
    expect(isLocked(st.project, st.project.lines[0])).toBe(true)
    st.setStatuses(statusesOf(st.project).filter(s => s.id !== 'priced'))
    expect(st.project.lines[0].status).toBeUndefined()
    const json = JSON.parse(projectToJson(st.project as Project))
    json.statuses = [{ id: 'x', name: 'X', color: '#123456', locks: true }]
    json.lines[0].status = 'nope'
    const back = projectFromJson(JSON.stringify(json))
    // the first status never freezes; an unknown status is the first
    expect(back.statuses![0].locks).toBeUndefined()
    expect(back.lines[0].status).toBeUndefined()
  })

  it('the CSV export has the approval status', () => {
    const { st, l } = make()
    st.setLineStatus([l.id], 'checked')
    const csv = quantitiesCsv(st.project as Project)
    expect(csv.split('\n')[0]).toContain('Approval')
    expect(csv).toContain('Checked')
  })
})

describe('stage D review fixes', () => {
  const make = () => {
    const st = new ProjectStore(emptyProject('F'))
    const g = st.addGroup('length', 'Walls')
    const d = st.addDrawing({ name: 'A.dwg', fileId: 'a'.repeat(64), size: 1, insUnits: 6 })
    const l = st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'm', layoutName: 'Model', points: [{ x: 0, y: 0 }, { x: 5, y: 0 }], rawValue: 5, method: 'points' })
    return { st, g, d, l }
  }

  it('reordering the statuses keeps every measurement in its status', () => {
    const { st, g, d, l } = make()
    const l2 = st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'm', layoutName: 'Model', points: [{ x: 0, y: 0 }, { x: 2, y: 0 }], rawValue: 2, method: 'points' })
    st.setLineStatus([l2.id], 'checked')
    const [draft, checked, approved] = statusesOf(st.project)
    st.setStatuses([checked, draft, approved])
    const line = (id: string) => st.project.lines.find(x => x.id === id)!
    expect(statusOf(st.project, line(l.id)).id).toBe('draft')
    expect(statusOf(st.project, line(l2.id)).id).toBe('checked')
    // the first status is still not stored
    expect(line(l2.id).status).toBeUndefined()
  })

  it('a frozen quantity cannot change through the scale or a multiplier of its sheet either', () => {
    const { st, d, l } = make()
    st.setLineStatus([l.id], 'approved')
    expect(() => st.setScale(d.id, 'm', 0.5, 'manual')).toThrow(LockedError)
    expect(() => st.setDrawingMultiplier(d.id, 2)).toThrow(LockedError)
    expect(() => st.setDrawingMultiplier(d.id, 2, 'm')).toThrow(LockedError)
    expect(st.project.lines[0].value).toBe(5)
    // with another status it can
    st.setLineStatus([l.id], 'checked')
    st.setScale(d.id, 'm', 0.5, 'manual')
    expect(st.project.lines[0].value).toBe(2.5)
  })

  it('a revision that resets the status is not an edit by the user', () => {
    const { st, d, l } = make()
    st.author = 'Ann'
    st.setLineStatus([l.id], 'approved')
    const stamped = st.project.lines[0].updatedBy
    st.author = 'Bob'
    st.addRevision(d.id, { fileId: 'b'.repeat(64), name: 'A.dwg', size: 1 }, { label: 'B', reviews: [{ lineId: l.id, status: 'check', reason: 'area' }] })
    expect(st.project.lines[0].status).toBeUndefined()
    expect(st.project.lines[0].updatedBy).toBe(stamped)
  })

  it('a revision of a drawing without measurements is still a moment to compare; pairs stay within one drawing', () => {
    const st = new ProjectStore(emptyProject('E'))
    const g = st.addGroup('length', 'Walls')
    const a = st.addDrawing({ name: 'A.dwg', fileId: 'a'.repeat(64), size: 1, insUnits: 6 })
    const b = st.addDrawing({ name: 'B.dwg', fileId: 'c'.repeat(64), size: 1, insUnits: 6 })
    st.addRevision(a.id, { fileId: 'b'.repeat(64), name: 'A.dwg', size: 1 }, { label: 'B' })
    expect(st.drawing(a.id)!.revisions!.at(-1)!.before).toEqual([])
    st.addLine({ groupId: g.id, drawingId: a.id, layoutId: 'm', layoutName: 'Model', points: [{ x: 0, y: 0 }, { x: 3, y: 0 }], rawValue: 3, method: 'points' })
    const sources = totalsSources(st.project, id => (id ? st.drawingTotals(id) : st.groupTotals()))
    // B has no revisions: the pair is A's revisions, not "nothing to compare"
    const pair = defaultPair(sources, b.id)!
    expect(pair.map(s => s.drawingId)).toEqual([a.id, a.id])
    // nothing measured before the revision, the measurement now (its drawing's units are read again on opening)
    const row = compareTotals(pair[0].totals, pair[1].totals)[0]
    expect(row.from).toBeUndefined()
    expect(row.to).toBeGreaterThan(0)
  })

  it('PDF pages that were not compared: their measurements are to be checked', () => {
    const n = digest([], { sheets: { 'Page 1': 'page-1', 'Page 2': 'page-2' }, comparedSheets: ['page-1'] })
    const line = (id: string, layoutId: string, layoutName: string) => ({ id, layoutId, layoutName, method: 'points', points: [{ x: 0, y: 0 }] }) as unknown as MeasureLine
    const r = reviewLines([line('a', 'page-1', 'Page 1'), line('b', 'page-2', 'Page 2')], diffByGeometry(n, n), n, () => 0, { byArea: true, compared: ['page-1'] })
    expect(r.map(x => [x.lineId, x.status, x.reason])).toEqual([
      ['a', 'ok', undefined],
      ['b', 'check', 'notCompared']
    ])
  })

  it('a reference inside a reference: its changes reach the drawing that inserts the outer one', () => {
    // C changed at (10,10); B inserts C moved by (100,0); A inserts B moved by (0,1000)
    const cPrev = digest([o('K', 'k', box(10, 10, 2))])
    const cNext = digest([o('K', 'k2', box(10, 10, 2))])
    const b = digest([], { xrefInserts: [{ name: 'C', space: 'Model', m: [1, 0, 0, 1, 100, 0] }] })
    const a = digest([], { xrefInserts: [{ name: 'B', space: 'Model', m: [1, 0, 0, 1, 0, 1000] }] })
    expect(insertsOfXref(a, 'C.dwg')).toEqual([])
    const ins = insertsOfXref(a, 'C.dwg', x => (x.name === 'B' ? b : undefined))
    expect(ins).toHaveLength(1)
    const ch = xrefChangesIn(a, 'C.dwg', diffDigests(cPrev, cNext), cPrev, cNext, ins)
    expect(ch.get('Model')?.[0]).toEqual({ minX: 110, minY: 1010, maxX: 112, maxY: 1012 })
    // a cycle is not followed forever
    const loop = digest([], { xrefInserts: [{ name: 'B', space: 'Model', m: [1, 0, 0, 1, 0, 0] }] })
    expect(insertsOfXref(loop, 'C.dwg', () => loop)).toEqual([])
  })
})
