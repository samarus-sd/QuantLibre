// The open format (docs/format/*.schema.json) describes what the app writes: exported projects, packages and
// computed quantities are checked against the schemas with a small validator of the keywords they use.
import { describe, expect, it } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'

import { projectToJson } from '../src/core/exchange'
import { emptyProject, ProjectStore } from '../src/core/project'
import { quantitiesDoc } from '../src/core/quantities'
import { buildPackage } from '../src/core/package'
import type { Project } from '../src/core/model'
import projectSchema from '../docs/format/project.schema.json'
import { newTemplate } from '../src/core/printTemplate'
import quantitiesSchema from '../docs/format/quantities.schema.json'
import packageSchema from '../docs/format/package.schema.json'

type Schema = Record<string, unknown>
const SCHEMAS: Record<string, unknown> = { 'project.schema.json': projectSchema, 'quantities.schema.json': quantitiesSchema, 'package.schema.json': packageSchema }
const load = (name: string) => structuredClone(SCHEMAS[name]) as Schema

const KNOWN = new Set(['$schema', '$id', '$defs', '$ref', 'title', 'description', 'type', 'const', 'enum', 'properties', 'required', 'additionalProperties', 'items', 'minItems', 'maxItems', 'minimum', 'maximum', 'exclusiveMinimum', 'minLength', 'maxLength', 'pattern'])

/** Errors of `v` against `s` ("path: what"); empty — valid. */
function validate(root: Schema, s: Schema, v: unknown, path = '$', out: string[] = []): string[] {
  for (const k of Object.keys(s)) if (!KNOWN.has(k)) throw new Error(`schema keyword not supported by the test: ${k}`)
  if (typeof s.$ref === 'string') {
    const def = (root.$defs as Record<string, Schema>)[s.$ref.replace('#/$defs/', '')]
    if (!def) throw new Error(`no ${s.$ref}`)
    validate(root, def, v, path, out)
  }
  const type = (x: unknown) => (x === null ? 'null' : Array.isArray(x) ? 'array' : Number.isInteger(x) ? 'integer' : typeof x)
  if (s.type) {
    const want = [s.type].flat() as string[]
    const got = type(v)
    if (!want.includes(got) && !(got === 'integer' && want.includes('number'))) out.push(`${path}: ${got} is not ${want.join('|')}`)
  }
  if ('const' in s && v !== s.const) out.push(`${path}: not ${JSON.stringify(s.const)}`)
  if (s.enum && !(s.enum as unknown[]).includes(v)) out.push(`${path}: ${JSON.stringify(v)} not in enum`)
  if (typeof v === 'number') {
    if (typeof s.minimum === 'number' && v < s.minimum) out.push(`${path}: < ${s.minimum}`)
    if (typeof s.maximum === 'number' && v > s.maximum) out.push(`${path}: > ${s.maximum}`)
    if (typeof s.exclusiveMinimum === 'number' && v <= s.exclusiveMinimum) out.push(`${path}: <= ${s.exclusiveMinimum}`)
  }
  if (typeof v === 'string') {
    if (typeof s.minLength === 'number' && v.length < s.minLength) out.push(`${path}: too short`)
    if (typeof s.maxLength === 'number' && v.length > s.maxLength) out.push(`${path}: too long`)
    if (typeof s.pattern === 'string' && !new RegExp(s.pattern, 'u').test(v)) out.push(`${path}: does not match ${s.pattern}`)
  }
  if (Array.isArray(v)) {
    if (typeof s.minItems === 'number' && v.length < s.minItems) out.push(`${path}: fewer than ${s.minItems} items`)
    if (typeof s.maxItems === 'number' && v.length > s.maxItems) out.push(`${path}: more than ${s.maxItems} items`)
    if (s.items) v.forEach((x, i) => validate(root, s.items as Schema, x, `${path}[${i}]`, out))
  }
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>
    for (const r of (s.required as string[] | undefined) ?? []) if (!(r in o)) out.push(`${path}: no ${r}`)
    const props = (s.properties as Record<string, Schema> | undefined) ?? {}
    for (const [k, x] of Object.entries(o)) {
      if (props[k]) validate(root, props[k], x, `${path}.${k}`, out)
      else if (s.additionalProperties === false) out.push(`${path}: unexpected ${k}`)
      else if (s.additionalProperties && typeof s.additionalProperties === 'object') validate(root, s.additionalProperties as Schema, x, `${path}.${k}`, out)
    }
  }
  return out
}

/** A project using most of what the format has. */
function richProject(): Project {
  const st = new ProjectStore(emptyProject('Format'))
  const folder = st.addFolder('drawing', 'Plans')
  const d = st.addDrawing({ name: 'a.dxf', title: 'A-101', fileId: 'f'.repeat(64), size: 10, insUnits: 6, folderId: folder.id })
  const sheet = { drawingId: d.id, layoutId: 'M', layoutName: 'Model' }
  const cat = st.addZoneCategory('Floor')
  const z = st.addZone(cat.id, 'L1')
  const gf = st.addFolder('group', 'Structure')
  const walls = st.addGroup('length', 'Walls', gf.id, { height: 3 })
  const doors = st.addGroup('count', undefined, undefined, { marker: { shape: 'star', size: 14 } })
  const slab = st.addGroup('volume', 'Slab', gf.id, { height: 0.2 })
  const w = st.addLine({ ...sheet, groupId: walls.id, method: 'points', points: [{ x: 0, y: 0 }, { x: 5, y: 0 }], rawValue: 5, zones: { [cat.id]: z } })
  st.setLineMultiplier([w.id], 2)
  st.addLine({ ...sheet, groupId: doors.id, method: 'count', points: [{ x: 1, y: 1 }], rawValue: 1 })
  st.addLine({ ...sheet, groupId: slab.id, method: 'points', points: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }], rawValue: 2, cutouts: [[{ x: 0.5, y: 0.5 }, { x: 1, y: 0.5 }, { x: 1, y: 1 }]], cutArea: 0.125 })
  st.addManualLine(doors.id, sheet, '2')
  st.setVariable({ name: 'k', expr: '1,5', unit: 'kg/m' })
  st.setGroupFormula(walls.id, { expr: 'qty * k', unit: 'kg' })
  st.setCurrency('EUR')
  const head = st.addWorkbookRow({ code: '1', description: 'Structure' })
  const row = st.addWorkbookRow({ code: '1.1', description: 'Walls', groupIds: [walls.id], zones: { [cat.id]: [z] }, rate: '12', unit: 'kg', note: 'n' }, { parentOf: head.id })
  st.addWorkbookRow({ description: 'Bad', qty: 'nope' })
  const b = st.addBoq({ name: 'bill.xlsx', fileId: 'b'.repeat(64), size: 100, sheet: 'Bill', qtyCol: 'D', codeCol: 'A' })
  st.setBoqLinks(b.id, [{ row: 4, rowId: row.id }, { row: 5, groupId: doors.id }])
  const tpl = newTemplate('Company', 'tpl-1', '2026-12-16T00:00:00Z')
  st.savePrintTemplate({ ...tpl, logo: { fileId: 'c'.repeat(64), name: 'logo.png', size: 10 }, header: '{project}' })
  st.savePrintTemplate({ ...tpl, id: 'tpl-2', name: 'Blank', blank: { fileId: 'd'.repeat(64), name: 'frame.pdf', size: 99, page: 0, widthMm: 420, heightMm: 297, drawing: { x: 10, y: 10, w: 400, h: 230 }, legend: { x: 10, y: 245, w: 200, h: 40 }, texts: [{ x: 300, y: 260, size: 9, text: '{sheet}', align: 'right', bold: true }] } })
  return st.project as Project
}

describe('open format: JSON schemas', () => {
  it('an exported project matches project.schema.json', () => {
    const errors = validate(load('project.schema.json'), load('project.schema.json'), JSON.parse(projectToJson(richProject())))
    expect(errors).toEqual([])
    const empty = validate(load('project.schema.json'), load('project.schema.json'), JSON.parse(projectToJson(emptyProject())))
    expect(empty).toEqual([])
  })
  it('the schema catches what is not a project of this version', () => {
    const s = load('project.schema.json')
    const raw = JSON.parse(projectToJson(richProject()))
    expect(validate(s, s, { ...raw, schema: 7 }).length).toBeGreaterThan(0)
    expect(validate(s, s, { ...raw, extra: 1 }).length).toBeGreaterThan(0)
  })
  it('computed quantities match quantities.schema.json', () => {
    const s = load('quantities.schema.json')
    expect(validate(s, s, JSON.parse(JSON.stringify(quantitiesDoc(richProject(), 'test'))))).toEqual([])
  })
  it('a package manifest matches package.schema.json', () => {
    const s = load('package.schema.json')
    const zip = buildPackage('{}', [
      { sha256: 'a'.repeat(64), name: 'a.dwg', data: new Uint8Array([1]) },
      { sha256: 'b'.repeat(64), name: 'bill.xlsx', data: new Uint8Array([2]), kind: 'boq' }
    ])
    expect(validate(s, s, JSON.parse(strFromU8(unzipSync(zip)['manifest.json'])))).toEqual([])
  })
})
