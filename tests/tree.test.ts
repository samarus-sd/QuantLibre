import { describe, expect, it } from 'vitest'

import { projectFromJson, projectToJson, quantitiesCsv } from '../src/core/exchange'
import type { Folder } from '../src/core/model'
import { emptyProject, ProjectStore } from '../src/core/project'
import { buildTree, folderPathText, sanitizeFolders, splitFolderPath, subtreeIds, wouldCycle } from '../src/core/tree'

const f = (id: string, parentId?: string, name = id): Folder => ({ id, name, parentId, createdAt: '' })

describe('folder trees', () => {
  it('builds a tree: folders by name first, then items; unknown parents go to the root', () => {
    const folders = [f('b'), f('a'), f('a1', 'a')]
    const items = [{ id: 'x', p: 'a1' }, { id: 'y' }, { id: 'z', p: 'gone' }]
    const t = buildTree(folders, items, i => (i as { p?: string }).p)
    expect(t.map(n => n.folder?.id ?? n.item?.id)).toEqual(['a', 'b', 'y', 'z'])
    expect(t[0].children[0].folder?.id).toBe('a1')
    expect(t[0].children[0].children[0].item?.id).toBe('x')
  })

  it('subtree, path text, cycles', () => {
    const fs = [f('a'), f('b', 'a'), f('c', 'b'), f('d')]
    expect([...subtreeIds(fs, 'a')].sort()).toEqual(['a', 'b', 'c'])
    expect(folderPathText(fs, 'c')).toBe('a \\ b \\ c')
    expect(wouldCycle(fs, 'a', 'c')).toBe(true)
    expect(wouldCycle(fs, 'c', 'a')).toBe(false)
    expect(wouldCycle(fs, 'a', undefined)).toBe(false)
  })

  it('untrusted folders: duplicates, unknown parents and cycles are repaired', () => {
    const fixed = sanitizeFolders([f('a', 'c'), f('b', 'a'), f('c', 'b'), f('a'), f('s', 's'), f('o', 'nowhere')])
    expect(fixed.map(x => x.id)).toEqual(['a', 'b', 'c', 's', 'o'])
    expect(fixed.find(x => x.id === 's')!.parentId).toBeUndefined()
    expect(fixed.find(x => x.id === 'o')!.parentId).toBeUndefined()
    // every folder reaches the root
    for (const x of fixed) expect(folderPathText(fixed, x.id).split(' \\ ').length).toBeLessThanOrEqual(3)
  })

  it('"A\\B" creates sub-folders', () => {
    expect(splitFolderPath(' Addendum \\ MEP / FCU ')).toEqual(['Addendum', 'MEP', 'FCU'])
    expect(splitFolderPath('\\\\')).toEqual([])
  })
})

describe('project store: folders', () => {
  it('nested folders by path, reuse of existing ones, groups inside', () => {
    const st = new ProjectStore(emptyProject('t'))
    const fcu = st.addFolder('group', 'Addendum\\MEP\\FCU')
    const mep = st.addFolder('group', 'addendum\\mep')
    expect(st.project.groupFolders).toHaveLength(3)
    expect(folderPathText(st.project.groupFolders, fcu.id)).toBe('Addendum \\ MEP \\ FCU')
    const g = st.addGroup('count', 'FA-FCU-01', fcu.id)
    expect(g.parentId).toBe(fcu.id)
    expect(st.groupsInFolder(mep.id).map(x => x.id)).toEqual([g.id])
  })

  it('move: no cycles, items and folders, undo', () => {
    const st = new ProjectStore(emptyProject('t'))
    const a = st.addFolder('group', 'A')
    const b = st.addFolder('group', 'B', a.id)
    const g = st.addGroup('area')
    expect(st.moveToFolder('group', [{ folder: a.id }], b.id)).toBe(0) // into its own child
    expect(st.moveToFolder('group', [{ item: g.id }, { folder: b.id }], undefined)).toBe(1) // b moved to root; g already there
    expect(st.folder('group', b.id)!.parentId).toBeUndefined()
    expect(st.moveToFolder('group', [{ item: g.id }], b.id)).toBe(1)
    expect(st.group(g.id)!.parentId).toBe(b.id)
    st.undo()
    expect(st.group(g.id)!.parentId).toBeUndefined()
  })

  it('removing a folder keeps its content (moved up)', () => {
    const st = new ProjectStore(emptyProject('t'))
    const a = st.addFolder('drawing', 'ARCH')
    const b = st.addFolder('drawing', 'CAD', a.id)
    const d = st.addDrawing({ name: 'A-101.dwg', fileId: 'x', size: 1, folderId: b.id })
    st.removeFolder('drawing', b.id)
    expect(st.drawing(d.id)!.folderId).toBe(a.id)
    st.removeFolder('drawing', a.id)
    expect(st.drawing(d.id)!.folderId).toBeUndefined()
    expect(st.project.drawingFolders).toHaveLength(0)
  })

  it('count markers and folders survive export / import; CSV has the folder path', () => {
    const st = new ProjectStore(emptyProject('t'))
    const fo = st.addFolder('group', 'MEP\\Fire')
    const g = st.addGroup('count', 'Detectors', fo.id)
    st.setGroupMarker(g.id, { shape: 'triangle', size: 99 })
    const back = projectFromJson(projectToJson(st.project))
    expect(back.groups[0].marker).toEqual({ shape: 'triangle', size: 40 }) // clamped
    expect(back.groupFolders).toHaveLength(2)
    expect(quantitiesCsv(back)).toContain(';MEP \\ Fire')
  })

  it('import: bad marker shape is rejected, unknown folder references are dropped', () => {
    const st = new ProjectStore(emptyProject('t'))
    const g = st.addGroup('count')
    const raw = JSON.parse(projectToJson(st.project))
    raw.groups[0].parentId = 'nope'
    const p = projectFromJson(JSON.stringify(raw))
    expect(p.groups[0].parentId).toBeUndefined()
    raw.groups[0].marker = { shape: '<script>', size: 10 }
    expect(() => projectFromJson(JSON.stringify(raw))).toThrow()
    expect(g.id).toBeTruthy()
  })

  it('a project without folder lists opens with empty ones', () => {
    const raw = JSON.parse(projectToJson(emptyProject('x')))
    delete raw.drawingFolders
    delete raw.groupFolders
    const p = projectFromJson(JSON.stringify(raw))
    expect(p.drawingFolders).toEqual([])
    expect(p.groupFolders).toEqual([])
  })
})
