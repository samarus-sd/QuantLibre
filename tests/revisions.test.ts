import { describe, expect, it } from 'vitest'

import { projectFromJson, projectToJson } from '../src/core/exchange'
import { emptyProject, ProjectStore } from '../src/core/project'
import { changeBoxesOn, diffDigests, type DrawingDigest, LOW_HANDLE_MATCH, nextRevisionLabel, type ObjectDigest, renumberPath, reviewLines, sheetMap } from '../src/core/revisions'

const o = (h: string, hash: string, space = 'Model', box = { minX: 0, minY: 0, maxX: 1, maxY: 1 }): ObjectDigest => ({ h, type: 'Line', layer: '0', space, hash, box })
const box = (x: number, y: number, s = 1) => ({ minX: x, minY: y, maxX: x + s, maxY: y + s })

describe('comparing two versions by handle', () => {
  const prev: DrawingDigest = {
    objects: [o('A', '1'), o('B', '2', 'Model', box(10, 10)), o('C', '3', 'Model', box(50, 50)), o('D', '4', 'Sheet1', box(5, 5))],
    modelSheet: 'Model',
    viewports: [{ sheet: 'Sheet1', frame: { minX: 0, minY: 0, maxX: 100, maxY: 100 }, m: [0.5, 0, 0, 0.5, 0, 0] }],
    sheets: { Model: 'm1', Sheet1: 's1' }
  }
  const next: DrawingDigest = {
    modelSheet: 'Model',
    objects: [o('A', '1'), o('B', '2x', 'Model', box(10, 10)), o('D', '4', 'Sheet1', box(5, 5)), o('E', '5', 'Model', box(80, 80))],
    viewports: prev.viewports,
    sheets: { Model: 'm2', Sheet1: 's2' }
  }
  const diff = diffDigests(prev, next)

  it('added, deleted, changed; share of handles found again', () => {
    expect(diff.added.map(x => x.h)).toEqual(['E'])
    expect(diff.deleted.map(x => x.h)).toEqual(['C'])
    expect(diff.modified.map(x => x.after.h)).toEqual(['B'])
    expect(diff.handleMatch).toBe(0.75)
    expect(diff.handleMatch).toBeGreaterThan(LOW_HANDLE_MATCH)
  })

  it('a redefined block with the same objects: new handles are paired, not added + deleted', () => {
    const a: DrawingDigest = { ...prev, objects: [o('I', 'ins'), o('I/1', 'c1'), o('I/2', 'c2'), o('I/2/7', 'deep'), o('X', 'gone')] }
    const b: DrawingDigest = { ...prev, objects: [o('I', 'ins'), o('I/91', 'c1'), o('I/92', 'c2'), o('I/92/97', 'deep'), o('Y', 'new')] }
    const d = diffDigests(a, b)
    expect(d.renumbered).toEqual({ 'I/1': 'I/91', 'I/2': 'I/92', 'I/2/7': 'I/92/97' })
    expect(d.added.map(x => x.h)).toEqual(['Y'])
    expect(d.deleted.map(x => x.h)).toEqual(['X'])
    expect(d.handleMatch).toBe(0.8)
    // a measurement on the nested object keeps its object and its status
    const line = { id: 'l', layoutName: 'Model', method: 'length', points: [], objects: [{ path: ['I', '2', '7'], type: 'Line' }] } as unknown as Parameters<typeof reviewLines>[0][0]
    expect(reviewLines([line], d, b, () => 0)[0].status).toBe('ok')
    expect(renumberPath(['I', '2', '7'], d.renumbered)).toEqual(['I', '92', '97'])
  })

  it('model changes appear on a sheet through its viewports', () => {
    const boxes = changeBoxesOn('Sheet1', diff, next)
    // B (10..11 → 5..5.5), C (50..51 → 25..25.5), E (80..81 → 40..40.5) seen through the 0.5 viewport
    expect(boxes.map(b => b.minX).sort((a, b) => a - b)).toEqual([5, 5, 25, 40])
  })

  it('measurements: object gone / changed → invalid; changes in the area → check; sheet gone → invalid', () => {
    const line = (id: string, extra: object) => ({ id, groupId: 'g', drawingId: 'd', layoutId: 'm1', layoutName: 'Model', method: 'points' as const, points: [], value: 1, rawValue: 1, zones: {}, createdAt: '', ...extra })
    const lines = [
      line('byObjGone', { method: 'object', objects: [{ path: ['C'], type: 'Line' }] }),
      line('byObjChanged', { method: 'object', objects: [{ path: ['B', 'x1'], type: 'Line' }] }),
      line('insideBlockSame', { method: 'object', objects: [{ path: ['A', 'x9'], type: 'Line' }] }),
      line('byObjSame', { method: 'object', objects: [{ path: ['A'], type: 'Line' }] }),
      line('pointsHit', { points: [{ x: 79, y: 79 }, { x: 82, y: 79 }, { x: 82, y: 82 }] }),
      line('pointsMiss', { points: [{ x: 200, y: 200 }, { x: 210, y: 200 }, { x: 210, y: 210 }] }),
      line('lostSheet', { layoutName: 'Gone', points: [{ x: 0, y: 0 }] })
    ]
    const r = Object.fromEntries(reviewLines(lines, diff, next, () => 0).map(x => [x.lineId, `${x.status}${x.reason ? `:${x.reason}` : ''}`]))
    expect(r).toEqual({ byObjGone: 'invalid:deleted', byObjChanged: 'invalid:modified', insideBlockSame: 'ok', byObjSame: 'ok', pointsHit: 'check:area', pointsMiss: 'ok', lostSheet: 'invalid:sheet' })
    expect(sheetMap(prev, next)).toEqual({ m1: 'm2', s1: 's2' })
  })

  it('revision labels', () => {
    expect(nextRevisionLabel([])).toBe('A')
    expect(nextRevisionLabel(['A', 'B'])).toBe('C')
    expect(nextRevisionLabel(['A', 'Z'])).toBe('AA')
    expect(nextRevisionLabel(['AZ'])).toBe('BA')
  })
})

describe('project store: revisions', () => {
  it('a new revision becomes current; measurements move to it with their status; one undo step; saved and loaded', () => {
    const st = new ProjectStore(emptyProject('t'))
    const d = st.addDrawing({ name: 'A-101 rev A.dwg', fileId: 'f1', size: 10 })
    const g = st.addGroup('area')
    const l1 = st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'm1', layoutName: 'Model', method: 'points', points: [{ x: 0, y: 0 }], rawValue: 1 })
    const l2 = st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'm1', layoutName: 'Model', method: 'points', points: [{ x: 0, y: 0 }], rawValue: 1 })
    st.setScale(d.id, 'm1', 0.001, 'calibration')
    const steps = st.undoLabels().length
    const rev = st.addRevision(d.id, { fileId: 'f2', name: 'A-101 rev B.dwg', size: 11 }, { label: 'B', sheetMap: { m1: 'm2' }, reviews: [{ lineId: l1.id, status: 'check', reason: 'area' }, { lineId: l2.id, status: 'ok' }] })!
    const dd = st.drawing(d.id)!
    expect(dd.fileId).toBe('f2')
    expect(st.revisionsOf(dd).map(r => r.label)).toEqual(['A', 'B'])
    expect(st.currentRevision(dd).id).toBe(rev.id)
    const [a, b] = st.project.lines
    expect([a.layoutId, a.review, a.revisionId]).toEqual(['m2', 'check', rev.id])
    // untouched by the changes, it still has to be accepted
    expect([b.layoutId, b.review]).toEqual(['m2', 'pending'])
    expect(st.scaleOf(d.id, 'm2')?.metresPerUnit).toBe(0.001)
    expect(st.undoLabels().length).toBe(steps + 1)
    // not accepted: not in the total
    expect(st.total(g.id)).toBe(0)
    expect(st.pending(g.id).n).toBe(2)
    expect(st.acceptUntouched(d.id)).toBe(1)
    expect(st.total(g.id)).toBeCloseTo(st.project.lines[1].value, 12)
    expect(st.acceptLines([l1.id, l2.id])).toBe(1)
    const back = projectFromJson(projectToJson(st.project))
    expect(back.drawings[0].revisions?.map(r => r.fileId)).toEqual(['f1', 'f2'])
    expect(back.lines[0].origin?.layoutId).toBe('m1')
    st.undo()
    st.undo()
    st.undo()
    expect(st.drawing(d.id)!.fileId).toBe('f1')
    expect(st.project.lines[0].layoutId).toBe('m1')
  })
})

describe('accepting a revision', () => {
  it('restore: the measurement as before the revision, not accepted; invalid ones listed; the old revision keeps its geometry', () => {
    const st = new ProjectStore(emptyProject('t'))
    const d = st.addDrawing({ name: 'A.dwg', fileId: 'f1', size: 1 })
    const g = st.addGroup('length')
    const l = st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'm', layoutName: 'Model', method: 'object', points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }], rawValue: 1000, objects: [{ path: ['A1'], type: 'Line' }] })
    const rev = st.addRevision(d.id, { fileId: 'f2', name: 'A.dwg', size: 1 }, { label: 'B', reviews: [{ lineId: l.id, status: 'invalid', reason: 'deleted' }] })!
    expect(st.invalidLines(d.id).map(x => x.id)).toEqual([l.id])
    const origin = st.project.lines[0].origin!
    expect(origin.revisionId).toBe(`${d.id}:A`)
    expect(origin.points).toEqual([{ x: 0, y: 0 }, { x: 1000, y: 0 }])
    expect(st.project.lines[0].revisionId).toBe(rev.id)
    st.acceptLines([l.id])
    expect(st.project.lines[0].review).toBeUndefined()
    expect(st.restoreLines([l.id])).toBe(1)
    expect([st.project.lines[0].review, st.project.lines[0].reviewReason]).toEqual(['invalid', 'deleted'])
  })

  it('a release keeps the totals of that moment; not accepted measurements apart', () => {
    const st = new ProjectStore(emptyProject('t'))
    const d = st.addDrawing({ name: 'A.dwg', fileId: 'f1', size: 1 })
    const g = st.addGroup('count')
    st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'm', layoutName: 'Model', method: 'count', points: [{ x: 0, y: 0 }], rawValue: 1 })
    const r1 = st.addRelease('Tender')
    expect(r1.totals[0]).toMatchObject({ value: 1, pending: 0, kind: 'count' })
    st.addRevision(d.id, { fileId: 'f2', name: 'A.dwg', size: 1 }, { label: 'B' })
    const r2 = st.addRelease('Construction', 'IFC')
    expect(r2.totals[0]).toMatchObject({ value: 0, pending: 1 })
    const back = projectFromJson(projectToJson(st.project))
    expect(back.releases?.map(r => r.label)).toEqual(['Tender', 'Construction'])
    st.removeRelease(r1.id)
    expect(st.project.releases?.map(r => r.label)).toEqual(['Construction'])
  })
})
