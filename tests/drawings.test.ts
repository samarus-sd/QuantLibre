import { describe, expect, it } from 'vitest'

import { projectFromJson, projectToJson, quantitiesCsv } from '../src/core/exchange'
import { drawingTitle } from '../src/core/names'
import { emptyProject, ProjectStore } from '../src/core/project'
import { folderPathText } from '../src/core/tree'

const file = (name: string, fileId: string) => ({ name, fileId, size: 10 })

describe('drawings: duplicates, short names, files found again', () => {
  it('the same content is never added twice, also inside one batch', () => {
    const st = new ProjectStore(emptyProject('t'))
    const [a, b, c] = st.addDrawings([file('A.dwg', 'h1'), file('A copy.dwg', 'h1'), file('B.dwg', 'h2')])
    expect(a.id).toBe(b.id)
    expect(st.project.drawings).toHaveLength(2)
    expect(st.addDrawing(file('again.dwg', 'h2')).id).toBe(c.id)
    expect(st.drawingsByName('a.DWG').map(d => d.id)).toEqual([a.id])
  })

  it('one batch is one undo step', () => {
    const st = new ProjectStore(emptyProject('t'))
    st.addDrawings([file('A.dwg', 'h1'), file('B.dwg', 'h2')])
    expect(st.undoLabels()).toHaveLength(1)
    st.undo()
    expect(st.project.drawings).toHaveLength(0)
  })

  it('xref files go into a sub-folder of the host drawing folder, reused next time', () => {
    const st = new ProjectStore(emptyProject('t'))
    const arch = st.addFolder('drawing', 'ARCH')
    st.addDrawings([file('BORDER.dwg', 'x1')], { folderId: arch.id, subfolder: 'xref' })
    st.addDrawings([file('SHELL.dwg', 'x2')], { folderId: arch.id, subfolder: 'xref' })
    const xs = st.project.drawings.map(d => folderPathText(st.project.drawingFolders, d.folderId))
    expect(xs).toEqual(['ARCH \\ xref', 'ARCH \\ xref'])
    expect(st.project.drawingFolders).toHaveLength(2)
  })

  it('short name: shown instead of the file name, cleared when equal to it, kept in export and CSV', () => {
    const st = new ProjectStore(emptyProject('t'))
    const d = st.addDrawing(file('P100-AR-106-FLOOR FINISHES.dwg', 'h1'))
    st.setDrawingTitle(d.id, '  AR-106 ')
    expect(drawingTitle(st.drawing(d.id)!)).toBe('AR-106')
    const g = st.addGroup('count')
    st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'L', layoutName: 'Model', method: 'count', points: [{ x: 0, y: 0 }], rawValue: 1 })
    expect(quantitiesCsv(st.project)).toContain(';AR-106;')
    expect(projectFromJson(projectToJson(st.project)).drawings[0].title).toBe('AR-106')
    st.setDrawingTitle(d.id, 'P100-AR-106-FLOOR FINISHES.dwg')
    expect(st.drawing(d.id)!.title).toBeUndefined()
  })

  it('a file found again: the same content is attached, another content is refused (it is a new revision)', () => {
    const st = new ProjectStore(emptyProject('t'))
    const old = emptyProject('t')
    old.drawings.push({ id: 'd1', name: 'A.dwg', relPath: 'ARCH/A.dwg', fileId: '', size: 1, addedAt: old.createdAt })
    st.load(old)
    const d = st.project.drawings[0]
    expect(st.attachCopy(d.id, 'h1', 5)).toBe(true) // never had a content: attached
    expect(st.drawing(d.id)!.relPath).toBeUndefined()
    expect(st.attachCopy(d.id, 'h1', 5)).toBe(true) // the same content again
    expect(st.attachCopy(d.id, 'h2', 6)).toBe(false) // another content: not swapped silently
    expect(st.drawing(d.id)!.fileId).toBe('h1')
    expect(st.project.history.at(-1)!.action).toContain('A.dwg')
  })

  it('undo / redo several steps from the history menu', () => {
    const st = new ProjectStore(emptyProject('t'))
    st.addGroup('area')
    st.addGroup('length')
    st.addGroup('count')
    expect(st.undoLabels()[0]).toContain('Count')
    expect(st.undoSteps(2)).toBe(2)
    expect(st.project.groups).toHaveLength(1)
    expect(st.redoLabels()).toHaveLength(2)
    expect(st.redoSteps(5)).toBe(2)
    expect(st.project.groups).toHaveLength(3)
  })
})
