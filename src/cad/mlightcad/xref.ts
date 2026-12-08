// External references (xrefs) for mlightcad.
//
// mlightcad keeps an xref as an empty block definition when the referenced file is not available.
// We "bind" the file the user provides: its model space is copied into that block definition, so the
// existing INSERTs draw it on sheets and in the model, and picking, snapping and block counting work on
// it like on native geometry. Dependent symbols are named `<xref>|<name>` as in AutoCAD.
import {
  AcDbArcAlignedText,
  AcDbBlockReference,
  AcDbBlockTableRecord,
  AcDbDatabase,
  AcDbDimension,
  type AcDbEntity,
  AcDbFileType,
  AcDbMText,
  AcDbText,
  acdbHostApplicationServices
} from '@mlightcad/data-model'

import { contentHash, copyWithHash } from './parseCache'

export interface XrefInfo {
  /** Block name of the xref in the host drawing (usually the file name without extension). */
  blockName: string
  /** Path saved in the host drawing, if any. */
  pathName: string
  resolved: boolean
  /** Unloaded in the drawing (AutoCAD: Unload): shown as nothing, its file is not wanted. */
  unloaded: boolean
}

/**
 * Xref blocks that the drawing has unloaded. The parser reads the state (see `parsers.ts`), but the block record
 * of mlightcad has no property for it yet; a property of that name is taken as soon as it has one.
 */
const unloadedXrefs = new WeakSet<AcDbBlockTableRecord>()
export function markUnloadedXref(btr: AcDbBlockTableRecord): void {
  unloadedXrefs.add(btr)
}
export function isUnloadedXref(btr: AcDbBlockTableRecord): boolean {
  return unloadedXrefs.has(btr) || (btr as unknown as { isUnloaded?: boolean }).isUnloaded === true
}

/** Xref block definitions of a database. */
export function listXrefs(db: AcDbDatabase): XrefInfo[] {
  const out: XrefInfo[] = []
  for (const r of db.tables.blockTable.newIterator()) {
    if (!r.isXref) continue
    out.push({ blockName: r.name, pathName: r.pathName ?? '', resolved: !r.isUnresolvedXref, unloaded: isUnloadedXref(r) })
  }
  return out
}

/**
 * Databases of xref files read in this session, by file content. Sheets of one set refer to the same xrefs
 * (border, base plan): opening the next sheet binds them from memory instead of reading each file again.
 * Binding only copies from these databases, they are never changed or shown. Least recently used ones are
 * dropped beyond a total file size (the database takes several times the file).
 */
const XREF_CACHE_BYTES = 32 * 1048576
const XREF_CACHE_ENTRIES = 12
const xrefCache = new Map<string, { db: Promise<AcDbDatabase>; bytes: number }>()

async function contentKey(fileName: string, data: ArrayBuffer): Promise<string> {
  return `${fileName.toLowerCase().endsWith('.dxf') ? 'dxf' : 'dwg'}:${await contentHash(data)}`
}

/** `readSecondaryDatabase` through the session cache: the same file content is read once. */
export async function readXrefDatabase(fileName: string, data: ArrayBuffer): Promise<AcDbDatabase> {
  let key: string | undefined
  try {
    key = await contentKey(fileName, data)
  } catch {
    return readSecondaryDatabase(fileName, data) // no WebCrypto: no cache
  }
  const hit = xrefCache.get(key)
  if (hit) {
    // most recently used last
    xrefCache.delete(key)
    xrefCache.set(key, hit)
    return hit.db
  }
  const entry = { db: readSecondaryDatabase(fileName, data), bytes: data.byteLength }
  xrefCache.set(key, entry)
  try {
    await entry.db
  } catch (e) {
    xrefCache.delete(key) // a failed read is not kept
    throw e
  }
  let total = 0
  for (const v of xrefCache.values()) total += v.bytes
  for (const [k, v] of xrefCache) {
    if (k === key || (total <= XREF_CACHE_BYTES && xrefCache.size <= XREF_CACHE_ENTRIES)) break
    xrefCache.delete(k)
    total -= v.bytes
  }
  return entry.db
}

/** Whether a file is in the session cache (its database is ready or being read). */
export async function hasXrefDatabase(fileName: string, data: ArrayBuffer): Promise<boolean> {
  try {
    return xrefCache.has(await contentKey(fileName, data))
  } catch {
    return false
  }
}

export function clearXrefDatabases(): void {
  xrefCache.clear()
}

/** Read a DWG/DXF into a standalone database (not shown, not a document). */
export async function readSecondaryDatabase(fileName: string, data: ArrayBuffer): Promise<AcDbDatabase> {
  const db = new AcDbDatabase()
  const services = acdbHostApplicationServices() as unknown as { workingDatabase: AcDbDatabase; _workingDatabase: AcDbDatabase | null }
  const previous = services._workingDatabase
  // Objects created while reading must get handles from the secondary database, not the open document.
  services.workingDatabase = db
  try {
    const type = fileName.toLowerCase().endsWith('.dxf') ? AcDbFileType.DXF : AcDbFileType.DWG
    await db.read(copyWithHash(data), { readOnly: true }, type)
  } finally {
    services._workingDatabase = previous
  }
  return db
}

export interface BindResult {
  entities: number
  blocks: number
  layers: number
  /** Text styles copied from the xref. */
  styles: number
  failed: number
}

const KEEP_LAYERS = new Set(['0', 'defpoints'])

/** The database of an external reference inside the one being bound, by its name (undefined — not found). */
export type NestedXrefs = (name: string) => AcDbDatabase | undefined

/**
 * Copy the model space of `src` into the xref block `blockName` of `host`. References inside `src` whose
 * database `nested` gives are bound too (into a block `<xref>|<nested>`, their symbols named `<nested>|…`
 * as AutoCAD names them); the others get an empty block, to be bound when their file comes.
 */
export function bindXref(host: AcDbDatabase, blockName: string, src: AcDbDatabase, nested?: NestedXrefs): BindResult {
  const target = host.tables.blockTable.getAt(blockName)
  if (!target) throw new Error(`xref block ${blockName} not found`)
  return bindXrefInto(host, target, `${blockName}|`, src, nested)
}

/** Copy the model space of `src` into the block `target` of `host`, dependent symbols named `prefix…`. */
export function bindXrefInto(host: AcDbDatabase, target: AcDbBlockTableRecord, prefix: string, src: AcDbDatabase, nested?: NestedXrefs, depth = 0): BindResult {
  const bt = host.tables.blockTable
  const blockName = target.name
  const res: BindResult = { entities: 0, blocks: 0, layers: 0, styles: 0, failed: 0 }

  const layerMap = new Map<string, string>()
  const mapLayer = (name: string): string => {
    const cached = layerMap.get(name)
    if (cached) return cached
    let mapped = name
    if (!KEEP_LAYERS.has(name.toLowerCase())) {
      mapped = prefix + name
      const lt = host.tables.layerTable
      // The host often already holds the xref-dependent layer (with its on/off state and colour).
      if (!lt.has(mapped)) {
        const srcLayer = src.tables.layerTable.getAt(name)
        if (srcLayer) {
          const copy = srcLayer.clone()
          copy.name = mapped
          lt.add(copy)
          res.layers++
        } else mapped = '0'
      }
    } else if (!host.tables.layerTable.has(name)) mapped = '0'
    layerMap.set(name, mapped)
    return mapped
  }

  // A text refers to its style by name. Without the xref's own styles the copy would take a host style
  // of the same name (another font, another width) or the default one — silently, with no missing font.
  const styleMap = new Map<string, string>()
  const mapStyle = (name: string): string => {
    const cached = styleMap.get(name)
    if (cached !== undefined) return cached
    // the style the text uses in its own drawing, with that drawing's fallbacks (current, Standard)
    const srcStyle = src.tables.textStyleTable.resolveAt(name)
    let mapped = name
    if (srcStyle) {
      mapped = prefix + srcStyle.name
      const st = host.tables.textStyleTable
      const existing = st.getAt(mapped)
      // The host may already hold the xref-dependent style; otherwise take the xref's definition.
      if (existing) mapped = existing.name
      else {
        const copy = srcStyle.clone()
        copy.name = mapped
        st.add(copy)
        res.styles++
      }
    }
    styleMap.set(name, mapped)
    return mapped
  }
  const restyle = (e: AcDbEntity) => {
    if (e instanceof AcDbText || e instanceof AcDbMText || e instanceof AcDbArcAlignedText) e.styleName = mapStyle(e.styleName)
    if (e instanceof AcDbBlockReference) for (const a of e.attributeIterator()) a.styleName = mapStyle(a.styleName)
  }

  const blockMap = new Map<string, string>()
  const copyEntities = (from: AcDbBlockTableRecord, to: AcDbBlockTableRecord) => {
    const items: AcDbEntity[] = []
    for (const e of from.newIterator()) {
      try {
        const c = e.clone()
        c.layer = mapLayer(e.layer)
        restyle(c)
        if (c instanceof AcDbBlockReference && e instanceof AcDbBlockReference) {
          const mapped = mapBlock(e.blockName)
          if (!mapped) continue // nested xref or missing definition: skipped
          c.blockName = mapped
        }
        // A dimension is drawn from its anonymous block, referenced by name: copy it with the xref
        // prefix too, otherwise the dimension would show a host block that happens to share the name.
        if (c instanceof AcDbDimension && e instanceof AcDbDimension && e.dimBlockId) {
          c.dimBlockId = mapBlock(e.dimBlockId) ?? null
        }
        items.push(c)
      } catch {
        res.failed++
      }
    }
    if (items.length) to.appendEntity(items)
    res.entities += items.length
  }
  const mapBlock = (name: string): string | undefined => {
    const cached = blockMap.get(name)
    if (cached) return cached
    const srcBtr = src.tables.blockTable.getAt(name)
    if (!srcBtr) return undefined
    if (srcBtr.isXref) {
      // a reference inside the reference: its own block in the host, bound from its file when there is one;
      // one that the referenced drawing has unloaded shows nothing there, and nothing here either
      if (depth >= 6 || isUnloadedXref(srcBtr)) return undefined
      const hostName = prefix + name
      blockMap.set(name, hostName)
      if (!bt.has(hostName)) {
        const btr = new AcDbBlockTableRecord()
        btr.name = hostName
        bt.add(btr)
        const ndb = nested?.(name)
        if (ndb) {
          btr.origin = ndb.tables.blockTable.modelSpace.origin
          const r = bindXrefInto(host, btr, `${name}|`, ndb, nested, depth + 1)
          res.entities += r.entities
          res.blocks += r.blocks + 1
          res.layers += r.layers
          res.styles += r.styles
          res.failed += r.failed
        }
      }
      return hostName
    }
    const hostName = prefix + name
    blockMap.set(name, hostName)
    if (!bt.has(hostName)) {
      const btr = new AcDbBlockTableRecord()
      btr.name = hostName
      btr.origin = srcBtr.origin
      bt.add(btr)
      copyEntities(srcBtr, btr)
      res.blocks++
    }
    return hostName
  }

  const run = () => {
    // The xref is inserted at the source drawing's base point (INSBASE ≈ model space origin).
    target.origin = src.tables.blockTable.modelSpace.origin
    copyEntities(src.tables.blockTable.modelSpace, target)
  }
  if (depth === 0) host.runDatabaseEdit(`XREF ${blockName}`, run)
  else run()
  return res
}
