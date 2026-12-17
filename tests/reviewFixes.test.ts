import { describe, expect, it } from 'vitest'

import { projectFromJson, projectToJson } from '../src/core/exchange'
import { clipSegment } from '../src/core/geometry'
import { emptyProject, ProjectStore } from '../src/core/project'
import { parseGroupsCsv } from '../src/core/templates'
import type { Pt } from '../src/core/model'

const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 }
]

const line = (st: ProjectStore, id: string) => st.project.lines.find(x => x.id === id)!

describe('templates add a group once', () => {
  it('a group listed twice (two templates at once) is added once', () => {
    const st = new ProjectStore(emptyProject())
    const g = { name: 'Walls', kind: 'length' as const, folder: ['Shell'] }
    const r = st.applyTemplate({ name: 'A, B', groups: [g, { ...g, name: ' walls ', folder: ['shell'] }], zoneCategories: [] })
    expect(r.groups).toBe(1)
    expect(st.project.groups.filter(x => x.kind === 'length')).toHaveLength(1)
    // another kind or folder is another group
    expect(st.applyTemplate({ name: 'C', groups: [{ ...g, kind: 'area' }, { ...g, folder: ['Other'] }], zoneCategories: [] }).groups).toBe(2)
  })

  it('a repeated CSV row adds one group', () => {
    const csv = parseGroupsCsv('name,kind\nDoors,count\nDoors,count\n')
    expect(csv.groups).toHaveLength(2)
    const st = new ProjectStore(emptyProject())
    expect(st.applyTemplate({ name: 'x.csv', groups: csv.groups, zoneCategories: [] }).groups).toBe(1)
  })

  it('tells in advance which rows are new (what the CSV window marks)', () => {
    const st = new ProjectStore(emptyProject())
    const g = { name: 'Walls', kind: 'length' as const, folder: ['Shell'] }
    st.applyTemplate({ name: 'A', groups: [g], zoneCategories: [] })
    const rows = [{ ...g, name: 'WALLS' }, { ...g, name: 'Doors', kind: 'count' as const, folder: [] }, { ...g, name: 'Doors', kind: 'count' as const, folder: [] }]
    expect([...st.newTemplateGroups(rows)]).toEqual([1])
    expect(st.applyTemplate({ name: 'B', groups: rows, zoneCategories: [] }).groups).toBe(1)
  })
})

describe('cut-outs saved with a revision', () => {
  it('stay after saving and opening when the current measurement has none', () => {
    const st = new ProjectStore(emptyProject('rev'))
    const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 1, insUnits: 4 })
    const g = st.addGroup('area', 'Floor')
    const l = st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'M', layoutName: 'Model', method: 'points', points: rect(0, 0, 10000, 10000), rawValue: 1e8 })
    st.cutAreas([l.id], rect(2000, 2000, 4000, 4000))
    st.addRevision(d.id, { fileId: 'f2', name: 'a.dwg', size: 2 }, { label: 'B' })
    st.removeCutouts([l.id])
    const back = new ProjectStore(projectFromJson(projectToJson(st.project as never)))
    const x = line(back, l.id)
    expect(x.cutouts).toBeUndefined()
    expect(x.origin?.cutouts).toHaveLength(1)
    expect(x.origin?.cutArea).toBeCloseTo(4e6, 3)
    back.restoreLines([l.id])
    expect(line(back, l.id).value).toBeCloseTo(96, 9)
    expect(line(back, l.id).cutouts).toHaveLength(1)
  })
})

describe('a width belongs to lengths only', () => {
  it('a width typed for a mixed selection goes to the lengths', () => {
    const st = new ProjectStore(emptyProject())
    const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 1, insUnits: 6 })
    const sheet = { drawingId: d.id, layoutId: 'M', layoutName: 'Model' }
    const walls = st.addGroup('length', 'Walls')
    const floors = st.addGroup('area', 'Floors')
    const doors = st.addGroup('count', 'Doors')
    const w = st.addLine({ groupId: walls.id, ...sheet, method: 'points', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], rawValue: 10 })
    const f = st.addLine({ groupId: floors.id, ...sheet, method: 'points', points: rect(0, 0, 4, 5), rawValue: 20 })
    const c = st.addLine({ groupId: doors.id, ...sheet, method: 'count', points: [{ x: 0, y: 0 }], rawValue: 1 })
    expect(st.setLineDims([w.id, f.id, c.id], { width: 0.3 })).toBe(1)
    expect(line(st, w.id).width).toBe(0.3)
    expect(line(st, f.id).width).toBeUndefined()
    expect(line(st, c.id).width).toBeUndefined()
    // with a height as well: the height goes to all
    expect(st.setLineDims([w.id, f.id], { height: 2, width: 0.4 })).toBe(2)
    expect(line(st, f.id)).toMatchObject({ height: 2 })
    expect(line(st, f.id).width).toBeUndefined()
  })
})

describe('clipSegment', () => {
  const box = { minX: 0, minY: 0, maxX: 10, maxY: 10 }
  it('keeps the part inside a box', () => {
    expect(clipSegment({ x: 2, y: 2 }, { x: 8, y: 8 }, box)).toEqual([{ x: 2, y: 2 }, { x: 8, y: 8 }])
    expect(clipSegment({ x: -5, y: 5 }, { x: 15, y: 5 }, box)).toEqual([{ x: 0, y: 5 }, { x: 10, y: 5 }])
    const d = clipSegment({ x: -5, y: -5 }, { x: 5, y: 5 }, box)!
    expect(d[0].x).toBeCloseTo(0, 12)
    expect(d[0].y).toBeCloseTo(0, 12)
    expect(d[1]).toEqual({ x: 5, y: 5 })
  })
  it('gives null for a segment outside', () => {
    expect(clipSegment({ x: -5, y: 11 }, { x: 15, y: 11 }, box)).toBeNull()
    expect(clipSegment({ x: 11, y: -5 }, { x: 20, y: 5 }, box)).toBeNull()
    expect(clipSegment({ x: -1, y: 5 }, { x: -1, y: 5 }, box)).toBeNull()
  })
})

describe('counting a dynamic block again', () => {
  // a fake engine: one click on a reference of `*U12`, which belongs to the dynamic block "Door"
  async function countOnce(st: ProjectStore, sheet: { drawingId: string; layoutId: string; layoutName: string }, exact: boolean, n: number, pick = '*U12', family = 'Door') {
    const { Session } = await import('../src/app/session')
    const { countSameTool } = await import('../src/app/tools')
    const session = new Session()
    session.set({ drawingId: sheet.drawingId, layoutId: sheet.layoutId, countExact: exact })
    let clicks = 0
    const engine = {
      getPoint: async () => (clicks++ ? { kind: 'cancel' } : { kind: 'point', p: { x: 0, y: 0 } }),
      pickAt: () => ({ path: ['A1'], type: 'BlockReference', layer: '0', blockName: pick, geometry: { kind: 'block', insert: { x: 0, y: 0 }, box: { minX: 0, minY: 0, maxX: 1, maxY: 1 } } }),
      countBlocks: () => ({ count: n, instances: [], name: exact ? pick : family, names: exact || pick === family ? [pick] : [family, pick, '*U13'] })
    }
    const msgs: string[] = []
    const ctx = { engine, store: st, session, status: (m: string) => msgs.push(m), hint: () => {}, sheet: () => sheet } as never
    await countSameTool.run(ctx, { cancelled: false, finish: false, undoPoint: false })
    return msgs
  }

  it('replaces a count made into a group named after one state, and renames that group', async () => {
    const st = new ProjectStore(emptyProject())
    const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 1, insUnits: 4 })
    const sheet = { drawingId: d.id, layoutId: 'L', layoutName: 'A-1' }
    // as an earlier version counted it: the group named after the state, no "same state" mark
    const old = st.addGroup('count', '*U12')
    st.addLine({ groupId: old.id, ...sheet, method: 'count-same', points: [{ x: 0, y: 0 }], rawValue: 2, objects: [{ path: [], type: 'BlockReference', blockName: '*U12' }] })
    await countOnce(st, sheet, false, 5)
    const counts = st.project.groups.filter(g => g.kind === 'count')
    expect(counts).toHaveLength(1)
    expect(counts[0]).toMatchObject({ id: old.id, name: 'Door' })
    expect(st.linesOf(old.id).map(l => l.rawValue)).toEqual([5])
  })

  it('keeps a "same state only" count beside the family count', async () => {
    const st = new ProjectStore(emptyProject())
    const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 1, insUnits: 4 })
    const sheet = { drawingId: d.id, layoutId: 'L', layoutName: 'A-1' }
    await countOnce(st, sheet, true, 2)
    await countOnce(st, sheet, false, 5)
    const byName = Object.fromEntries(st.project.groups.map(g => [g.name, st.total(g.id)]))
    expect(byName).toEqual({ '*U12': 2, Door: 5 })
    // counting the family again replaces only its own count
    await countOnce(st, sheet, false, 6)
    expect(Object.fromEntries(st.project.groups.map(g => [g.name, st.total(g.id)]))).toEqual({ '*U12': 2, Door: 6 })
  })

  it('an ordinary block: a count of the same block replaces the one before, "same state only" or not', async () => {
    const st = new ProjectStore(emptyProject())
    const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 1, insUnits: 4 })
    const sheet = { drawingId: d.id, layoutId: 'L', layoutName: 'A-1' }
    await countOnce(st, sheet, true, 3, 'Desk', 'Desk')
    await countOnce(st, sheet, false, 3, 'Desk', 'Desk')
    expect(st.project.groups.map(g => [g.name, st.total(g.id)])).toEqual([['Desk', 3]])
  })
})
