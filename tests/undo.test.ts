import { describe, expect, it } from 'vitest'

import type { Project } from '../src/core/model'
import { emptyProject, ProjectStore } from '../src/core/project'

/** A project with `n` measurement lines (6 points each) on one drawing. */
function bigStore(n: number): ProjectStore {
  const st = new ProjectStore(emptyProject('big'))
  const d = st.addDrawing({ name: 'A.dwg', fileId: 'h', size: 1 })
  const g = st.addGroup('area')
  st.apply('seed', p => {
    for (let i = 0; i < n; i++)
      p.lines.push({
        id: `l${i}`,
        groupId: g.id,
        drawingId: d.id,
        layoutId: 'L',
        layoutName: 'Model',
        method: 'points',
        points: Array.from({ length: 6 }, (_, k) => ({ x: i + k, y: k })),
        value: 1,
        rawValue: 1,
        zones: {},
        createdAt: ''
      })
  })
  return st
}

describe('undo on patches', () => {
  it('a step keeps only its change, not a copy of the project', () => {
    const st = bigStore(5000)
    const g = st.project.groups[0]
    st.addLine({ groupId: g.id, drawingId: st.project.drawings[0].id, layoutId: 'L', layoutName: 'Model', method: 'count', points: [{ x: 1, y: 2 }], rawValue: 1 })
    const step = st.undoLog().undo.at(-1)!
    expect(JSON.stringify(step).length).toBeLessThan(2000) // the whole project is ~3.6 MB
    st.undo()
    expect(st.project.lines).toHaveLength(5000)
  })

  it('deleting one line of 5 000 keeps one line in the step, not the list', () => {
    const st = bigStore(5000)
    st.removeLines([st.project.lines[10].id])
    expect(JSON.stringify(st.undoLog().undo.at(-1)).length).toBeLessThan(2000)
    st.undo()
    expect(st.project.lines[10].id).toBe('l10')
  })

  it('unchanged parts are shared between states (structural sharing)', () => {
    const st = bigStore(100)
    const before = st.project
    st.addGroup('length')
    expect(st.project.lines).toBe(before.lines)
    expect(st.project.drawings).toBe(before.drawings)
  })

  it('the history log and the change time are not undone; undo / redo are logged', () => {
    const st = new ProjectStore(emptyProject('t'))
    st.addGroup('area')
    const n = st.project.history.length
    st.undo()
    expect(st.project.groups).toHaveLength(0)
    expect(st.project.history.length).toBe(n + 1)
    st.redo()
    expect(st.project.groups).toHaveLength(1)
    expect(st.project.history.length).toBe(n + 2)
  })

  it('a change that alters nothing makes no undo step', () => {
    const st = new ProjectStore(emptyProject('t'))
    const g = st.addGroup('area')
    st.updateGroup(g.id, { color: g.color })
    expect(st.undoLabels()).toHaveLength(1)
  })

  it('the history survives a reload when saved with the same project state', () => {
    const st = new ProjectStore(emptyProject('t'))
    st.addGroup('area')
    st.addGroup('count')
    st.undo()
    const saved = structuredClone({ p: st.project as Project, log: st.undoLog() })
    const again = new ProjectStore()
    again.load(saved.p, saved.log)
    expect(again.undoLabels()).toHaveLength(1)
    expect(again.redoLabels()).toHaveLength(1)
    again.redo()
    expect(again.project.groups.map(g => g.kind)).toEqual(['area', 'count'])
    again.undoSteps(2)
    expect(again.project.groups).toHaveLength(0)
  })

  it('a history saved with another state of the project is dropped', () => {
    const st = new ProjectStore(emptyProject('t'))
    st.addGroup('area')
    const log = st.undoLog()
    st.addGroup('length') // the project moved on, the log did not
    const again = new ProjectStore()
    again.load(structuredClone(st.project as Project), log)
    expect(again.canUndo).toBe(false)
  })

  it('a failed change leaves the state and the history as they were', () => {
    const st = new ProjectStore(emptyProject('t'))
    st.addGroup('area')
    const before = st.project
    expect(() =>
      st.apply('boom', p => {
        p.groups.length = 0
        throw new Error('boom')
      })
    ).toThrow('boom')
    expect(st.project).toBe(before)
    expect(st.undoLabels()).toHaveLength(1)
  })
})
