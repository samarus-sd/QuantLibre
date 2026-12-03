// Templates: standard groups (with folders, colours, markers, heights) and zone lists, kept in the browser
// and shared by all its projects; applying one adds what a project does not have yet. Groups can also come
// from a CSV list. Template files and CSV are untrusted input: validated like project files.
// Pure: no DOM, no engine.
import { type CountMarker, type GroupKind, GROUP_KIND_LIST, MARKER_SHAPES, MARKER_SIZE, type Project } from './model'
import { groupName, zoneCategoryName } from './names'
import { folderPath, MAX_FOLDER_DEPTH, splitFolderPath } from './tree'
import { isDim, normDim } from './derived'
import { newId, nowIso } from './ids'
import { LOCALES } from '../i18n'

export interface TemplateGroup {
  name: string
  kind: GroupKind
  color?: string
  marker?: CountMarker
  height?: number
  width?: number
  /** Folder names from the root of the groups tree. */
  folder: string[]
}

export interface TemplateZones {
  name: string
  required?: boolean
  zones: string[]
}

export interface Template {
  id: string
  name: string
  createdAt: string
  /** Applied to every new project of this browser. */
  forNewProjects?: boolean
  groups: TemplateGroup[]
  zoneCategories: TemplateZones[]
}

export const TEMPLATE_LIMITS = { templates: 200, groups: 5000, categories: 100, zones: 2000, name: 200 } as const

/** A template of a project's groups and / or zone categories. */
export function templateFromProject(p: Project, name: string, what: { groups: boolean; zones: boolean }): Template {
  return {
    id: newId(),
    name: name.trim().slice(0, TEMPLATE_LIMITS.name) || '?',
    createdAt: nowIso(),
    groups: what.groups
      ? p.groups.slice(0, TEMPLATE_LIMITS.groups).map(g => ({
          name: groupName(g),
          kind: g.kind,
          color: g.color,
          ...(g.marker ? { marker: { ...g.marker } } : {}),
          ...(g.height !== undefined ? { height: g.height } : {}),
          ...(g.width !== undefined ? { width: g.width } : {}),
          folder: g.parentId ? folderPath(p.groupFolders, g.parentId).map(f => f.name) : []
        }))
      : [],
    zoneCategories: what.zones
      ? p.zoneCategories.slice(0, TEMPLATE_LIMITS.categories).map(c => ({ name: zoneCategoryName(c), ...(c.required ? { required: true } : {}), zones: c.zones.map(z => z.name) }))
      : []
  }
}

// ------------------------------------------------------------------ validation (untrusted)

class TemplateError extends Error {}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const text = (v: unknown, max: number = TEMPLATE_LIMITS.name): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)

function group(v: unknown): TemplateGroup | undefined {
  if (!isObj(v)) return undefined
  const name = text(v.name)
  const kind = GROUP_KIND_LIST.includes(v.kind as GroupKind) ? (v.kind as GroupKind) : undefined
  if (!name || !kind) return undefined
  const g: TemplateGroup = { name, kind, folder: Array.isArray(v.folder) ? v.folder.map(f => text(f)).filter((f): f is string => !!f).slice(0, MAX_FOLDER_DEPTH) : [] }
  if (typeof v.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(v.color)) g.color = v.color.toLowerCase()
  if (isObj(v.marker) && MARKER_SHAPES.includes(v.marker.shape as never) && typeof v.marker.size === 'number' && Number.isFinite(v.marker.size))
    g.marker = { shape: v.marker.shape as CountMarker['shape'], size: Math.min(MARKER_SIZE.max, Math.max(MARKER_SIZE.min, Math.round(v.marker.size))) }
  const h = typeof v.height === 'number' ? normDim(v.height) : undefined
  if (isDim(h)) g.height = h
  const w = typeof v.width === 'number' ? normDim(v.width) : undefined
  if (isDim(w) && kind === 'length') g.width = w
  return g
}

function zones(v: unknown): TemplateZones | undefined {
  if (!isObj(v)) return undefined
  const name = text(v.name, 100)
  if (!name) return undefined
  const list = Array.isArray(v.zones) ? v.zones.map(z => text(z, 100)).filter((z): z is string => !!z) : []
  return { name, ...(v.required === true ? { required: true } : {}), zones: [...new Set(list)].slice(0, TEMPLATE_LIMITS.zones) }
}

/** Templates read from storage or a file: what is not valid is dropped (a template with nothing left too). */
export function validateTemplates(input: unknown): Template[] {
  if (!Array.isArray(input)) return []
  const out: Template[] = []
  const ids = new Set<string>()
  for (const v of input.slice(0, TEMPLATE_LIMITS.templates)) {
    if (!isObj(v)) continue
    const name = text(v.name)
    if (!name) continue
    const groups = Array.isArray(v.groups) ? v.groups.slice(0, TEMPLATE_LIMITS.groups).map(group).filter((g): g is TemplateGroup => !!g) : []
    const cats = Array.isArray(v.zoneCategories) ? v.zoneCategories.slice(0, TEMPLATE_LIMITS.categories).map(zones).filter((c): c is TemplateZones => !!c) : []
    if (!groups.length && !cats.length) continue
    let id = typeof v.id === 'string' && v.id.length <= 100 ? v.id : newId()
    if (ids.has(id)) id = newId()
    ids.add(id)
    out.push({ id, name, createdAt: typeof v.createdAt === 'string' ? v.createdAt.slice(0, 40) : nowIso(), ...(v.forNewProjects === true ? { forNewProjects: true } : {}), groups, zoneCategories: cats })
  }
  return out
}

const TEMPLATE_FORMAT = 'quantlibre-templates'

export function templatesToJson(list: readonly Template[]): string {
  return JSON.stringify({ format: TEMPLATE_FORMAT, version: 1, templates: list }, null, 1)
}

/** Templates from a file; throws a `TemplateError` (its message is a key of `t()`) when it is not one. */
export function templatesFromJson(textIn: string): Template[] {
  let data: unknown
  try {
    data = JSON.parse(textIn)
  } catch {
    throw new TemplateError('tpl.err.notTemplates')
  }
  if (!isObj(data) || data.format !== TEMPLATE_FORMAT) throw new TemplateError('tpl.err.notTemplates')
  const list = validateTemplates(data.templates)
  if (!list.length) throw new TemplateError('tpl.err.empty')
  return list
}

export { TemplateError }

// ------------------------------------------------------------------ groups from CSV

/** Header names of the CSV columns, in every language of the interface (and plain English). */
const HEADERS: Record<'name' | 'kind' | 'folder' | 'color' | 'height' | 'width', string[]> = {
  name: ['name', 'group', 'название', 'имя', 'группа', 'nombre', 'grupo'],
  kind: ['kind', 'type', 'тип', 'вид', 'tipo', 'clase'],
  folder: ['folder', 'path', 'папка', 'путь', 'carpeta', 'ruta'],
  color: ['color', 'colour', 'цвет', 'color'],
  height: ['height', 'depth', 'высота', 'глубина', 'altura', 'profundidad'],
  width: ['width', 'ширина', 'anchura', 'ancho']
}

/** What a kind cell may say: the code, the kind or its unit in any language. */
function kindOfCell(cell: string): GroupKind | undefined {
  const s = cell.trim().toLowerCase().replace(/\.$/, '')
  if (!s) return undefined
  if (GROUP_KIND_LIST.includes(s as GroupKind)) return s as GroupKind
  const units: Record<string, GroupKind> = { m2: 'area', 'm²': 'area', 'м2': 'area', 'м²': 'area', sqm: 'area', m: 'length', 'м': 'length', lm: 'length', m3: 'volume', 'm³': 'volume', 'м3': 'volume', 'м³': 'volume', pcs: 'count', nr: 'count', no: 'count', ea: 'count', 'шт': 'count', ud: 'count', u: 'count' }
  if (units[s]) return units[s]
  for (const l of Object.values(LOCALES))
    for (const k of GROUP_KIND_LIST) if (l.messages[`kind.${k}`].toLowerCase() === s || l.messages[`unit.${k}`].toLowerCase().replace(/\.$/, '') === s) return k
  const words: Record<string, GroupKind> = { 'количество': 'count', 'кол-во': 'count', 'счет': 'count', 'объем': 'volume', 'cantidad': 'count', 'superficie': 'area' }
  return words[s]
}

/** Split CSV text into rows of cells (quotes, doubled quotes, the separator guessed from the first line). */
export function csvRows(input: string): string[][] {
  const textIn = input.replace(/^﻿/, '')
  const first = textIn.split(/\r?\n/, 1)[0] ?? ''
  const sep = [';', '\t', ','].map(c => ({ c, n: first.split(c).length })).sort((a, b) => b.n - a.n)[0].c
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < textIn.length; i++) {
    const ch = textIn[i]
    if (quoted) {
      if (ch === '"' && textIn[i + 1] === '"') {
        cell += '"'
        i++
      } else if (ch === '"') quoted = false
      else cell += ch
      continue
    }
    if (ch === '"' && !cell) quoted = true
    else if (ch === sep) {
      row.push(cell)
      cell = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && textIn[i + 1] === '\n') i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
      if (rows.length > TEMPLATE_LIMITS.groups + 1) break
    } else cell += ch
  }
  if (cell || row.length) {
    row.push(cell)
    rows.push(row)
  }
  return rows.filter(r => r.some(c => c.trim()))
}

const num = (s: string | undefined): number | undefined => {
  if (!s?.trim()) return undefined
  const v = Number(s.trim().replace(/\s/g, '').replace(',', '.'))
  return Number.isFinite(v) ? v : NaN
}

/**
 * Groups from CSV: a header row names the columns (name, kind, folder, colour, height, width — in English,
 * Russian or Spanish); without one the columns are name, kind, folder, colour, height, width. A folder is a
 * path "A\B". Rows that cannot be read are reported by their line number; nothing else is lost.
 */
export function parseGroupsCsv(input: string): { groups: TemplateGroup[]; errors: { row: number; reason: 'kind' | 'name' | 'dim' }[] } {
  const rows = csvRows(input)
  const errors: { row: number; reason: 'kind' | 'name' | 'dim' }[] = []
  if (!rows.length) return { groups: [], errors }
  const head = rows[0].map(c => c.trim().toLowerCase())
  const col = (k: keyof typeof HEADERS) => head.findIndex(c => HEADERS[k].includes(c))
  const hasHeader = col('name') >= 0 && col('kind') >= 0
  const idx = hasHeader
    ? { name: col('name'), kind: col('kind'), folder: col('folder'), color: col('color'), height: col('height'), width: col('width') }
    : { name: 0, kind: 1, folder: 2, color: 3, height: 4, width: 5 }
  const groups: TemplateGroup[] = []
  rows.slice(hasHeader ? 1 : 0).forEach((r, i) => {
    const line = i + (hasHeader ? 2 : 1)
    const cell = (j: number) => (j >= 0 ? (r[j] ?? '').trim() : '')
    const name = cell(idx.name).slice(0, TEMPLATE_LIMITS.name)
    if (!name) return errors.push({ row: line, reason: 'name' })
    const kind = kindOfCell(cell(idx.kind))
    if (!kind) return errors.push({ row: line, reason: 'kind' })
    const h = num(cell(idx.height))
    const w = num(cell(idx.width))
    if ((h !== undefined && !isDim(h)) || (w !== undefined && !isDim(w))) return errors.push({ row: line, reason: 'dim' })
    const g: TemplateGroup = { name, kind, folder: splitFolderPath(cell(idx.folder).replace(/\//g, '\\')) }
    const color = cell(idx.color)
    if (/^#?[0-9a-fA-F]{6}$/.test(color)) g.color = `#${color.replace('#', '').toLowerCase()}`
    if (h !== undefined) g.height = normDim(h)
    if (w !== undefined && kind === 'length') g.width = normDim(w)
    groups.push(g)
  })
  return { groups: groups.slice(0, TEMPLATE_LIMITS.groups), errors }
}
