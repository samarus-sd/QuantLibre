// Revisions of a drawing: comparing two versions by object handles and the review status of the
// measurements taken on the previous one. Pure: the CAD engine supplies the
// "digest" of each version — one record per object with a geometry hash and a box.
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

export interface DrawingDigest {
  /**
   * Names of the external references attached: their contents are not in the digest (each xref is a
   * file of its own with its own revisions), only their insertions.
   */
  xrefs?: string[]
  objects: ObjectDigest[]
  /** Name of the model-space sheet ("Model"). */
  modelSheet: string
  viewports: ViewportDigest[]
  /** Sheet name → layout id in this version (ids may change between versions). */
  sheets: Record<string, string>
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
  /** Why: the object of the measurement was deleted / changed, changes inside its area, its sheet is gone. */
  reason?: 'deleted' | 'modified' | 'area' | 'sheet'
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
 * - by points / count by points / all such blocks: changes inside the measured area → check;
 * - the sheet is gone in the new version → invalid;
 * - otherwise unchanged.
 * `sheetName` — name of the sheet of a line (lines keep their layout name).
 */
export function reviewLines(lines: readonly MeasureLine[], diff: RevisionDiff, next: DrawingDigest, tolerance: (sheet: string) => number): LineReview[] {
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
    const old = l.objects?.find(o => o.path.length)?.path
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
