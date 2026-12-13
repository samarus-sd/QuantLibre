// Digest of a drawing for comparing revisions: one record per object of every sheet (handle, type,
// layer, geometry hash, box), the viewports of paper sheets with their model → sheet mapping, and
// sheet ids by name. Works on any database: the open drawing or a previous revision read aside.
import { AcDbBlockReference, type AcDbDatabase, type AcDbEntity, AcDbViewport } from '@mlightcad/data-model'

import { type Affine, apply, compose, fromMatrix4, IDENTITY } from '../../core/affine'
import type { DrawingDigest, ObjectDigest, ViewportDigest, XrefInsert } from '../../core/revisions'
import type { CadGeometry } from '../engine'

/** Objects inside blocks are listed too (key "insert/…/object"), down to this depth and up to this count. */
const MAX_DEPTH = 6
const MAX_OBJECTS = 400_000

type GeometryOf = (e: AcDbEntity) => CadGeometry | null

/** Numbers in a hash: 9 significant digits (noise of re-saving must not count as a change). */
const n = (v: number) => (Number.isFinite(v) ? Number(v.toPrecision(9)) : 0)

/** FNV-1a, two lanes: a short stable hash of a string. */
function hash(s: string): string {
  let a = 0x811c9dc5
  let b = 0x01000193 ^ s.length
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193) >>> 0
    b = Math.imul(b ^ c, 0x5bd1e995) >>> 0
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0')
}

function geomKey(g: CadGeometry | null): unknown {
  if (!g) return null
  switch (g.kind) {
    case 'curve':
      return ['c', g.closed, g.vertices.map(v => [n(v.x), n(v.y), n(v.bulge ?? 0)])]
    case 'circle':
      return ['o', n(g.center.x), n(g.center.y), n(g.radius)]
    case 'arc':
      return ['a', n(g.center.x), n(g.center.y), n(g.radius), n(g.start), n(g.end)]
    case 'region':
      return ['r', n(g.area), g.loops.map(l => l.map(p => [n(p.x), n(p.y)]))]
    case 'dimension':
      return ['d', n(g.value ?? 0), n(g.box.minX), n(g.box.minY), n(g.box.maxX), n(g.box.maxY)]
    default:
      return [g.kind, n(g.box.minX), n(g.box.minY), n(g.box.maxX), n(g.box.maxY)]
  }
}

function extentsBox(e: AcDbEntity): ObjectDigest['box'] | undefined {
  try {
    const x = e.geometricExtents
    if (x && [x.min.x, x.min.y, x.max.x, x.max.y].every(Number.isFinite)) return { minX: x.min.x, minY: x.min.y, maxX: x.max.x, maxY: x.max.y }
  } catch {
    /* no extents */
  }
  return undefined
}

/** Text of TEXT / MTEXT / attributes, if any (a changed text is a changed object). */
function textOf(e: AcDbEntity): string | undefined {
  const x = e as unknown as { textString?: unknown; contents?: unknown }
  return typeof x.textString === 'string' ? x.textString : typeof x.contents === 'string' ? x.contents : undefined
}

export async function drawingDigest(db: AcDbDatabase, geometryOf: GeometryOf, onProgress?: (share: number) => void): Promise<DrawingDigest> {
  const bt = db.tables.blockTable
  // sheets: layout name → block table record id
  const sheets: Record<string, string> = {}
  let modelSheet = 'Model'
  const layouts: { name: string; id: string }[] = []
  for (const l of db.objects.layout.newIterator()) {
    const id = l.blockTableRecordId
    if (!id || layouts.some(x => x.id === id)) continue
    const btr = bt.getIdAt(id)
    if (!btr) continue
    layouts.push({ name: l.layoutName, id })
    sheets[l.layoutName] = id
    if (btr.isModelSapce) modelSheet = l.layoutName
  }

  // An insert is described by its block name and placement; the objects of its block are listed
  // separately (below), so a change inside a block is reported for that object, not for the insert.
  const entityKey = (e: AcDbEntity): unknown => {
    const base = [e.type, e.layer, textOf(e) ?? '']
    if (e instanceof AcDbBlockReference) {
      const m = (e.blockTransform as unknown as { elements: number[] }).elements
      return [...base, e.blockName, m.map(n)]
    }
    let g: CadGeometry | null = null
    try {
      g = geometryOf(e)
    } catch {
      g = null
    }
    return [...base, geomKey(g ?? (extentsBox(e) ? { kind: 'other', box: extentsBox(e)! } : null))]
  }

  const total = layouts.reduce((s, l) => s + (bt.getIdAt(l.id) ? 1 : 0), 0) || 1
  const objects: ObjectDigest[] = []
  const xrefs = new Set<string>()
  const xrefInserts: XrefInsert[] = []
  const viewports: ViewportDigest[] = []
  let done = 0
  let count = 0
  const visit = async (e: AcDbEntity, key: string, space: string, xf: Affine, depth: number) => {
    if (objects.length >= MAX_OBJECTS) return
    // an insert of an external reference is noted first: in a file read aside the reference is not loaded, and
    // the insert has no extents then
    if (e instanceof AcDbBlockReference && depth < MAX_DEPTH) {
      const def = bt.getAt(e.blockName)
      if (def?.isXref) {
        xrefs.add(def.name)
        const m = compose(xf, fromMatrix4((e.blockTransform as unknown as { elements: number[] }).elements))
        if (xrefInserts.length < 10_000) xrefInserts.push({ name: def.name, ...(def.pathName ? { path: def.pathName } : {}), space, m: [...m] as XrefInsert['m'] })
      }
    }
    const local = extentsBox(e)
    if (!local) return
    objects.push({ h: key, type: e.type, layer: e.layer, space, hash: hash(JSON.stringify(entityKey(e))), box: xf === IDENTITY ? local : mapBox(local, xf) })
    // stay responsive on big drawings
    if (++count % 1500 === 0) await new Promise(r => setTimeout(r, 0))
    // objects of the block (anonymous dimension blocks belong to their dimension)
    if (e instanceof AcDbBlockReference && depth < MAX_DEPTH && !e.blockName.startsWith('*D')) {
      const def = bt.getAt(e.blockName)
      if (!def) return
      // an external reference: its insertion is compared, its contents are another file (with its own
      // revisions). The open drawing has them loaded and a file read aside does not: comparing them
      // would report everything inside as deleted.
      const inner = compose(xf, fromMatrix4((e.blockTransform as unknown as { elements: number[] }).elements))
      if (def.isXref) return // noted above
      for (const c of def.newIterator()) await visit(c, `${key}/${c.objectId}`, space, inner, depth + 1)
    }
  }
  for (const l of layouts) {
    const btr = bt.getIdAt(l.id)!
    for (const e of btr.newIterator()) {
      if (e instanceof AcDbViewport) {
        const vp = viewportDigest(e, l.name)
        if (vp) viewports.push(vp)
        continue
      }
      await visit(e, e.objectId, l.name, IDENTITY, 0)
    }
    onProgress?.(++done / total)
  }
  return { objects, viewports, sheets, modelSheet, xrefs: [...xrefs], xrefInserts }
}

function mapBox(b: ObjectDigest['box'], xf: Affine): ObjectDigest['box'] {
  const pts = [
    { x: b.minX, y: b.minY },
    { x: b.maxX, y: b.minY },
    { x: b.maxX, y: b.maxY },
    { x: b.minX, y: b.maxY }
  ].map(p => apply(xf, p))
  return { minX: Math.min(...pts.map(p => p.x)), minY: Math.min(...pts.map(p => p.y)), maxX: Math.max(...pts.map(p => p.x)), maxY: Math.max(...pts.map(p => p.y)) }
}

/**
 * Frame and model → sheet mapping of a paper viewport (scale and view centre; the view twist is ignored).
 * Undefined for the overall paper viewport and a viewport without a view.
 */
export function paperViewport(v: AcDbViewport): Omit<ViewportDigest, 'sheet'> & { scale: number } | undefined {
  if (v.number === 1 || !(v.viewHeight > 0) || !(v.height > 0) || !(v.width > 0)) return undefined // the overall paper viewport
  const s = v.height / v.viewHeight
  const c = v.centerPoint
  const target = v.viewTarget ?? { x: 0, y: 0 }
  const mc = { x: target.x + v.viewCenter.x, y: target.y + v.viewCenter.y }
  return {
    frame: { minX: c.x - v.width / 2, minY: c.y - v.height / 2, maxX: c.x + v.width / 2, maxY: c.y + v.height / 2 },
    m: [s, 0, 0, s, c.x - s * mc.x, c.y - s * mc.y],
    scale: s
  }
}

function viewportDigest(v: AcDbViewport, sheet: string): ViewportDigest | undefined {
  const vp = paperViewport(v)
  return vp ? { sheet, frame: vp.frame, m: vp.m } : undefined
}
