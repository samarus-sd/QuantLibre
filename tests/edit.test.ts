import { describe, expect, it } from 'vitest'

import { editHandles, handleAt, minPoints } from '../src/app/edit'
import { emptyProject, ProjectStore } from '../src/core/project'

const sq = [
  { x: 0, y: 0 },
  { x: 1000, y: 0 },
  { x: 1000, y: 1000 },
  { x: 0, y: 1000 }
]

describe('editing the points of a measurement', () => {
  it('handles: every point, the middle of every side (area — the closing one too)', () => {
    const a = editHandles(sq, 'area')
    expect(a.vertices).toHaveLength(4)
    expect(a.mids.map(m => m.after)).toEqual([0, 1, 2, 3])
    expect(a.mids[3].p).toEqual({ x: 0, y: 500 })
    expect(editHandles(sq, 'length').mids).toHaveLength(3)
    expect(editHandles(sq, 'count').mids).toEqual([])
    const id = (p: { x: number; y: number }) => p
    expect(handleAt(a, { x: 1003, y: 2 }, id)).toEqual({ kind: 'vertex', index: 1 })
    expect(handleAt(a, { x: 500, y: 4 }, id)).toMatchObject({ kind: 'mid', after: 0 })
    expect(handleAt(a, { x: 300, y: 300 }, id)).toBeNull()
    expect([minPoints('area'), minPoints('length')]).toEqual([3, 2])
  })

  it('new points: value computed again, by object becomes by points, a flagged one waits for Accept; one undo step', () => {
    const st = new ProjectStore(emptyProject('t'))
    const d = st.addDrawing({ name: 'A.dwg', fileId: 'f1', size: 1 })
    const g = st.addGroup('area')
    const l = st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'm', layoutName: 'Model', method: 'object', points: sq, rawValue: 1e6, objects: [{ path: ['A1'], type: 'Polyline' }] })
    st.addRevision(d.id, { fileId: 'f2', name: 'A.dwg', size: 1 }, { label: 'B', reviews: [{ lineId: l.id, status: 'invalid', reason: 'modified' }] })
    const wider = sq.map(p => (p.x > 0 ? { ...p, x: 2000 } : p))
    const e = st.editLinePoints(l.id, wider)!
    expect(e.value).toBeCloseTo(2, 12) // 2000 × 1000 mm = 2 m²
    expect([e.method, e.objects, e.review, e.reviewReason]).toEqual(['points', undefined, 'pending', undefined])
    // too few points for an area: refused
    expect(st.editLinePoints(l.id, wider.slice(0, 2))).toBeUndefined()
    st.undo()
    expect(st.project.lines[0].value).toBeCloseTo(1, 12)
    expect(st.project.lines[0].review).toBe('invalid')
  })

  it('count: points move, the number stays', () => {
    const st = new ProjectStore(emptyProject('t'))
    const d = st.addDrawing({ name: 'A.dwg', fileId: 'f1', size: 1 })
    const g = st.addGroup('count')
    const l = st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'm', layoutName: 'Model', method: 'count', points: [{ x: 0, y: 0 }], rawValue: 1 })
    expect(st.editLinePoints(l.id, [{ x: 5, y: 5 }])!.value).toBe(1)
    expect(st.editLinePoints(l.id, [])).toBeUndefined()
    expect(st.editLinePoints(l.id, [{ x: 1, y: 1 }, { x: 2, y: 2 }])).toBeUndefined()
  })
})
