import { describe, expect, it } from 'vitest'

import { projectFromJson, projectToJson } from '../src/core/exchange'
import { emptyProject, ProjectStore } from '../src/core/project'

function withLines() {
  const st = new ProjectStore(emptyProject('t'))
  const d = st.addDrawing({ name: 'A.dwg', fileId: 'h', size: 1 })
  const a1 = st.addGroup('area')
  const a2 = st.addGroup('area')
  const c1 = st.addGroup('count')
  const line = (groupId: string) => st.addLine({ groupId, drawingId: d.id, layoutId: 'L', layoutName: 'Model', method: 'points', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], rawValue: 1 })
  return { st, d, a1, a2, c1, l1: line(a1.id), l2: line(a1.id), l3: line(c1.id) }
}

describe('moving measurements, bulk steps, saved views', () => {
  it('measurements move only to a group of the same kind', () => {
    const { st, a2, l1, l2, l3 } = withLines()
    expect(st.moveLines([l1.id, l2.id, l3.id], a2.id)).toBe(2)
    expect(st.linesOf(a2.id).map(l => l.id)).toEqual([l1.id, l2.id])
    expect(st.project.lines.find(l => l.id === l3.id)!.groupId).not.toBe(a2.id)
    st.undo()
    expect(st.linesOf(a2.id)).toHaveLength(0)
  })

  it('a batch of commands is one undo step with one history line', () => {
    const { st, a1, a2, c1 } = withLines()
    const steps = st.undoLabels().length
    const hist = st.project.history.length
    st.batch('bulk', () => {
      st.removeGroup(a1.id)
      st.removeGroup(c1.id)
    })
    expect(st.project.groups.map(g => g.id)).toEqual([a2.id])
    expect(st.undoLabels().length).toBe(steps + 1)
    expect(st.project.history.length).toBe(hist + 1)
    st.undo()
    expect(st.project.groups).toHaveLength(3)
    expect(st.project.lines).toHaveLength(3)
  })

  it('a failing batch leaves the project as it was', () => {
    const { st, a1 } = withLines()
    const before = st.project
    expect(() =>
      st.batch('bad', () => {
        st.removeGroup(a1.id)
        throw new Error('stop')
      })
    ).toThrow('stop')
    expect(st.project).toBe(before)
  })

  it('saved views: kept in the project file, dropped with their drawing, a bad box is rejected', () => {
    const { st, d } = withLines()
    const v = st.addView({ name: 'Kitchen', drawingId: d.id, layoutId: 'L', box: { minX: 0, minY: 0, maxX: 10, maxY: 5 }, hiddenLayers: ['A-TEXT'] })
    const back = projectFromJson(projectToJson(st.project))
    expect(back.views).toEqual([v])
    st.renameView(v.id, 'Kitchen 2')
    expect(st.project.views![0].name).toBe('Kitchen 2')
    st.removeDrawing(d.id)
    expect(st.project.views).toEqual([])
    const raw = JSON.parse(projectToJson(back))
    raw.views[0].box.maxX = -1
    expect(() => projectFromJson(JSON.stringify(raw))).toThrow()
  })
})
