// Revisions of a drawing: comparing two versions by object handles and the review status of the
// measurements taken on the previous one. Pure: the CAD engine supplies the
// "digest" of each version — one record per object with a geometry hash and a box.
import { compose } from './affine'
import type { MeasureLine, Pt } from './model'

export interface Box {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

/**
 * One object of a drawing version. Handles are unique in a DWG file and stable across its versions;
 * an object inside a block is keyed by the path "insert/…/object", as measurements store it.
 */
export interface ObjectDigest {
  h: string
  type: string
  layer: string
  /** Name of the sheet (layout) the object is on: "Model", "A-103", … */
  space: string
  /** Geometry and properties hash: equal hash — unchanged object. */
  hash: string
  /** Box in the coordinates of its space. */
  box: Box
}

/** How a paper sheet shows model space: viewports with the mapping model → sheet. */
export interface ViewportDigest {
  sheet: string
  /** Viewport frame on the sheet. */
  frame: Box
  /** Affine model → sheet: x' = a*x + c*y + e, y' = b*x + d*y + f. */
  m: [number, number, number, number, number, number]
}

/** An insert of an external reference. */
export interface XrefInsert {
  /** Block name of the reference. */
  name: string
  /** The path of its file as saved in the drawing ("..\\XREF\\Plan.dwg"), if any. */
  path?: string
  /** Sheet the insert is on. */
  space: string
  /** Affine: the reference's model space → the sheet. */
  m: [number, number, number, number, number, number]
}

export interface DrawingDigest {
  /**
   * Names of the external references attached: their contents are not in the digest (each xref is a
   * file of its own with its own revisions), only their insertions.
   */
  xrefs?: string[]
  /** Where each external reference is inserted: its model space → the space of the insert (inserts inside blocks too). */
  xrefInserts?: XrefInsert[]
  objects: ObjectDigest[]
  /** Name of the model-space sheet ("Model"). */
  modelSheet: string
  viewports: ViewportDigest[]
  /** Sheet name → layout id in this version (ids may change between versions). */
  sheets: Record<string, string>
  /**
   * A PDF: the pages (layout ids) that were imported and described — the others are listed in `sheets` but have no
   * objects here, so nothing can be said about their changes. Absent: every sheet is described.
   */
  comparedSheets?: string[]
}

export interface RevisionDiff {
  added: ObjectDigest[]
  deleted: ObjectDigest[]
  modified: { before: ObjectDigest; after: ObjectDigest }[]
  /** Share of the previous objects found again by handle (0..1); low — the sheet was redrawn. */
  handleMatch: number
  /**
   * Objects that only got new handles: the same content in the same place of the same insert
   * (a block redefined with identical objects). Previous path key → new one.
   */
  renumbered: Record<string, string>
  /** How the objects were matched: by handle (default), or by content and place (`diffByGeometry`). */
  method?: 'geometry'
}

/** Below this share of handles found again, comparing by handle says little (the sheet was redrawn). */
export const LOW_HANDLE_MATCH = 0.3

const depthOf = (h: string) => h.split('/').length
const parentOf = (h: string) => h.slice(0, Math.max(0, h.lastIndexOf('/')))

export function diffDigests(prev: DrawingDigest, next: DrawingDigest): RevisionDiff {
  const before = new Map(prev.objects.map(o => [o.h, o]))
  const after = new Map(next.objects.map(o => [o.h, o]))
  let added: ObjectDigest[] = []
  const modified: RevisionDiff['modified'] = []
  let found = 0
  for (const o of next.objects) {
    const p = before.get(o.h)
    if (!p) added.push(o)
    else {
      found++
      if (p.hash !== o.hash || p.space !== o.space) modified.push({ before: p, after: o })
    }
  }
  let deleted = prev.objects.filter(o => !after.has(o.h))
  // Deleted and added objects with the same content under the same (possibly renumbered) parent are the
  // same objects with new handles: pair them, outer levels first so that their children follow.
  const renumbered: Record<string, string> = {}
  if (deleted.length && added.length) {
    const keyOf = (o: ObjectDigest, parent: string) => `${parent}|${o.space}|${o.type}|${o.layer}|${o.hash}`
    const pool = new Map<string, ObjectDigest[]>()
    for (const o of added) {
      const k = keyOf(o, parentOf(o.h))
      const list = pool.get(k)
      if (list) list.push(o)
      else pool.set(k, [o])
    }
    const paired = new Set<ObjectDigest>()
    for (const o of [...deleted].sort((a, b) => depthOf(a.h) - depthOf(b.h))) {
      const parent = parentOf(o.h)
      const match = pool.get(keyOf(o, renumbered[parent] ?? parent))?.shift()
      if (!match) continue
      renumbered[o.h] = match.h
      paired.add(o).add(match)
      found++
    }
    if (paired.size) {
      deleted = deleted.filter(o => !paired.has(o))
      added = added.filter(o => !paired.has(o))
    }
  }
  return { added, deleted, modified, handleMatch: prev.objects.length ? found / prev.objects.length : 1, renumbered }
}

/**
 * Comparison without handles, for a redrawn sheet (new handles everywhere) and for PDF pages (imported afresh each
 * time): an object of the previous version is the same as one of the new version of the same sheet, type, layer and
 * content hash whose box is in the same place (within the sheet's tolerance) — nearest first, each used once. What is
 * left is paired as "changed" when an old and a new object of the same sheet, type and layer cover mostly the same
 * area; the rest is deleted or added. Matched objects with other keys are `renumbered`, so measurement paths follow.
 */
export function diffByGeometry(prev: DrawingDigest, next: DrawingDigest): RevisionDiff {
  const tol = new Map<string, number>()
  const tolOf = (sheet: string) => {
    let v = tol.get(sheet)
    if (v === undefined) tol.set(sheet, (v = Math.max(sheetTolerance(sheet, prev), sheetTolerance(sheet, next), 1e-9)))
    return v
  }
  const cx = (b: Box) => (b.minX + b.maxX) / 2
  const cy = (b: Box) => (b.minY + b.maxY) / 2
  // new objects by sheet|type|layer|hash, each bucket a grid of box centres (cell = the tolerance)
  const buckets = new Map<string, Map<string, ObjectDigest[]>>()
  const cell = (o: ObjectDigest, dx = 0, dy = 0) => {
    const t = tolOf(o.space)
    return `${Math.floor(cx(o.box) / t) + dx}:${Math.floor(cy(o.box) / t) + dy}`
  }
  const keyOf = (o: ObjectDigest) => `${o.space}|${o.type}|${o.layer}|${o.hash}`
  for (const o of next.objects) {
    const k = keyOf(o)
    let grid = buckets.get(k)
    if (!grid) buckets.set(k, (grid = new Map()))
    const c = cell(o)
    const list = grid.get(c)
    if (list) list.push(o)
    else grid.set(c, [o])
  }
  const used = new Set<ObjectDigest>()
  const renumbered: Record<string, string> = {}
  let deleted: ObjectDigest[] = []
  let found = 0
  for (const o of prev.objects) {
    const grid = buckets.get(keyOf(o))
    const t = tolOf(o.space)
    let best: ObjectDigest | undefined
    let bestD = Infinity
    if (grid)
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (const c of grid.get(cell(o, dx, dy)) ?? []) {
            if (used.has(c)) continue
            const d = Math.hypot(cx(c.box) - cx(o.box), cy(c.box) - cy(o.box)) + Math.abs(c.box.maxX - c.box.minX - (o.box.maxX - o.box.minX)) + Math.abs(c.box.maxY - c.box.minY - (o.box.maxY - o.box.minY))
            if (d <= t && d < bestD) {
              best = c
              bestD = d
            }
          }
    if (!best) {
      deleted.push(o)
      continue
    }
    used.add(best)
    found++
    if (best.h !== o.h) renumbered[o.h] = best.h
  }
  let added = next.objects.filter(o => !used.has(o))
  // what is left: an old and a new object of the same sheet, type and layer over mostly the same area — changed
  const modified: RevisionDiff['modified'] = []
  if (deleted.length && added.length) {
    const pool = new Map<string, ObjectDigest[]>()
    for (const o of added) {
      const k = `${o.space}|${o.type}|${o.layer}`
      const list = pool.get(k)
      if (list) list.push(o)
      else pool.set(k, [o])
    }
    const paired = new Set<ObjectDigest>()
    let budget = 4_000_000 // pairs looked at: a huge redrawn sheet stays "deleted + added" instead of hanging
    for (const o of deleted) {
      const list = pool.get(`${o.space}|${o.type}|${o.layer}`)
      if (!list) continue
      let best: ObjectDigest | undefined
      let bestShare = 0.5
      for (const c of list) {
        if (--budget < 0) break
        if (paired.has(c)) continue
        const share = overlapShare(o.box, c.box)
        if (share > bestShare) {
          best = c
          bestShare = share
        }
      }
      if (budget < 0) break
      if (!best) continue
      paired.add(o).add(best)
      modified.push({ before: o, after: best })
      if (best.h !== o.h) renumbered[o.h] = best.h
    }
    if (paired.size) {
      deleted = deleted.filter(o => !paired.has(o))
      added = added.filter(o => !paired.has(o))
    }
  }
  return { added, deleted, modified, handleMatch: prev.objects.length ? found / prev.objects.length : 1, renumbered, method: 'geometry' }
}

/** Area of the intersection over the area of the union of two boxes (degenerate boxes: their lengths). */
function overlapShare(a: Box, b: Box): number {
  const w = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX)
  const hh = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY)
  if (w < 0 || hh < 0) return 0
  const size = (x: Box) => Math.max(x.maxX - x.minX, 1e-12) * Math.max(x.maxY - x.minY, 1e-12)
  const inter = Math.max(w, 1e-12) * Math.max(hh, 1e-12)
  return inter / (size(a) + size(b) - inter)
}

/**
 * The comparison to use: by handle; when few handles are found again (a redrawn sheet) and matching by content and
 * place leaves fewer objects unexplained (added or deleted), by geometry.
 */
export function compareDigests(prev: DrawingDigest, next: DrawingDigest): RevisionDiff {
  const byHandle = diffDigests(prev, next)
  if (byHandle.handleMatch >= LOW_HANDLE_MATCH) return byHandle
  const byGeometry = diffByGeometry(prev, next)
  const loose = (d: RevisionDiff) => d.added.length + d.deleted.length
  return loose(byGeometry) < loose(byHandle) ? byGeometry : byHandle
}

/** An object path of the previous revision in the new one (handles renumbered on the way). */
export function renumberPath(path: readonly string[], renumbered: Readonly<Record<string, string>>): string[] {
  let out: string[] = []
  for (let i = 0; i < path.length; i++) {
    const mapped = renumbered[path.slice(0, i + 1).join('/')]
    out = mapped ? mapped.split('/') : [...out, path[i]]
  }
  return out
}

export type ReviewStatus = 'ok' | 'check' | 'invalid'

export interface LineReview {
  lineId: string
  status: ReviewStatus
  /** Why: the object of the measurement was deleted / changed, changes inside its area, its sheet is gone, a change of an external reference it shows. */
  reason?: 'deleted' | 'modified' | 'area' | 'sheet' | 'xref' | 'notCompared'
}

/** Sheet ids of the previous version → ids in the next one, matched by sheet name. */
export function sheetMap(prev: DrawingDigest, next: DrawingDigest): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, id] of Object.entries(prev.sheets)) if (next.sheets[name]) out[id] = next.sheets[name]
  return out
}

const overlaps = (a: Box, b: Box, tol: number) => a.minX - tol <= b.maxX && b.minX - tol <= a.maxX && a.minY - tol <= b.maxY && b.minY - tol <= a.maxY

function boxOfPts(pts: Pt[]): Box | undefined {
  if (!pts.length) return undefined
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const p of pts) {
    b.minX = Math.min(b.minX, p.x)
    b.minY = Math.min(b.minY, p.y)
    b.maxX = Math.max(b.maxX, p.x)
    b.maxY = Math.max(b.maxY, p.y)
  }
  return b
}

/** Boxes of changes as they appear on a sheet: changes on it, and model changes seen through its viewports. */
export function changeBoxesOn(sheet: string, diff: RevisionDiff, digest: DrawingDigest): Box[] {
  const changed = [...diff.added, ...diff.deleted, ...diff.modified.flatMap(m => [m.before, m.after])]
  const out = changed.filter(o => o.space === sheet).map(o => o.box)
  if (sheet !== digest.modelSheet)
    for (const vp of digest.viewports.filter(v => v.sheet === sheet))
      for (const o of changed) {
        if (o.space !== digest.modelSheet) continue
        const b = mapBox(o.box, vp.m)
        if (overlaps(b, vp.frame, 0)) out.push(b)
      }
  return out
}

/** Changes on a sheet by kind, for highlighting: added and changed as they are now, deleted as they were. */
export function changesOn(sheet: string, diff: RevisionDiff, prev: DrawingDigest, next: DrawingDigest): { added: Box[]; deleted: Box[]; modified: Box[] } {
  const on = (list: ObjectDigest[], digest: DrawingDigest) => changeBoxesOn(sheet, { added: list, deleted: [], modified: [], handleMatch: 1, renumbered: {} }, digest)
  return { added: on(diff.added, next), deleted: on(diff.deleted, prev), modified: on(diff.modified.map(m => m.after), next) }
}

/** Matching tolerance on a sheet: a small share of the size of its content. */
export function sheetTolerance(sheet: string, digest: DrawingDigest): number {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const o of digest.objects) {
    if (o.space !== sheet) continue
    minX = Math.min(minX, o.box.minX)
    minY = Math.min(minY, o.box.minY)
    maxX = Math.max(maxX, o.box.maxX)
    maxY = Math.max(maxY, o.box.maxY)
  }
  return Number.isFinite(minX) ? Math.hypot(maxX - minX, maxY - minY) * 0.002 : 0
}

function mapBox(b: Box, m: ViewportDigest['m']): Box {
  const pts = [
    { x: b.minX, y: b.minY },
    { x: b.maxX, y: b.minY },
    { x: b.maxX, y: b.maxY },
    { x: b.minX, y: b.maxY }
  ].map(p => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] }))
  return boxOfPts(pts)!
}

/**
 * Review of the measurements of one drawing after a new version (REV 02):
 * - by object: the object (first handle of its path — the top-level object) deleted or changed → invalid;
 * - by points / count by points / all such blocks (and any measurement with `byArea`): changes inside the
 *   measured area → check;
 * - the sheet is gone in the new version → invalid;
 * - its sheet was not compared (`opts.compared`, PDF pages) → check;
 * - otherwise unchanged.
 * `sheetName` — name of the sheet of a line (lines keep their layout name).
 */
export function reviewLines(lines: readonly MeasureLine[], diff: RevisionDiff, next: DrawingDigest, tolerance: (sheet: string) => number, opts: { byArea?: boolean; compared?: readonly string[] } = {}): LineReview[] {
  const deleted = new Set(diff.deleted.map(o => o.h))
  const modified = new Set(diff.modified.map(m => m.after.h))
  const boxesBySheet = new Map<string, Box[]>()
  const boxes = (sheet: string) => {
    let b = boxesBySheet.get(sheet)
    if (!b) boxesBySheet.set(sheet, (b = changeBoxesOn(sheet, diff, next)))
    return b
  }
  return lines.map(l => {
    if (!next.sheets[l.layoutName]) return { lineId: l.id, status: 'invalid', reason: 'sheet' }
    if (opts.compared && !opts.compared.includes(l.layoutId)) return { lineId: l.id, status: 'check', reason: 'notCompared' }
    // objects of a PDF page have no lasting keys: such a measurement is judged by its area
    const old = opts.byArea ? undefined : l.objects?.find(o => o.path.length)?.path
    if (old && l.method !== 'count-same') {
      // the object itself or any insert on its path (moved, deleted, other block). Deleted objects are
      // keyed as they were, changed ones as they are now: an insert that only got a new handle passes its
      // new key on, and a changed object inside it is found under that key.
      const path = renumberPath(old, diff.renumbered ?? {})
      for (let i = 1; i <= old.length; i++) if (deleted.has(old.slice(0, i).join('/'))) return { lineId: l.id, status: 'invalid', reason: 'deleted' }
      for (let i = 1; i <= path.length; i++) if (modified.has(path.slice(0, i).join('/'))) return { lineId: l.id, status: 'invalid', reason: 'modified' }
      return { lineId: l.id, status: 'ok' }
    }
    const area = boxOfPts(l.points)
    const tol = tolerance(l.layoutName)
    if (area && boxes(l.layoutName).some(b => overlaps(area, b, tol))) return { lineId: l.id, status: 'check', reason: 'area' }
    return { lineId: l.id, status: 'ok' }
  })
}

/** File name without folders and the .dwg/.dxf extension, in lower case: how a reference names its file. */
export function xrefBaseName(nameOrPath: string): string {
  return (nameOrPath.split(/[\\/]/).pop() ?? '').replace(/\.(dwg|dxf)$/i, '').trim().toLowerCase()
}

const insertsFile = (x: XrefInsert, want: string) => xrefBaseName(x.name) === want || (!!x.path && xrefBaseName(x.path) === want)

/**
 * The inserts of an external reference in a drawing, in the drawing's sheets: its own inserts, and — through
 * `inner`, the digest of another reference the drawing inserts (as read from its own file) — the inserts inside the
 * model space of that reference, composed with its insert (A inserts B, B inserts C: C's changes appear in A).
 * Followed `depth` levels deep, without cycles.
 */
export function insertsOfXref(host: DrawingDigest, xrefFile: string, inner?: (x: XrefInsert) => DrawingDigest | undefined, depth = 4, seen = new Set<DrawingDigest>()): XrefInsert[] {
  const want = xrefBaseName(xrefFile)
  const out: XrefInsert[] = []
  for (const ins of host.xrefInserts ?? []) {
    if (insertsFile(ins, want)) {
      out.push(ins)
      continue
    }
    const sub = depth > 1 ? inner?.(ins) : undefined
    if (!sub || seen.has(sub)) continue
    seen.add(sub)
    for (const x of insertsOfXref(sub, xrefFile, inner, depth - 1, seen)) if (x.space === sub.modelSheet) out.push({ ...x, space: ins.space, m: compose(ins.m, x.m) as XrefInsert['m'] })
    seen.delete(sub)
  }
  return out
}

/**
 * Model-space changes of an external reference as they appear on the sheets of a drawing that inserts it: through
 * each of its inserts and, on paper sheets, through the viewports showing the host's model. `xrefFile` is the file
 * name of the reference (a drawing of the project); inserts match by block name or by the saved path.
 * Sheet name → boxes; empty when the host does not insert it.
 */
export function xrefChangesIn(host: DrawingDigest, xrefFile: string, diff: RevisionDiff, xrefPrev: DrawingDigest, xrefNext: DrawingDigest, inserts = insertsOfXref(host, xrefFile)): Map<string, Box[]> {
  const out = new Map<string, Box[]>()
  if (!inserts.length) return out
  // only the model space of a reference is shown where it is inserted
  const boxes = [
    ...diff.added.filter(o => o.space === xrefNext.modelSheet),
    ...diff.deleted.filter(o => o.space === xrefPrev.modelSheet),
    ...diff.modified.flatMap(m => [m.before, m.after]).filter(o => o.space === xrefNext.modelSheet || o.space === xrefPrev.modelSheet)
  ].map(o => o.box)
  if (!boxes.length) return out
  const add = (sheet: string, b: Box) => {
    const list = out.get(sheet)
    if (list) list.push(b)
    else out.set(sheet, [b])
  }
  for (const ins of inserts)
    for (const b of boxes) {
      const onHost = mapBox(b, ins.m)
      add(ins.space, onHost)
      if (ins.space !== host.modelSheet) continue
      for (const vp of host.viewports) {
        const onSheet = mapBox(onHost, vp.m)
        if (overlaps(onSheet, vp.frame, 0)) add(vp.sheet, onSheet)
      }
    }
  return out
}

/**
 * Measurements of a host drawing touched by a new revision of an external reference it inserts: whose area meets a
 * change (`xrefChangesIn`) → check. Measurements by object count by their points too: objects inside a reference
 * are copies in the host and keep no lasting keys.
 */
export function reviewByXref(lines: readonly MeasureLine[], changes: Map<string, Box[]>, tolerance: (sheet: string) => number): LineReview[] {
  const out: LineReview[] = []
  if (!changes.size) return out
  for (const l of lines) {
    const boxes = changes.get(l.layoutName)
    const area = boxes && boxOfPts(l.points)
    if (area && boxes.some(b => overlaps(area, b, tolerance(l.layoutName)))) out.push({ lineId: l.id, status: 'check', reason: 'xref' })
  }
  return out
}

/** Next revision label: A → B → … → Z → AA. */
export function nextRevisionLabel(labels: readonly string[]): string {
  const letters = labels.filter(l => /^[A-Z]+$/.test(l))
  if (!letters.length) return labels.length ? String(labels.length + 1) : 'A'
  const last = letters.reduce((a, b) => (b.length > a.length || (b.length === a.length && b > a) ? b : a))
  const chars = last.split('')
  let i = chars.length - 1
  while (i >= 0 && chars[i] === 'Z') chars[i--] = 'A'
  if (i < 0) chars.unshift('A')
  else chars[i] = String.fromCharCode(chars[i].charCodeAt(0) + 1)
  return chars.join('')
}
