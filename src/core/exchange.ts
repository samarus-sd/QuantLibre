// Import / export of projects and quantities.
// Imported files are untrusted: they are validated field by field, unknown fields are dropped.
import { decimalSeparator, t } from '../i18n'
import { type CountMarker, type DrawingZone, type Folder, type GroupTotal, isAreaKind, isCounted, isPending, LINE_REVIEW_REASONS, LINE_REVIEW_STATUSES, type LineStatus, MAX_LINE_STATUSES, type Revision, GROUP_KIND_LIST, MARKER_SHAPES, MARKER_SIZE, MEASURE_METHODS, type MeasureLine, type Project, type ScaleCheck, type ScaleRegion, SCHEMA_VERSION, type TakenScale } from './model'
import { drawingTitle, groupName, lineStateText, zoneCategoryName } from './names'
import { matchesZones, type ZoneFilter } from './project'
import { folderPathText, sanitizeFolders } from './tree'
import { roundQty, ROUNDINGS } from './units'
import { evalManual, MANUAL_INPUT_MAX, manualText } from './manualInput'
import { factorOf, isMultiplier, normMultiplier } from './multiplier'
import { DERIVED_KINDS, DERIVED_UNIT, type DerivedKind, derivedOf, isDim, lineHeight, lineWidth, normDim } from './derived'
import type { BoqTemplate, GroupFormula, Variable, WorkbookRow } from './model'
import { cleanZoneFilter } from './project'
import { MAX_DESCRIPTION, MAX_ROWS, normalizeRows } from './workbook'
import { FORMULA_MAX, isVariableName } from './formula'
import { defaultStatuses, statusesOf, statusName } from './lineStatus'
import { PRINT_LIMITS, readPrintTemplate, STANDARD_TEMPLATE_ID } from './printTemplate'

const MAX_STR = 500
const MAX_ITEMS = 200_000
const MAX_POINTS = 100_000

class ValidationError extends Error {}

/**
 * Strict — an imported file: any invalid value rejects it. Lenient — a project from this browser's
 * storage: an invalid record is dropped and a too long text cut, so one bad record does not lose the
 * whole project; what was repaired is counted and reported.
 */
interface Mode {
  lenient: boolean
  dropped: number
  clipped: number
}
let mode: Mode = { lenient: false, dropped: 0, clipped: 0 }

/** Validate a list record by record: in the lenient mode an invalid record is dropped. */
function each<T>(list: unknown[], fn: (x: unknown, i: number) => T): T[] {
  if (!mode.lenient) return list.map(fn)
  const out: T[] = []
  list.forEach((x, i) => {
    try {
      out.push(fn(x, i))
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e
      mode.dropped++
    }
  })
  return out
}

/** Ids must be unique within a list: a repeated one would make records overwrite each other. */
function unique<T extends { id: string }>(list: T[], path: string): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const x of list) {
    if (seen.has(x.id)) {
      if (!mode.lenient) fail(path, t('val.duplicate'))
      mode.dropped++
      continue
    }
    seen.add(x.id)
    out.push(x)
  }
  return out
}

function fail(path: string, what: string): never {
  throw new ValidationError(t('val.project', { path, what }))
}
function obj(v: unknown, path: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail(path, t('val.object'))
  return v as Record<string, unknown>
}
function arr(v: unknown, path: string, max = MAX_ITEMS): unknown[] {
  if (!Array.isArray(v)) fail(path, t('val.array'))
  if (v.length > max) fail(path, t('val.tooMany'))
  return v
}
function str(v: unknown, path: string, optional = false, max = MAX_STR): string {
  if (v === undefined && optional) return undefined as unknown as string
  if (typeof v !== 'string') fail(path, t('val.string'))
  if (v.length > max) {
    if (!mode.lenient) fail(path, t('val.tooLong'))
    mode.clipped++
    return v.slice(0, max)
  }
  return v
}
function num(v: unknown, path: string, optional = false): number {
  if (v === undefined && optional) return undefined as unknown as number
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(path, t('val.number'))
  return v
}
function oneOf<T extends string>(v: unknown, allowed: readonly T[], path: string): T {
  if (typeof v !== 'string' || !allowed.includes(v as T)) fail(path, t('val.oneOf', { list: allowed.join(', ') }))
  return v as T
}
function strMap(v: unknown, path: string): Record<string, string> {
  const o = obj(v ?? {}, path)
  const out: Record<string, string> = Object.create(null)
  for (const [k, x] of Object.entries(o)) out[str(k, path)] = str(x, `${path}.${k}`)
  return { ...out }
}
function color(v: unknown, path: string): string {
  const s = str(v, path)
  if (!/^#[0-9a-fA-F]{6}$/.test(s)) fail(path, t('val.color'))
  return s
}
function points(v: unknown, path: string) {
  return arr(v, path, MAX_POINTS).map((p, i) => {
    const o = obj(p, `${path}[${i}]`)
    return { x: num(o.x, `${path}[${i}].x`), y: num(o.y, `${path}[${i}].y`) }
  })
}

const KINDS = GROUP_KIND_LIST
const METHODS = MEASURE_METHODS

/** Validate and normalise an untrusted project object. Throws a readable error. */
export function validateProject(input: unknown): Project {
  const prev = mode
  mode = { lenient: false, dropped: 0, clipped: 0 }
  try {
    return validate(input)
  } finally {
    mode = prev
  }
}

/** A project from this browser's storage: invalid records dropped, too long texts cut (counted). */
export function repairProject(input: unknown): { project: Project; dropped: number; clipped: number } {
  const prev = mode
  mode = { lenient: true, dropped: 0, clipped: 0 }
  try {
    const project = validate(input)
    return { project, dropped: mode.dropped, clipped: mode.clipped }
  } finally {
    mode = prev
  }
}

function validate(input: unknown): Project {
  const o = obj(input, 'project')
  const schema = num(o.schema, 'schema')
  if (schema > SCHEMA_VERSION) fail('schema', t('val.newer', { v: schema, max: SCHEMA_VERSION }))
  // only the current version is read, from a file or from this browser's storage: an older one is refused, not converted
  if (schema < SCHEMA_VERSION) fail('schema', t('val.older', { v: schema, min: SCHEMA_VERSION }))
  const p: Project = {
    schema: SCHEMA_VERSION,
    id: str(o.id, 'id'),
    name: str(o.name, 'name'),
    autoName: o.autoName === true ? true : undefined,
    folderName: str(o.folderName, 'folderName', true),
    createdAt: str(o.createdAt, 'createdAt'),
    updatedAt: str(o.updatedAt, 'updatedAt'),
    rev: o.rev === undefined ? undefined : Math.max(0, Math.floor(num(o.rev, 'rev'))),
    drawings: each(arr(o.drawings, 'drawings'), (d, i) => {
      const x = obj(d, `drawings[${i}]`)
      return {
        id: str(x.id, 'drawing.id'),
        name: str(x.name, 'drawing.name'),
        title: str(x.title, 'drawing.title', true),
        fileId: str(x.fileId, 'drawing.fileId'),
        size: num(x.size, 'drawing.size'),
        addedAt: str(x.addedAt, 'drawing.addedAt'),
        insUnits: num(x.insUnits, 'drawing.insUnits', true),
        role: x.role === undefined ? undefined : oneOf(x.role, ['xref'] as const, 'drawing.role'),
        relPath: relPath(x.relPath),
        lastModified: num(x.lastModified, 'drawing.lastModified', true),
        folderId: str(x.folderId, 'drawing.folderId', true),
        revisions: x.revisions === undefined ? undefined : arr(x.revisions, 'drawing.revisions', 1000).map((r, j) => revision(r, `drawings[${i}].revisions[${j}]`)),
        currentRevisionId: str(x.currentRevisionId, 'drawing.currentRevisionId', true),
        zones: drawingZones(x.zones),
        viewportSheets: x.viewportSheets === undefined ? undefined : arr(x.viewportSheets, 'drawing.viewportSheets', 10_000).map(v => str(v, 'drawing.viewportSheets')),
        multiplier: multiplier(x.multiplier, `drawings[${i}].multiplier`),
        sheetMultipliers: sheetMultipliers(x.sheetMultipliers, `drawings[${i}].sheetMultipliers`)
      }
    }),
    drawingFolders: folders(o.drawingFolders, 'drawingFolders'),
    scales: each(arr(o.scales ?? [], 'scales'), (s, i) => {
      const x = obj(s, `scales[${i}]`)
      const m = num(x.metresPerUnit, 'scale.metresPerUnit')
      if (!(m > 0)) fail('scale.metresPerUnit', t('val.positive'))
      return {
        drawingId: str(x.drawingId, 'scale.drawingId'),
        layoutId: str(x.layoutId, 'scale.layoutId'),
        metresPerUnit: m,
        source: oneOf(x.source, ['insunits', 'calibration', 'manual'] as const, 'scale.source'),
        checked: scaleCheck(x.checked, `scales[${i}].checked`)
      }
    }),
    // always a list (also in projects made before regions existed): an undo step then lists the regions
    // added and removed, instead of replacing all of them
    scaleRegions: each(arr(o.scaleRegions ?? [], 'scaleRegions', 100_000), (r, i) => scaleRegion(r, `scaleRegions[${i}]`)),
    groups: each(arr(o.groups, 'groups'), (g, i) => {
      const x = obj(g, `groups[${i}]`)
      return {
        id: str(x.id, 'group.id'),
        name: str(x.name, 'group.name'),
        autoName: autoNameOf(x.autoName),
        kind: oneOf(x.kind, KINDS, 'group.kind'),
        color: color(x.color, 'group.color'),
        parentId: str(x.parentId, 'group.parentId', true),
        marker: marker(x.marker),
        height: dim(x.height, `groups[${i}].height`),
        width: dim(x.width, `groups[${i}].width`),
        formula: groupFormula(x.formula, `groups[${i}].formula`),
        createdAt: str(x.createdAt, 'group.createdAt')
      }
    }),
    groupFolders: folders(o.groupFolders, 'groupFolders'),
    lines: each(arr(o.lines, 'lines'), (l, i): MeasureLine => {
      const x = obj(l, `lines[${i}]`)
      return {
        id: str(x.id, 'line.id'),
        groupId: str(x.groupId, 'line.groupId'),
        drawingId: str(x.drawingId, 'line.drawingId'),
        layoutId: str(x.layoutId, 'line.layoutId'),
        layoutName: str(x.layoutName ?? '', 'line.layoutName'),
        method: oneOf(x.method, METHODS, 'line.method'),
        points: points(x.points, `lines[${i}].points`),
        value: num(x.value, 'line.value'),
        rawValue: num(x.rawValue, 'line.rawValue'),
        objects:
          x.objects === undefined
            ? undefined
            : arr(x.objects, 'line.objects').map((r, j) => {
                const y = obj(r, `line.objects[${j}]`)
                return {
                  path: arr(y.path, 'object.path', 64).map(s => str(s, 'object.path')),
                  type: str(y.type, 'object.type'),
                  layer: str(y.layer, 'object.layer', true),
                  blockName: str(y.blockName, 'object.blockName', true),
                  viewport: str(y.viewport, 'object.viewport', true),
                  exactBlock: y.exactBlock === true ? true : undefined
                }
              }),
        zones: strMap(x.zones, 'line.zones'),
        note: str(x.note, 'line.note', true),
        createdAt: str(x.createdAt, 'line.createdAt'),
        revisionId: str(x.revisionId, 'line.revisionId', true),
        review: x.review === undefined ? undefined : oneOf(x.review, LINE_REVIEW_STATUSES, 'line.review'),
        reviewReason: reviewReason(x.reviewReason),
        origin: lineOrigin(x.origin, `lines[${i}].origin`),
        scaleRegionId: str(x.scaleRegionId, 'line.scaleRegionId', true),
        takenScale: takenScale(x.takenScale, `lines[${i}].takenScale`),
        manual: manualInput(x.manual, `lines[${i}].manual`),
        cutouts: cutouts(x.cutouts, `lines[${i}].cutouts`),
        cutArea: cutArea(x.cutArea, `lines[${i}].cutArea`),
        height: dim(x.height, `lines[${i}].height`),
        width: dim(x.width, `lines[${i}].width`),
        multiplier: multiplier(x.multiplier, `lines[${i}].multiplier`),
        author: str(x.author, 'line.author', true),
        updatedAt: str(x.updatedAt, 'line.updatedAt', true),
        updatedBy: str(x.updatedBy, 'line.updatedBy', true),
        status: str(x.status, 'line.status', true),
        excluded: x.excluded === true ? true : undefined
      }
    }),
    zoneCategories: each(arr(o.zoneCategories ?? [], 'zoneCategories'), (c, i) => {
      const x = obj(c, `zoneCategories[${i}]`)
      return {
        id: str(x.id, 'zoneCategory.id'),
        name: str(x.name, 'zoneCategory.name'),
        builtin: x.builtin === undefined ? undefined : oneOf(x.builtin, ['floor', 'room'] as const, 'zoneCategory.builtin'),
        required: x.required === true ? true : undefined,
        zones: arr(x.zones, 'zoneCategory.zones').map(z => {
          const y = obj(z, 'zone')
          return { id: str(y.id, 'zone.id'), name: str(y.name, 'zone.name') }
        })
      }
    }),
    currentZones: strMap(o.currentZones, 'currentZones'),
    views: o.views === undefined ? undefined : each(arr(o.views, 'views', 10_000), (v, i) => {
      const x = obj(v, `views[${i}]`)
      const b = obj(x.box, `views[${i}].box`)
      const box = { minX: num(b.minX, 'view.box'), minY: num(b.minY, 'view.box'), maxX: num(b.maxX, 'view.box'), maxY: num(b.maxY, 'view.box') }
      if (!(box.maxX > box.minX && box.maxY > box.minY)) fail(`views[${i}].box`, t('val.positive'))
      return {
        id: str(x.id, 'view.id'),
        name: str(x.name, 'view.name'),
        drawingId: str(x.drawingId, 'view.drawingId'),
        layoutId: str(x.layoutId, 'view.layoutId'),
        box,
        hiddenLayers: x.hiddenLayers === undefined ? undefined : arr(x.hiddenLayers, 'view.hiddenLayers', 20_000).map(s => str(s, 'view.hiddenLayers')),
        rotation: x.rotation === undefined || x.rotation === 0 ? undefined : (oneOf(String(x.rotation), ['90', '180', '270'] as const, 'view.rotation'), Number(x.rotation)),
        createdAt: str(x.createdAt ?? '', 'view.createdAt')
      }
    }),
    rounding: o.rounding === undefined || o.rounding === 'integer' ? undefined : oneOf(o.rounding, ROUNDINGS, 'rounding'),
    workbook: o.workbook === undefined ? undefined : each(arr(o.workbook, 'workbook', MAX_ROWS), (r, i) => workbookRow(r, `workbook[${i}]`)),
    variables: o.variables === undefined ? undefined : each(arr(o.variables, 'variables', 1000), (v, i) => variable(v, `variables[${i}]`)),
    currency: o.currency === undefined ? undefined : str(o.currency, 'currency').trim().slice(0, 8) || undefined,
    boqs: o.boqs === undefined ? undefined : each(arr(o.boqs, 'boqs', 100), (b, i) => boq(b, `boqs[${i}]`)),
    printTemplates: o.printTemplates === undefined ? undefined : each(arr(o.printTemplates, 'printTemplates', PRINT_LIMITS.templates), (v, i) => readPrintTemplate(v, `printTemplates[${i}]`, fail)),
    releases: o.releases === undefined ? undefined : each(arr(o.releases, 'releases', 10_000), (r, i) => {
      const x = obj(r, `releases[${i}]`)
      return {
        id: str(x.id, 'release.id'),
        label: str(x.label, 'release.label'),
        note: str(x.note, 'release.note', true),
        createdAt: str(x.createdAt, 'release.createdAt'),
        totals: groupTotals(x.totals, `releases[${i}].totals`)
      }
    }),
    statuses: lineStatuses(o.statuses),
    history: each(arr(o.history ?? [], 'history'), h => {
      const x = obj(h, 'history')
      return { at: str(x.at, 'history.at'), action: str(x.action, 'history.action') }
    })
  }
  // unique ids
  p.drawings = unique(p.drawings, 'drawings')
  p.groups = unique(p.groups, 'groups')
  p.lines = unique(p.lines, 'lines')
  p.zoneCategories = unique(p.zoneCategories, 'zoneCategories')
  for (const c of p.zoneCategories) c.zones = unique(c.zones, 'zoneCategories.zones')
  p.drawingFolders = unique(p.drawingFolders, 'drawingFolders')
  p.groupFolders = unique(p.groupFolders, 'groupFolders')
  if (p.views) p.views = unique(p.views, 'views')
  if (p.releases) p.releases = unique(p.releases, 'releases')
  if (p.scaleRegions) p.scaleRegions = unique(p.scaleRegions, 'scaleRegions')
  if (p.workbook) p.workbook = unique(p.workbook, 'workbook')
  if (p.boqs) p.boqs = unique(p.boqs, 'boqs')
  if (p.printTemplates) {
    p.printTemplates = unique(p.printTemplates.filter(x => x.id !== STANDARD_TEMPLATE_ID), 'printTemplates')
    if (!p.printTemplates.length) delete p.printTemplates
  }
  p.statuses = unique(p.statuses!, 'statuses')
  if (!p.statuses.length) p.statuses = defaultStatuses()
  // a measurement of an unknown status, or of the first one, has none (the first one)
  {
    const known = new Set(p.statuses.map(st => st.id))
    for (const l of p.lines) if (l.status !== undefined && (!known.has(l.status) || l.status === p.statuses[0].id)) delete l.status
    delete p.statuses[0].locks
  }
  if (p.variables) {
    p.variables = unique(p.variables, 'variables')
    // one variable per name (names are case-insensitive)
    const names = new Set<string>()
    p.variables = p.variables.filter(v => {
      const k = v.name.toLowerCase()
      if (!names.has(k)) {
        names.add(k)
        return true
      }
      if (!mode.lenient) fail('variables', t('val.duplicate'))
      mode.dropped++
      return false
    })
  }
  // referential integrity
  const groupIds = new Set(p.groups.map(g => g.id))
  const drawingIds = new Set(p.drawings.map(d => d.id))
  p.lines = p.lines.filter(l => groupIds.has(l.groupId) && drawingIds.has(l.drawingId))
  if (p.views) p.views = p.views.filter(v => drawingIds.has(v.drawingId))
  if (p.scaleRegions) p.scaleRegions = p.scaleRegions.filter(r => drawingIds.has(r.drawingId))
  const regionIds = new Set((p.scaleRegions ?? []).map(r => r.id))
  for (const l of p.lines) if (l.scaleRegionId !== undefined && !regionIds.has(l.scaleRegionId)) delete l.scaleRegionId
  // a manual measurement: its value comes from its input, and so does the value before a revision
  // ("Restore" brings that input back); an input that gives none rejects the line. Lines are named by
  // id: the index no longer matches the file after the lines of unknown groups and drawings are dropped.
  const kindOf = new Map(p.groups.map(g => [g.id, g.kind]))
  // a volume group always has a depth; only areas and volumes have cut-outs; only lengths a width
  for (const g of p.groups) {
    if (g.kind === 'volume' && g.height === undefined) g.height = 1
    if (g.kind !== 'length') delete g.width
  }
  for (const l of p.lines) {
    const k = kindOf.get(l.groupId)
    const cuts = isAreaKind(k) && l.method !== 'manual'
    if (!cuts || !l.cutouts?.length) {
      delete l.cutouts
      delete l.cutArea
    } else l.cutArea ??= 0
    // the cut-outs saved with a revision stand on their own: the current ones may since have been taken back
    const o = l.origin
    if (o) {
      if (!cuts || !o.cutouts?.length) {
        delete o.cutouts
        delete o.cutArea
      } else o.cutArea ??= 0
    }
    if (k !== 'length') delete l.width
  }
  p.lines = each(p.lines, x => {
    const l = x as MeasureLine
    const manual = (m: { input: string } | undefined, path: string): number | undefined => {
      if (!m) return undefined
      const r = evalManual(m.input, kindOf.get(l.groupId)!)
      if (!r.ok) fail(`lines[id=${l.id}].${path}`, t(`manual.err.${r.error}`))
      return r.value
    }
    if (l.method !== 'manual') {
      delete l.manual
      if (l.origin) delete l.origin.manual
      return l
    }
    const v = manual(l.manual, 'manual.input')
    if (v !== undefined) l.value = l.rawValue = v
    const o = l.origin
    const ov = manual(o?.manual, 'origin.manual.input')
    if (o && ov !== undefined) o.value = o.rawValue = ov
    return l
  })
  // folders: unknown parents become roots, cycles are broken; items in unknown folders go to the root
  p.drawingFolders = sanitizeFolders(p.drawingFolders)
  p.groupFolders = sanitizeFolders(p.groupFolders)
  const dFolders = new Set(p.drawingFolders.map(f => f.id))
  const gFolders = new Set(p.groupFolders.map(f => f.id))
  for (const d of p.drawings) if (d.folderId !== undefined && !dFolders.has(d.folderId)) delete d.folderId
  for (const g of p.groups) if (g.parentId !== undefined && !gFolders.has(g.parentId)) delete g.parentId
  // the workbook: rows take only known groups and zones; parents form a tree (cycles and depth cut loose)
  if (p.workbook) {
    for (const r of p.workbook) {
      if (r.groupIds) {
        r.groupIds = [...new Set(r.groupIds)].filter(id => groupIds.has(id))
        if (!r.groupIds.length) delete r.groupIds
      }
      if (r.zones) {
        r.zones = cleanZoneFilter(p, r.zones)
        if (!Object.keys(r.zones).length) delete r.zones
      }
    }
    p.workbook = normalizeRows(p.workbook)
    if (!p.workbook.length) delete p.workbook
  }
  if (p.variables && !p.variables.length) delete p.variables
  if (p.boqs) {
    const rowIds = new Set((p.workbook ?? []).map(r => r.id))
    for (const b of p.boqs) b.links = b.links.filter(k => (k.rowId ? rowIds.has(k.rowId) : !!k.groupId && groupIds.has(k.groupId)))
    if (!p.boqs.length) delete p.boqs
  }
  return p
}

/** Folder-relative path: "/"-separated, no empty, "." or ".." segments, no backslashes. */
function relPath(v: unknown): string | undefined {
  if (v === undefined) return undefined
  const s = str(v, 'drawing.relPath')
  if (s.split('/').some(p => !p || p === '.' || p === '..' || p.includes('\\'))) fail('drawing.relPath', t('val.string'))
  return s
}

function revision(v: unknown, path: string): Revision {
  const x = obj(v, path)
  const s = x.summary === undefined ? undefined : obj(x.summary, `${path}.summary`)
  return {
    id: str(x.id, `${path}.id`),
    label: str(x.label, `${path}.label`),
    fileId: str(x.fileId, `${path}.fileId`),
    name: str(x.name, `${path}.name`),
    size: num(x.size, `${path}.size`),
    insUnits: num(x.insUnits, `${path}.insUnits`, true),
    addedAt: str(x.addedAt, `${path}.addedAt`),
    note: str(x.note, `${path}.note`, true),
    summary: s
      ? {
          added: num(s.added, 'summary'),
          modified: num(s.modified, 'summary'),
          deleted: num(s.deleted, 'summary'),
          handleMatch: num(s.handleMatch, 'summary'),
          check: num(s.check, 'summary'),
          invalid: num(s.invalid, 'summary'),
          ...(s.method === undefined ? {} : { method: oneOf(s.method, ['geometry'] as const, `${path}.summary.method`) })
        }
      : undefined,
    before: x.before === undefined ? undefined : groupTotals(x.before, `${path}.before`)
  }
}

/** Group totals at some moment (a release, the state before a revision). */
function groupTotals(v: unknown, path: string): GroupTotal[] {
  return arr(v, path, 100_000).map((tt, i) => {
    const y = obj(tt, `${path}[${i}]`)
    return { groupId: str(y.groupId, `${path}.groupId`), name: str(y.name, `${path}.name`), kind: oneOf(y.kind, KINDS, `${path}.kind`), value: num(y.value, `${path}.value`), pending: num(y.pending ?? 0, `${path}.pending`) }
  })
}

/** Check statuses: absent — the standard ones. */
function lineStatuses(v: unknown): LineStatus[] {
  if (v === undefined) return defaultStatuses()
  return each(arr(v, 'statuses', MAX_LINE_STATUSES), (x, i) => {
    const y = obj(x, `statuses[${i}]`)
    const name = str(y.name, `statuses[${i}].name`, false, 60).trim()
    if (!name) fail(`statuses[${i}].name`, t('val.string'))
    const st: LineStatus = { id: str(y.id, `statuses[${i}].id`), name, color: color(y.color, `statuses[${i}].color`) }
    if (y.builtin !== undefined) st.builtin = oneOf(y.builtin, ['draft', 'checked', 'approved'] as const, `statuses[${i}].builtin`)
    if (y.locks === true) st.locks = true
    return st
  })
}

function scaleRegion(v: unknown, path: string): ScaleRegion {
  const x = obj(v, path)
  const polygon = points(x.polygon, `${path}.polygon`)
  if (polygon.length < 3) fail(`${path}.polygon`, t('val.tooFew'))
  const n = num(x.n, `${path}.n`)
  if (!Number.isInteger(n) || n < 1) fail(`${path}.n`, t('val.positive'))
  const positive = (k: string) => {
    const m = num(x[k], `${path}.${k}`, true)
    if (m !== undefined && !(m > 0)) fail(`${path}.${k}`, t('val.positive'))
    return m
  }
  const r: ScaleRegion = {
    id: str(x.id, `${path}.id`),
    drawingId: str(x.drawingId, `${path}.drawingId`),
    layoutId: str(x.layoutId, `${path}.layoutId`),
    n,
    name: str(x.name, `${path}.name`, true),
    polygon,
    source: oneOf(x.source, ['calibration', 'manual', 'viewport'] as const, `${path}.source`),
    metresPerUnit: positive('metresPerUnit'),
    notToScale: x.notToScale === true ? true : undefined,
    viewportId: str(x.viewportId, `${path}.viewportId`, true),
    viewportScale: positive('viewportScale'),
    modelLayoutId: str(x.modelLayoutId, `${path}.modelLayoutId`, true),
    checked: scaleCheck(x.checked, `${path}.checked`),
    createdAt: str(x.createdAt ?? '', `${path}.createdAt`)
  }
  // a region must say how to scale: its own value, its viewport, or not to scale
  // a viewport of a PDF page carries the scale its file states (no model sheet)
  const usable = r.notToScale || (r.source === 'viewport' ? (!!r.viewportScale && !!r.modelLayoutId) || r.metresPerUnit !== undefined : r.metresPerUnit !== undefined)
  if (!usable) fail(`${path}.metresPerUnit`, t('val.positive'))
  return r
}

/** An optional text cut to `max` (empty — absent). */
function optText(v: unknown, path: string, max: number): string | undefined {
  if (v === undefined) return undefined
  const s = str(v, path).trim().slice(0, max)
  return s || undefined
}

function groupFormula(v: unknown, path: string): GroupFormula | undefined {
  if (v === undefined) return undefined
  const x = obj(v, path)
  const expr = optText(x.expr, `${path}.expr`, FORMULA_MAX)
  if (!expr) return undefined
  const unit = optText(x.unit, `${path}.unit`, 20)
  return unit ? { expr, unit } : { expr }
}

function workbookRow(v: unknown, path: string): WorkbookRow {
  const x = obj(v, path)
  const zones = x.zones === undefined ? undefined : obj(x.zones, `${path}.zones`)
  const r: WorkbookRow = {
    id: str(x.id, `${path}.id`),
    parentId: str(x.parentId, `${path}.parentId`, true),
    code: optText(x.code, `${path}.code`, 50),
    description: str(x.description ?? '', `${path}.description`, false, MAX_DESCRIPTION),
    unit: optText(x.unit, `${path}.unit`, 20),
    groupIds: x.groupIds === undefined ? undefined : arr(x.groupIds, `${path}.groupIds`, 1000).map(s => str(s, `${path}.groupIds`)),
    zones: zones
      ? Object.fromEntries(Object.entries(zones).slice(0, 1000).map(([k, list]) => [str(k, `${path}.zones`), arr(list, `${path}.zones.${k}`, 1000).map(s => str(s, `${path}.zones`))]))
      : undefined,
    qty: optText(x.qty, `${path}.qty`, FORMULA_MAX),
    rate: optText(x.rate, `${path}.rate`, FORMULA_MAX),
    note: optText(x.note, `${path}.note`, MAX_STR)
  }
  for (const k of Object.keys(r) as (keyof WorkbookRow)[]) if (r[k] === undefined) delete r[k]
  return r
}

function variable(v: unknown, path: string): Variable {
  const x = obj(v, path)
  const name = str(x.name, `${path}.name`).trim()
  if (!isVariableName(name)) fail(`${path}.name`, t('val.variableName'))
  const out: Variable = { id: str(x.id, `${path}.id`), name, expr: str(x.expr, `${path}.expr`).trim() }
  const unit = optText(x.unit, `${path}.unit`, 20)
  const note = optText(x.note, `${path}.note`, MAX_STR)
  if (unit) out.unit = unit
  if (note) out.note = note
  return out
}

/** A spreadsheet column ("A" … "XFD"). */
function column(v: unknown, path: string, optional = false): string | undefined {
  if (v === undefined && optional) return undefined
  const s = str(v, path)
  if (!/^[A-Z]{1,3}$/.test(s)) fail(path, t('val.column'))
  return s
}

function boq(v: unknown, path: string): BoqTemplate {
  const x = obj(v, path)
  const fileId = str(x.fileId, `${path}.fileId`)
  if (!/^[0-9a-f]{64}$/.test(fileId)) fail(`${path}.fileId`, t('val.string'))
  const b: BoqTemplate = {
    id: str(x.id, `${path}.id`),
    name: str(x.name, `${path}.name`),
    fileId,
    size: num(x.size, `${path}.size`),
    addedAt: str(x.addedAt ?? '', `${path}.addedAt`),
    sheet: str(x.sheet, `${path}.sheet`),
    codeCol: column(x.codeCol, `${path}.codeCol`, true),
    descCol: column(x.descCol, `${path}.descCol`, true),
    qtyCol: column(x.qtyCol, `${path}.qtyCol`)!,
    rateCol: column(x.rateCol, `${path}.rateCol`, true),
    links: arr(x.links ?? [], `${path}.links`, 100_000).map((k, j) => {
      const y = obj(k, `${path}.links[${j}]`)
      const row = num(y.row, `${path}.links[${j}].row`)
      if (!Number.isInteger(row) || row < 1 || row > 1_048_576) fail(`${path}.links[${j}].row`, t('val.positive'))
      const rowId = str(y.rowId, `${path}.links[${j}].rowId`, true)
      const groupId = str(y.groupId, `${path}.links[${j}].groupId`, true)
      return rowId ? { row, rowId } : groupId ? { row, groupId } : { row }
    })
  }
  for (const k of ['codeCol', 'descCol', 'rateCol'] as const) if (b[k] === undefined) delete b[k]
  // one link per row, linked to something
  const seen = new Set<number>()
  b.links = b.links.filter(k => (k.rowId || k.groupId) && !seen.has(k.row) && !!seen.add(k.row))
  return b
}

/** A height or width (m): absent — none. */
function dim(v: unknown, path: string): number | undefined {
  if (v === undefined) return undefined
  const d = normDim(num(v, path))
  if (!isDim(d)) fail(path, t('val.dim'))
  return d
}

/** Cut-outs of an area: closed polygons of at least three points. */
function cutouts(v: unknown, path: string): MeasureLine['cutouts'] {
  if (v === undefined) return undefined
  const list = arr(v, path, 10_000).map((r, i) => {
    const pts = points(r, `${path}[${i}]`)
    if (pts.length < 3) fail(`${path}[${i}]`, t('val.tooFew'))
    return pts
  })
  return list.length ? list : undefined
}

/** What cut-outs take away from an outline, drawing units² (not negative). */
function cutArea(v: unknown, path: string): number | undefined {
  if (v === undefined) return undefined
  const a = num(v, path)
  if (a < 0) fail(path, t('val.positive'))
  return a
}

/** A multiplier of a measurement or a drawing: absent or 1 — none. */
function multiplier(v: unknown, path: string): number | undefined {
  if (v === undefined) return undefined
  const m = normMultiplier(num(v, path))
  if (!isMultiplier(m)) fail(path, t('val.multiplier'))
  return m === 1 ? undefined : m
}

/** Multipliers of the sheets of a drawing: layout id → multiplier. */
function sheetMultipliers(v: unknown, path: string): Record<string, number> | undefined {
  if (v === undefined) return undefined
  const x = obj(v, path)
  const out: Record<string, number> = {}
  for (const [k, m] of Object.entries(x).slice(0, 10_000)) {
    const val = multiplier(m, `${path}.${k}`)
    if (val !== undefined) out[str(k, path)] = val
  }
  return Object.keys(out).length ? out : undefined
}

function positiveNum(v: unknown, path: string): number {
  const m = num(v, path)
  if (!(m > 0)) fail(path, t('val.positive'))
  return m
}

function scaleCheck(v: unknown, path: string): ScaleCheck | undefined {
  if (v === undefined) return undefined
  const x = obj(v, path)
  return {
    at: str(x.at, `${path}.at`),
    metresPerUnit: positiveNum(x.metresPerUnit, `${path}.metresPerUnit`),
    known: positiveNum(x.known, `${path}.known`),
    measured: positiveNum(x.measured, `${path}.measured`)
  }
}

function takenScale(v: unknown, path: string): TakenScale | undefined {
  if (v === undefined) return undefined
  const x = obj(v, path)
  return { metresPerUnit: positiveNum(x.metresPerUnit, `${path}.metresPerUnit`), regionId: str(x.regionId, `${path}.regionId`, true), at: str(x.at, `${path}.at`) }
}

/** Folders of a tree (absent in projects before schema 3). */
function folders(v: unknown, path: string): Folder[] {
  return arr(v ?? [], path, 10_000).map((f, i) => {
    const x = obj(f, `${path}[${i}]`)
    const name = str(x.name, `${path}.name`)
    if (!name.trim()) fail(`${path}.name`, t('val.string'))
    return {
      id: str(x.id, `${path}.id`),
      name,
      parentId: str(x.parentId, `${path}.parentId`, true),
      createdAt: str(x.createdAt ?? '', `${path}.createdAt`)
    }
  })
}

function marker(v: unknown): CountMarker | undefined {
  if (v === undefined) return undefined
  const o = obj(v, 'group.marker')
  const size = num(o.size, 'group.marker.size')
  return { shape: oneOf(o.shape, MARKER_SHAPES, 'group.marker.shape'), size: Math.min(MARKER_SIZE.max, Math.max(MARKER_SIZE.min, Math.round(size))) }
}

function autoNameOf(v: unknown): { n: number } | undefined {
  if (v === undefined) return undefined
  const o = obj(v, 'group.autoName')
  const n = num(o.n, 'group.autoName.n')
  if (!Number.isInteger(n) || n < 1) fail('group.autoName.n', t('val.positive'))
  return { n }
}

const PROJECT_FORMAT = 'quantlibre-project'

export function projectToJson(p: Project): string {
  return JSON.stringify({ format: PROJECT_FORMAT, ...p }, null, 1)
}

export function projectFromJson(text: string): Project {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new ValidationError(t('val.project', { path: '', what: t('val.notJson') }))
  }
  const o = obj(data, 'file')
  if (o.format !== PROJECT_FORMAT) fail('format', t('val.notProject'))
  return validateProject(o)
}

/** Neutralise spreadsheet formula injection: a cell must not start with = + - @ or control chars. */
export function csvCell(v: string | number, decimal: '.' | ',' = '.'): string {
  let s = typeof v === 'number' ? (decimal === ',' ? String(v).replace('.', ',') : String(v)) : v
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`
  if (/[";\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`
  return s
}

/**
 * CSV of quantities: ";" separator, UTF-8 with BOM; numbers with the decimal separator of the interface
 * language (a spreadsheet in Russian or Spanish reads "1.5" as text). Headers in the interface language.
 */
export function quantitiesCsv(p: Project, zoneFilter: ZoneFilter = {}, decimal: '.' | ',' = decimalSeparator()): string {
  const cats = p.zoneCategories
  const rounded = p.rounding !== 'none'
  const zoneName = (catId: string, zoneId?: string) =>
    cats.find(c => c.id === catId)?.zones.find(z => z.id === zoneId)?.name ?? ''
  const drawingName = (id: string) => {
    const d = p.drawings.find(x => x.id === id)
    return d ? drawingTitle(d) : ''
  }
  // derived quantities (perimeter, wall area, volume…) and heights / widths: columns only when used
  const groupOf = new Map(p.groups.map(g => [g.id, g]))
  const derived = new Map(p.lines.map(l => [l.id, derivedOf(p, l, groupOf.get(l.groupId))]))
  const dKinds = DERIVED_KINDS.filter(k => [...derived.values()].some(d => d[k] !== undefined))
  const withHeight = p.lines.some(l => lineHeight(groupOf.get(l.groupId), l) !== undefined)
  const withWidth = p.lines.some(l => lineWidth(groupOf.get(l.groupId), l) !== undefined)
  const dimHead = [...(withHeight ? [t('col.height')] : []), ...(withWidth ? [t('col.width')] : []), ...dKinds.map(k => `${t(`derived.${k}`)}, ${t(`unit.${DERIVED_UNIT[k]}`)}`)]
  const dimCells = (l: MeasureLine, f: number) => {
    const g = groupOf.get(l.groupId)
    const d = derived.get(l.id) ?? {}
    return [
      ...(withHeight ? [lineHeight(g, l) ?? ''] : []),
      ...(withWidth ? [lineWidth(g, l) ?? ''] : []),
      ...dKinds.map(k => (d[k] !== undefined ? round6(d[k]! * f) : ''))
    ]
  }
  const dimTotals = (ls: MeasureLine[]) => {
    const sums: Partial<Record<DerivedKind, number>> = {}
    for (const l of ls) for (const k of dKinds) if (derived.get(l.id)?.[k] !== undefined) sums[k] = (sums[k] ?? 0) + derived.get(l.id)![k]! * factor(l)
    return [...(withHeight ? [''] : []), ...(withWidth ? [''] : []), ...dKinds.map(k => (sums[k] !== undefined ? round6(sums[k]!) : ''))]
  }
  const dimBlank = () => dimHead.map(() => '')
  const head = [
    t('col.group'),
    t('col.type'),
    t('col.line'),
    t('col.lineId'),
    t('col.drawing'),
    t('col.sheet'),
    t('col.method'),
    t('col.input'),
    ...cats.map(c => zoneCategoryName(c)),
    t('col.measured'),
    t('col.factor'),
    t('col.exact'),
    ...(rounded ? [t(p.rounding === 'cent' ? 'col.upCent' : 'col.up')] : []),
    t('col.unit'),
    ...dimHead,
    t('col.note'),
    t('col.folder'),
    t('col.status'),
    t('col.checkStatus'),
    t('col.updated'),
    t('col.author')
  ]
  const rows: (string | number)[][] = [head]
  const factor = factorOf(p)
  const statuses = statusesOf(p)
  const statusOfLine = (l: MeasureLine) => statuses.find(st => st.id === l.status) ?? statuses[0]
  /** The quantity and, when the project rounds, its rounded value. */
  const qty = (v: number) => [round6(v), ...(rounded ? [roundQty(v, p.rounding)!] : [])]
  for (const g of p.groups) {
    const name = groupName(g)
    const folder = folderPathText(p.groupFolders ?? [], g.parentId)
    const kind = t(`kind.${g.kind}`)
    const unit = t(`unit.${g.kind}`)
    const lines = p.lines.filter(l => l.groupId === g.id && matchesZones(l, zoneFilter))
    lines.forEach((l, i) => {
      rows.push([
        name,
        kind,
        i + 1,
        l.id,
        drawingName(l.drawingId),
        l.layoutName,
        t(`method.${l.method}`),
        l.manual ? manualText(l.manual.input) : '',
        ...cats.map(c => zoneName(c.id, l.zones[c.id])),
        round6(l.value),
        factor(l),
        ...qty(l.value * factor(l)),
        unit,
        ...dimCells(l, factor(l)),
        l.note ?? '',
        folder,
        lineStateText(l),
        statusName(statusOfLine(l)),
        l.updatedAt ?? l.createdAt,
        l.updatedAt ? (l.updatedBy ?? '') : (l.author ?? '')
      ])
    })
    const sum = (ls: MeasureLine[]) => ls.reduce((s, l) => s + l.value * factor(l), 0)
    // totals: no line number, id, drawing, sheet, method, input, zones, measured value or multiplier
    const blank = ['', '', '', '', '', ...cats.map(() => ''), '', '']
    rows.push([name, kind, t('csv.total'), ...blank, ...qty(sum(lines.filter(isCounted))), unit, ...dimTotals(lines.filter(isCounted)), '', folder, '', '', '', ''])
    // the part of the total typed by hand, not measured on the drawing
    const manual = lines.filter(l => l.method === 'manual' && isCounted(l))
    if (manual.length) rows.push([name, kind, t('csv.manual', { n: manual.length }), ...blank, ...qty(sum(manual)), unit, ...dimBlank(), '', folder, '', '', '', ''])
    const pend = lines.filter(isPending)
    if (pend.length) rows.push([name, kind, t('csv.pending'), ...blank, ...qty(sum(pend)), unit, ...dimBlank(), '', folder, t('review.pending'), '', '', ''])
  }
  // BOM for Excel to detect UTF-8
  return '\ufeff' + rows.map(r => r.map(c => csvCell(c, decimal)).join(';')).join('\r\n') + '\r\n'
}

const round6 = (v: number) => Math.round(v * 1e6) / 1e6

export { ValidationError }

function reviewReason(v: unknown): MeasureLine['reviewReason'] {
  return v === undefined ? undefined : oneOf(v, LINE_REVIEW_REASONS, 'line.reviewReason')
}

function lineOrigin(v: unknown, where: string): MeasureLine['origin'] {
  if (v === undefined) return undefined
  const x = obj(v, where)
  return {
    revisionId: str(x.revisionId, 'origin.revisionId'),
    layoutId: str(x.layoutId, 'origin.layoutId'),
    layoutName: str(x.layoutName ?? '', 'origin.layoutName'),
    points: points(x.points, `${where}.points`),
    rawValue: num(x.rawValue, 'origin.rawValue'),
    value: num(x.value, 'origin.value'),
    objects:
      x.objects === undefined
        ? undefined
        : arr(x.objects, 'origin.objects').map((r, j) => {
            const y = obj(r, `${where}.objects[${j}]`)
            return { path: arr(y.path, 'object.path', 64).map(s => str(s, 'object.path')), type: str(y.type, 'object.type'), layer: str(y.layer, 'object.layer', true), blockName: str(y.blockName, 'object.blockName', true) }
          }),
    manual: manualInput(x.manual, `${where}.manual`),
    cutouts: cutouts(x.cutouts, `${where}.cutouts`),
    cutArea: cutArea(x.cutArea, `${where}.cutArea`),
    review: x.review === undefined ? undefined : oneOf(x.review, LINE_REVIEW_STATUSES, 'origin.review'),
    reviewReason: reviewReason(x.reviewReason)
  }
}

function manualInput(v: unknown, path: string): MeasureLine['manual'] {
  if (v === undefined) return undefined
  const x = obj(v, path)
  if (typeof x.input !== 'string' || x.input.length > MANUAL_INPUT_MAX) fail(`${path}.input`, t('val.string'))
  return { input: x.input }
}

function drawingZones(v: unknown): Record<string, DrawingZone> | undefined {
  if (v === undefined) return undefined
  const x = obj(v, 'drawing.zones')
  const out: Record<string, DrawingZone> = {}
  for (const [k, z] of Object.entries(x).slice(0, 1000)) {
    const y = obj(z, 'drawing.zone')
    const zoneId = str(y.zoneId, 'drawing.zone.zoneId', true)
    if (zoneId) out[k] = y.locked === true ? { zoneId, locked: true } : { zoneId }
  }
  return Object.keys(out).length ? out : undefined
}
