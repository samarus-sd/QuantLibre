import { describe, expect, it } from 'vitest'

import { checkSyntax, evalFormula, evaluate, formulaRefs, isVariableName } from '../src/core/formula'
import { Calc, firstLine, MAX_DESCRIPTION, normalizeRows, rowsFromGroups, rowTree } from '../src/core/workbook'
import { setLocale, tIn } from '../src/i18n'
import { emptyProject, NO_ZONE, ProjectStore } from '../src/core/project'
import { projectFromJson, projectToJson } from '../src/core/exchange'
import { projectChecks } from '../src/core/checks'
import { quantitiesDoc } from '../src/core/quantities'
import type { Project } from '../src/core/model'

const env = (vars: Record<string, number> = {}, groups: Record<string, number> = {}) => ({
  name: (n: string) => vars[n.toLowerCase()],
  group: (n: string) => groups[n]
})

describe('formulas', () => {
  it('arithmetic, precedence, powers, unary minus', () => {
    expect(evaluate('1 + 2 * 3', env())).toBe(7)
    expect(evaluate('(1 + 2) * 3', env())).toBe(9)
    expect(evaluate('2 ^ 3 ^ 2', env())).toBe(512)
    expect(evaluate('-2 ^ 2', env())).toBe(-4)
    expect(evaluate('10 / 4', env())).toBe(2.5)
    expect(evaluate('3 × 4 ÷ 2', env())).toBe(6)
  })
  it('decimal comma between digits; ";" or a separate comma between arguments', () => {
    expect(evaluate('2,5 * 2', env())).toBe(5)
    expect(evaluate('max(1; 2,5)', env())).toBe(2.5)
    expect(evaluate('max(1, 4)', env())).toBe(4)
    expect(evalFormula('1,2,3', env()).ok).toBe(false)
  })
  it('functions', () => {
    expect(evaluate('round(2.345; 2)', env())).toBeCloseTo(2.35, 10)
    expect(evaluate('roundup(2.01)', env())).toBe(3)
    expect(evaluate('rounddown(2.99)', env())).toBe(2)
    expect(evaluate('sqrt(16) + abs(-1)', env())).toBe(5)
    expect(evaluate('min(3; 1; 2)', env())).toBe(1)
    expect(evaluate('pi', env())).toBeCloseTo(Math.PI, 12)
  })
  it('names (case ignored) and groups in braces', () => {
    expect(evaluate('Height * 2', env({ height: 2.7 }))).toBeCloseTo(5.4, 12)
    expect(evaluate('{Walls} * 0.2', env({}, { Walls: 10 }))).toBeCloseTo(2, 12)
    expect(formulaRefs('a + {Walls B} * b2 + max(a; 1)')).toEqual({ names: ['a', 'b2'], groups: ['Walls B'] })
  })
  it('errors are reported, not thrown', () => {
    const err = (s: string) => {
      const r = evalFormula(s, env())
      return r.ok ? undefined : r.error
    }
    expect(err('1 +')).toBe('syntax')
    expect(err('x * 2')).toBe('name')
    expect(err('{Nope}')).toBe('group')
    expect(err('1 / 0')).toBe('divZero')
    expect(err('sqrt(1; 2)')).toBe('args')
    expect(err('')).toBe('empty')
    expect(err('1'.repeat(600))).toBe('tooLong')
    expect(checkSyntax('(1 + 2').ok).toBe(false)
  })
  it('variable names', () => {
    expect(isVariableName('height')).toBe(true)
    expect(isVariableName('высота_2')).toBe(true)
    expect(isVariableName('2x')).toBe(false)
    expect(isVariableName('qty')).toBe(false)
    expect(isVariableName('max')).toBe(false)
  })
})

/** A project: a drawing in metres, groups Walls (length, 2 lines: 3 m and 4 m), Doors (count, 3), Floors (area, 1 accepted 10 m², 1 pending). */
function sample() {
  const st = new ProjectStore(emptyProject('wb'))
  const d = st.addDrawing({ name: 'a.dxf', fileId: 'f', size: 1, insUnits: 6 })
  const sheet = { drawingId: d.id, layoutId: 'M', layoutName: 'Model' }
  const cat = st.addZoneCategory('Floor')
  const z1 = st.addZone(cat.id, 'L1')
  const z2 = st.addZone(cat.id, 'L2')
  const folder = st.addFolder('group', 'Structure')
  const walls = st.addGroup('length', 'Walls', folder.id)
  const doors = st.addGroup('count', 'Doors')
  const floors = st.addGroup('area', 'Floors', folder.id)
  const w1 = st.addLine({ ...sheet, groupId: walls.id, method: 'points', points: [{ x: 0, y: 0 }, { x: 3, y: 0 }], rawValue: 3, zones: { [cat.id]: z1 } })
  st.addLine({ ...sheet, groupId: walls.id, method: 'points', points: [{ x: 0, y: 0 }, { x: 4, y: 0 }], rawValue: 4, zones: { [cat.id]: z2 } })
  for (let i = 0; i < 3; i++) st.addLine({ ...sheet, groupId: doors.id, method: 'count', points: [{ x: i, y: 0 }], rawValue: 1 })
  st.addLine({ ...sheet, groupId: floors.id, method: 'points', points: [], rawValue: 10 })
  const pending = st.addLine({ ...sheet, groupId: floors.id, method: 'points', points: [], rawValue: 5 })
  st.apply('pending', p => {
    p.lines.find(l => l.id === pending.id)!.review = 'pending'
  })
  return { st, sheet, cat, z1, z2, walls, doors, floors, folder, w1 }
}

describe('workbook calculation', () => {
  it('a row takes the sum of its groups (accepted measurements), through a zone filter', () => {
    const { st, walls, cat, z1, floors } = sample()
    const a = st.addWorkbookRow({ description: 'Walls', groupIds: [walls.id], rate: '10' })
    const b = st.addWorkbookRow({ description: 'Walls L1', groupIds: [walls.id], zones: { [cat.id]: [z1] } })
    const c = st.addWorkbookRow({ description: 'Floors', groupIds: [floors.id] })
    const rows = new Calc(st.project as Project).rows()
    expect(rows.get(a.id)).toMatchObject({ heading: false, qty: 7, rate: 10, amount: 70, unit: 'm' })
    expect(rows.get(b.id)!.qty).toBe(3)
    expect(rows.get(c.id)!.qty).toBe(10) // the pending one does not count
  })
  it('quantity formulas see the measured values, variables and other groups', () => {
    const { st, walls, doors } = sample()
    st.setVariable({ name: 'height', expr: '2.5' })
    st.setVariable({ name: 'area2', expr: 'height * 2' })
    const a = st.addWorkbookRow({ description: 'Wall area', groupIds: [walls.id], qty: 'qty * height' })
    const b = st.addWorkbookRow({ description: 'Per door', qty: '{Walls} / {Doors}' })
    const c = st.addWorkbookRow({ description: 'Count', groupIds: [doors.id], qty: 'n * area2' })
    const rows = new Calc(st.project as Project).rows()
    expect(rows.get(a.id)!.qty).toBeCloseTo(17.5, 12)
    expect(rows.get(b.id)!.qty).toBeCloseTo(7 / 3, 12)
    expect(rows.get(c.id)!.qty).toBe(15)
  })
  it('a group formula changes the group quantity everywhere; cycles are found', () => {
    const { st, walls } = sample()
    st.setGroupFormula(walls.id, { expr: 'qty * 7.85', unit: 'kg' })
    const r = st.addWorkbookRow({ description: 'Steel', groupIds: [walls.id] })
    let rows = new Calc(st.project as Project).rows()
    expect(rows.get(r.id)!.qty).toBeCloseTo(54.95, 10)
    expect(rows.get(r.id)!.unit).toBe('kg')
    // a variable that refers to itself through a group formula
    st.setVariable({ name: 'k', expr: '{Walls} / 100' })
    st.setGroupFormula(walls.id, { expr: 'qty * k' })
    rows = new Calc(st.project as Project).rows()
    expect(rows.get(r.id)!.qtyError?.error).toBe('cycle')
  })
  it('headings sum the amounts of their sub-rows; mixed units are marked', () => {
    const { st, walls, floors } = sample()
    const head = st.addWorkbookRow({ description: 'Structure' })
    const a = st.addWorkbookRow({ description: 'Walls', groupIds: [walls.id], rate: '2' }, { parentOf: head.id })
    st.addWorkbookRow({ description: 'Floors', groupIds: [floors.id], rate: '3' }, { after: a.id })
    const mixed = st.addWorkbookRow({ description: 'Both', groupIds: [walls.id, floors.id] })
    const calc = new Calc(st.project as Project)
    const rows = calc.rows()
    expect(rows.get(head.id)).toMatchObject({ heading: true, amount: 44 })
    expect(rows.get(mixed.id)!.mixedUnits).toBe(true)
    expect(calc.total()).toBe(44)
    expect(rowTree(st.project.workbook!).map(x => [x.row.description, x.depth])).toEqual([
      ['Structure', 1],
      ['Walls', 2],
      ['Floors', 2],
      ['Both', 1]
    ])
  })
  it('built from groups: top folders become headings, groups their items; again adds nothing', () => {
    const { st } = sample()
    const added = st.workbookFromGroups()
    expect(rowTree(st.project.workbook!).map(x => `${x.depth}:${x.row.code ?? ''} ${x.row.description}`)).toEqual(['1:1 Structure', '2:1.1 Walls', '2:1.2 Floors', '1:2 Doors'])
    expect(added.length).toBe(4)
    expect(rowsFromGroups(st.project as Project, () => 'x')).toEqual([])
    expect(st.workbookFromGroups()).toEqual([])
  })
  it('rows for dragged groups: after a row with its sub-rows, at its level, or at the end; one undo step', () => {
    const { st, walls, doors, floors } = sample()
    const head = st.addWorkbookRow({ description: 'Head' })
    const a = st.addWorkbookRow({ description: 'A' }, { parentOf: head.id })
    st.addWorkbookRow({ description: 'A1' }, { parentOf: a.id })
    st.addWorkbookRow({ description: 'Tail' })
    const added = st.addWorkbookRowsForGroups([walls.id, 'nope', walls.id, doors.id], a.id)
    expect(added.map(r => r.description)).toEqual(['Walls', 'Doors'])
    expect(rowTree(st.project.workbook!).map(x => `${x.depth}:${x.row.description}`)).toEqual(['1:Head', '2:A', '3:A1', '2:Walls', '2:Doors', '1:Tail'])
    expect(new Calc(st.project as Project).rows().get(added[0].id)!.qty).toBe(7)
    st.addWorkbookRowsForGroups([floors.id])
    expect(st.project.workbook!.at(-1)).toMatchObject({ description: 'Floors', groupIds: [floors.id] })
    st.undo()
    st.undo()
    expect(st.project.workbook!.map(r => r.description)).toEqual(['Head', 'A', 'A1', 'Tail'])
    expect(st.addWorkbookRowsForGroups(['nope'])).toEqual([])
  })
  it('editing, moving, indenting and deleting rows; one undo step each', () => {
    const { st } = sample()
    const a = st.addWorkbookRow({ description: 'A' })
    const b = st.addWorkbookRow({ description: 'B' })
    st.updateWorkbookRow(b.id, { code: '2', qty: '5', rate: '1,5' })
    expect(new Calc(st.project as Project).rows().get(b.id)!.amount).toBe(7.5)
    expect(st.indentWorkbookRow(b.id, 1)).toBe(true)
    expect(st.workbookRow(b.id)!.parentId).toBe(a.id)
    st.undo()
    expect(st.workbookRow(b.id)!.parentId).toBeUndefined()
    expect(st.moveWorkbookRow(b.id, -1)).toBe(true)
    expect(st.project.workbook!.map(r => r.description)).toEqual(['B', 'A'])
    st.indentWorkbookRow(a.id, 1)
    expect(st.removeWorkbookRows([b.id])).toBe(2)
    expect(st.project.workbook ?? []).toEqual([])
    st.undo()
    expect(st.project.workbook!.length).toBe(2)
  })
  it('a description of several lines: line breaks kept and cleaned, named by its first line, limited', () => {
    const { st } = sample()
    const a = st.addWorkbookRow({ description: '  Brick wall 250 mm  \r\nM100 mortar \n\n\n\nreinforced every 4th course ' })
    expect(st.workbookRow(a.id)!.description).toBe('Brick wall 250 mm\nM100 mortar\n\nreinforced every 4th course')
    expect(firstLine(st.workbookRow(a.id)!.description)).toBe('Brick wall 250 mm …')
    expect(firstLine('One line')).toBe('One line')
    const back = projectFromJson(projectToJson(st.project as Project))
    expect(back.workbook![0].description).toBe(st.workbookRow(a.id)!.description)
    st.updateWorkbookRow(a.id, { description: 'x'.repeat(3000) })
    expect(st.workbookRow(a.id)!.description.length).toBe(MAX_DESCRIPTION)
    expect(projectFromJson(projectToJson(st.project as Project)).workbook![0].description.length).toBe(MAX_DESCRIPTION)
  })
  it('a group named automatically is found by its name in any language, whatever the interface shows', () => {
    const { st, w1 } = sample()
    const g = st.addGroup('length')
    st.moveLines([w1.id], g.id)
    const ruName = tIn('ru', 'group.defaultName', { kind: tIn('ru', 'kind.length'), n: g.autoName!.n })
    const esName = tIn('es', 'group.defaultName', { kind: tIn('es', 'kind.length'), n: g.autoName!.n })
    const a = st.addWorkbookRow({ description: 'ru', qty: `{${ruName}} * 2` })
    const b = st.addWorkbookRow({ description: 'es', qty: `{${esName.toUpperCase()}}` })
    for (const l of ['en', 'ru', 'es'] as const) {
      setLocale(l)
      const rows = new Calc(st.project as Project).rows()
      expect(rows.get(a.id)!.qty).toBe(6)
      expect(rows.get(b.id)!.qty).toBe(3)
    }
    setLocale('en')
    expect(projectChecks(st.project as Project).some(i => i.kind === 'unlinkedGroup' && i.groupId === g.id)).toBe(false)
  })
  it('deleting a group or a zone takes it out of rows', () => {
    const { st, walls, doors, cat, z1 } = sample()
    const r = st.addWorkbookRow({ description: 'x', groupIds: [walls.id, doors.id], zones: { [cat.id]: [z1, NO_ZONE] } })
    expect(st.rowsOfGroup(walls.id).length).toBe(1)
    st.removeGroup(walls.id)
    expect(st.workbookRow(r.id)!.groupIds).toEqual([doors.id])
    st.removeZone(cat.id, z1)
    expect(st.workbookRow(r.id)!.zones).toEqual({ [cat.id]: [NO_ZONE] })
  })
  it('variables: names checked, unique (case ignored), syntax checked', () => {
    const { st } = sample()
    st.setVariable({ name: 'H', expr: '3' })
    expect(() => st.setVariable({ name: 'h', expr: '1' })).toThrow()
    expect(() => st.setVariable({ name: 'qty', expr: '1' })).toThrow()
    expect(() => st.setVariable({ name: 'x', expr: '1 +' })).toThrow()
  })
  it('changing a variable without its note keeps the note; an empty note clears it', () => {
    const { st } = sample()
    const v = st.setVariable({ name: 'k', expr: '2', note: 'from the spec' })
    st.setVariable({ id: v.id, name: 'k', expr: '3' })
    expect(st.project.variables![0]).toMatchObject({ expr: '3', note: 'from the spec' })
    st.setVariable({ id: v.id, name: 'k', expr: '3', note: '' })
    expect(st.project.variables![0].note).toBeUndefined()
  })
  it('normalizeRows puts rows in tree order and drops broken parents', () => {
    const rows = normalizeRows([
      { id: 'b', parentId: 'a', description: 'B' },
      { id: 'c', parentId: 'gone', description: 'C' },
      { id: 'a', description: 'A' }
    ])
    // top-level rows keep their order (a row whose parent is gone is one), sub-rows follow their parent
    expect(rows.map(r => [r.id, r.parentId])).toEqual([
      ['c', undefined],
      ['a', undefined],
      ['b', 'a']
    ])
  })
})

describe('workbook in project files', () => {
  it('round trip; links to unknown groups dropped; bad variables refused', () => {
    const { st, walls } = sample()
    st.setCurrency('EUR')
    st.setVariable({ name: 'h', expr: '2' })
    st.setGroupFormula(walls.id, { expr: 'qty * h' })
    st.addWorkbookRow({ code: '1', description: 'W', groupIds: [walls.id], qty: 'qty', rate: '3' })
    const back = projectFromJson(projectToJson(st.project as Project))
    expect(back.workbook).toEqual(st.project.workbook)
    expect(back.variables).toEqual(st.project.variables)
    expect(back.currency).toBe('EUR')
    expect(back.groups.find(g => g.id === walls.id)!.formula).toEqual({ expr: 'qty * h' })

    const raw = JSON.parse(projectToJson(st.project as Project))
    raw.workbook[0].groupIds = ['nope', walls.id]
    expect(projectFromJson(JSON.stringify(raw)).workbook![0].groupIds).toEqual([walls.id])
    raw.variables = [{ id: 'v', name: 'max', expr: '1' }]
    expect(() => projectFromJson(JSON.stringify(raw))).toThrow()
  })
})

describe('checks', () => {
  it('finds pending measurements, empty groups and rows, formula errors, mixed units, unlinked groups', () => {
    const { st, walls, floors } = sample()
    const empty = st.addGroup('area', 'Nothing')
    st.addWorkbookRow({ description: 'Bad', qty: 'nope * 2' })
    st.addWorkbookRow({ description: 'Mixed', groupIds: [walls.id, floors.id] })
    st.addWorkbookRow({ description: 'Empty', groupIds: [empty.id] })
    const kinds = projectChecks(st.project as Project).map(i => `${i.kind}${i.groupId === empty.id ? ':empty' : ''}`)
    expect(kinds).toContain('formula')
    expect(kinds).toContain('pending')
    expect(kinds).toContain('mixedUnits')
    expect(kinds).toContain('emptyRow')
    expect(kinds).toContain('emptyGroup:empty')
    expect(kinds).toContain('unlinkedGroup') // Doors
    expect(kinds).toContain('scaleUnchecked')
    // errors first
    const sev = projectChecks(st.project as Project).map(i => i.severity)
    expect(sev.indexOf('error')).toBe(0)
  })
  it('tens of thousands of measurements not accepted after a revision are listed in linear time', () => {
    const { st, sheet, walls } = sample()
    st.apply('many', p => {
      for (let i = 0; i < 60000; i++) p.lines.push({ ...p.lines[0], id: `x${i}`, groupId: walls.id, drawingId: sheet.drawingId, review: 'pending' })
    })
    const t0 = performance.now()
    const pending = projectChecks(st.project as Project).filter(i => i.kind === 'pending')
    expect(performance.now() - t0).toBeLessThan(3000)
    expect(pending[0].lineIds!.length).toBe(60001)
  })
})

describe('quantities for other programs', () => {
  it('groups, workbook and measurements with their computed quantities', () => {
    const { st, walls, w1 } = sample()
    st.setLineMultiplier([w1.id], 2)
    const r = st.addWorkbookRow({ description: 'W', groupIds: [walls.id], rate: '1' })
    const q = quantitiesDoc(st.project as Project, 'test', new Date('2026-01-01T00:00:00Z'))
    expect(q.format).toBe('quantlibre-quantities')
    const g = q.groups.find(x => x.id === walls.id)!
    const wl = q.lines.find(l => l.id === w1.id)!
    expect(g).toMatchObject({ kind: 'length', unit: 'm', lines: 2 })
    expect(g.total).toBe(wl.quantity + 4)
    expect(q.workbook.find(x => x.id === r.id)!.quantity).toBe(g.total)
    expect(q.lines.find(l => l.counted === false)).toBeTruthy()
  })
})
