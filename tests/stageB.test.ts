import { describe, expect, it } from 'vitest'

import { makeClip } from '../src/core/clipboard'
import { findOverlaps } from '../src/core/overlaps'
import { emptyProject, ProjectStore } from '../src/core/project'
import { parseGroupsCsv, templateFromProject, templatesFromJson, templatesToJson, validateTemplates } from '../src/core/templates'
import { groupName } from '../src/core/names'
import type { Pt } from '../src/core/model'

const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 }
]

function setup() {
  const st = new ProjectStore(emptyProject('b'))
  const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 1, insUnits: 6 }) // metres
  const sheet = { drawingId: d.id, layoutId: 'M', layoutName: 'Model' }
  return { st, d, sheet }
}

describe('overlapping areas', () => {
  it('finds areas of one group that overlap on a sheet, not ones that only share an edge', () => {
    const { st, sheet } = setup()
    const g = st.addGroup('area', 'Floor')
    const other = st.addGroup('area', 'Ceiling')
    const a = st.addLine({ groupId: g.id, ...sheet, method: 'points', points: rect(0, 0, 10, 10), rawValue: 100 })
    const b = st.addLine({ groupId: g.id, ...sheet, method: 'points', points: rect(8, 0, 18, 10), rawValue: 100 })
    st.addLine({ groupId: g.id, ...sheet, method: 'points', points: rect(18, 0, 20, 10), rawValue: 20 }) // shares an edge with b
    st.addLine({ groupId: other.id, ...sheet, method: 'points', points: rect(0, 0, 10, 10), rawValue: 100 }) // other group
    st.addLine({ groupId: g.id, drawingId: sheet.drawingId, layoutId: 'P', layoutName: 'Sheet', method: 'points', points: rect(0, 0, 10, 10), rawValue: 100 }) // other sheet
    const o = findOverlaps(st.project)
    expect(o).toHaveLength(1)
    expect(o[0]).toMatchObject({ groupId: g.id, a: a.id, b: b.id })
    expect(o[0].area).toBeCloseTo(20, 9)
    expect(findOverlaps(st.project, { onlyWith: [b.id] })).toHaveLength(1)
    expect(findOverlaps(st.project, { groupIds: [other.id] })).toHaveLength(0)
  })

  it('a cut-out that removes the shared part removes the overlap', () => {
    const { st, sheet } = setup()
    const g = st.addGroup('area', 'Floor')
    const a = st.addLine({ groupId: g.id, ...sheet, method: 'points', points: rect(0, 0, 10, 10), rawValue: 100 })
    st.addLine({ groupId: g.id, ...sheet, method: 'points', points: rect(4, 4, 6, 6), rawValue: 4 })
    expect(findOverlaps(st.project)).toHaveLength(1)
    st.cutAreas([a.id], rect(4, 4, 6, 6))
    expect(findOverlaps(st.project)).toHaveLength(0)
  })
})

describe('copy and paste', () => {
  it('pastes measurements at a new base point, in their groups, as one undo step', () => {
    const { st, sheet } = setup()
    const g = st.addGroup('area', 'Floor', undefined, { height: 0.2 })
    const c = st.addGroup('count', 'Doors')
    const a = st.addLine({ groupId: g.id, ...sheet, method: 'object', points: rect(0, 0, 4, 5), rawValue: 20, objects: [{ path: ['A1'], type: 'Polyline' }] })
    st.cutAreas([a.id], rect(1, 1, 2, 2))
    st.setLineMultiplier([a.id], 2)
    const n = st.addLine({ groupId: c.id, ...sheet, method: 'count-same', points: [{ x: 1, y: 1 }, { x: 3, y: 1 }], rawValue: 2, objects: [{ path: [], type: 'BlockReference', blockName: 'D' }] })
    const clip = makeClip(st.project, [a.id, n.id], () => 1)!
    expect(clip.base).toEqual({ x: 0, y: 0 })
    const steps = st.undoLabels().length
    const r = st.pasteClip(clip, { ...sheet, layoutId: 'P', layoutName: 'Floor 2' }, { x: 100, y: 0 })
    expect(r).toMatchObject({ skipped: 0, groups: 0 })
    expect(r.ids).toHaveLength(2)
    expect(st.undoLabels().length).toBe(steps + 1)
    const pa = st.project.lines.find(l => l.id === r.ids[0])!
    expect(pa).toMatchObject({ groupId: g.id, method: 'points', layoutId: 'P', multiplier: 2 })
    expect(pa.objects).toBeUndefined()
    expect(pa.points[0]).toEqual({ x: 100, y: 0 })
    expect(pa.cutouts![0][0]).toEqual({ x: 101, y: 1 })
    expect(pa.value).toBeCloseTo(19, 9)
    const pc = st.project.lines.find(l => l.id === r.ids[1])!
    expect(pc).toMatchObject({ method: 'count', rawValue: 2, value: 2 })
    st.undo()
    expect(st.project.lines).toHaveLength(2)
  })

  it('into another project: groups are found by name and kind, else made with their folders', () => {
    const { st, sheet } = setup()
    const f = st.addFolder('group', 'Finishes\\Floors')
    const g = st.addGroup('area', 'Tiles', f.id, { color: '#123456' })
    const l = st.addLine({ groupId: g.id, ...sheet, method: 'points', points: rect(0, 0, 2, 2), rawValue: 4 })
    const clip = makeClip(st.project, [l.id], () => 1, { x: 1, y: 1 })!
    const other = setup()
    const r = other.st.pasteClip(clip, other.sheet, { x: 0, y: 0 })
    expect(r.groups).toBe(1)
    const ng = other.st.project.groups[0]
    expect(ng).toMatchObject({ name: 'Tiles', kind: 'area', color: '#123456' })
    expect(other.st.project.groupFolders.map(x => x.name).sort()).toEqual(['Finishes', 'Floors'])
    expect(other.st.project.lines[0].points[0]).toEqual({ x: -1, y: -1 })
    // a second paste goes into the same group
    expect(other.st.pasteClip(clip, other.sheet, { x: 5, y: 5 }).groups).toBe(0)
    expect(other.st.project.groups).toHaveLength(1)
  })

  it('a measurement landing in a part that is not to scale is left out', () => {
    const { st, d, sheet } = setup()
    const g = st.addGroup('area', 'Floor')
    const l = st.addLine({ groupId: g.id, ...sheet, method: 'points', points: rect(0, 0, 2, 2), rawValue: 4 })
    st.addScaleRegion(d.id, 'M', rect(50, 50, 60, 60), { notToScale: true })
    const clip = makeClip(st.project, [l.id], () => 1)!
    expect(st.pasteClip(clip, sheet, { x: 52, y: 52 })).toMatchObject({ skipped: 1, ids: [] })
  })

  it('copies a group with or without its measurements', () => {
    const { st, sheet } = setup()
    const g = st.addGroup('length', 'Walls', undefined, { height: 3 })
    st.addLine({ groupId: g.id, ...sheet, method: 'points', points: [{ x: 0, y: 0 }, { x: 5, y: 0 }], rawValue: 5 })
    const empty = st.duplicateGroup(g.id, false)!
    expect(empty).toMatchObject({ kind: 'length', height: 3 })
    expect(groupName(empty)).toContain('Walls')
    expect(st.linesOf(empty.id)).toHaveLength(0)
    const full = st.duplicateGroup(g.id, true)!
    expect(st.linesOf(full.id)).toHaveLength(1)
    expect(st.total(full.id)).toBeCloseTo(5, 9)
    st.undo()
    expect(st.group(full.id)).toBeUndefined()
  })
})

describe('templates', () => {
  it('a project as a template, applied to another project: only what is missing is added', () => {
    const { st } = setup()
    const f = st.addFolder('group', 'Walls')
    st.addGroup('length', 'Brick', f.id, { height: 3 })
    st.addGroup('count', 'Sockets', undefined, { marker: { shape: 'star', size: 16 } })
    const cat = st.addZoneCategory('Block')
    st.addZone(cat.id, 'A')
    st.addZone(cat.id, 'B')
    const tpl = templateFromProject(st.project as never, 'Office', { groups: true, zones: true })
    const other = new ProjectStore(emptyProject())
    const r = other.applyTemplate(tpl)
    expect(r.groups).toBe(2)
    expect(r.categories).toBe(1)
    expect(r.zones).toBe(2)
    const p = other.project
    expect(p.groups.find(g => g.name === 'Brick')).toMatchObject({ kind: 'length', height: 3 })
    expect(p.groups.find(g => g.name === 'Sockets')!.marker).toEqual({ shape: 'star', size: 16 })
    expect(p.groupFolders.map(x => x.name)).toEqual(['Walls'])
    // applied again: nothing to add, no undo step
    const steps = other.undoLabels().length
    expect(other.applyTemplate(tpl)).toEqual({ groups: 0, categories: 0, zones: 0 })
    expect(other.undoLabels().length).toBe(steps)
    // one step for all of it
    other.undo()
    expect(other.project.groups).toHaveLength(0)
  })

  it('template files are validated', () => {
    const { st } = setup()
    st.addGroup('area', 'Floor')
    const tpl = templateFromProject(st.project as never, 'T', { groups: true, zones: false })
    const back = templatesFromJson(templatesToJson([tpl]))
    expect(back[0].groups[0]).toMatchObject({ name: 'Floor', kind: 'area' })
    expect(() => templatesFromJson('{}')).toThrow()
    expect(() => templatesFromJson('not json')).toThrow()
    // bad entries are dropped, not the whole list
    const list = validateTemplates([{ name: 'X', groups: [{ name: 'A', kind: 'weird' }, { name: 'B', kind: 'count', color: 'red', height: -1 }] }, { name: '', groups: [] }, 42])
    expect(list).toHaveLength(1)
    expect(list[0].groups).toEqual([{ name: 'B', kind: 'count', folder: [] }])
  })

  it('reads groups from CSV with a header in any language, kinds by name or unit', () => {
    const csv = '﻿Папка;Название;Тип;Цвет;Высота\nОтделка\\Полы;Плитка;м²;#ff0000;\n;Стены;длина;;3,5\n;Колонны;шт;;\n;Бетон;m3;;0,2\n;Что-то;литры;;\n;;м²;;\n'
    const r = parseGroupsCsv(csv)
    expect(r.groups.map(g => g.kind)).toEqual(['area', 'length', 'count', 'volume'])
    expect(r.groups[0]).toMatchObject({ name: 'Плитка', folder: ['Отделка', 'Полы'], color: '#ff0000' })
    expect(r.groups[1].height).toBe(3.5)
    expect(r.errors).toEqual([
      { row: 6, reason: 'kind' },
      { row: 7, reason: 'name' }
    ])
    // no header: name, kind, folder
    const plain = parseGroupsCsv('Doors,count,Openings\n"Walls, brick",Length,\n')
    expect(plain.groups).toEqual([
      { name: 'Doors', kind: 'count', folder: ['Openings'] },
      { name: 'Walls, brick', kind: 'length', folder: [] }
    ])
  })
})
