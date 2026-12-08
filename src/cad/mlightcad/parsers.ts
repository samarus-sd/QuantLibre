// DWG parser registration. Kept in its own module on purpose:
// LibreDWG is GPL-3.0, everything else in the engine is MIT. Replacing the parser
// (e.g. with a commercial one, or a separate engine) touches only this file.
// DXF is parsed by @mlightcad/data-model itself (MIT) and needs no registration.
import { type AcDbDatabase, AcDbDatabaseConverterManager, AcDbFileType, type AcDbParsingTaskResult } from '@mlightcad/data-model'
import { AcDbLibreDwgConverter } from '@mlightcad/libredwg-converter'

import { cacheKey, getParsed, hasParsed, putParsed } from './parseCache'
import { normalizeModel } from './ocs'
import { markUnloadedXref } from './xref'

/** Parser identity in cache keys: a new parser version (or a change of its patch) re-parses every drawing. */
const PARSER_VERSION = 'libredwg-converter@3.16.17+xref/libredwg-web@0.9.10'

/**
 * A read-ahead (`prefetchParse`) not taken yet. Its result is in the cache (kept there until taken), or in `job`
 * if the cache refused it. `cancel` drops it unless its parse has started; false when it has.
 */
interface ReadAhead {
  job: Promise<AcDbParsingTaskResult<never> | undefined>
  cancel(): boolean
}
const ahead = new Map<string, ReadAhead>()
const notTaken = (key: string) => ahead.has(key)
/** Read-aheads running now, and the ones waiting for a worker (told whether they got one). */
let running = 0
const waiting: ((got: boolean) => void)[] = []
function releaseWorker(): void {
  const next = waiting.shift()
  if (next) next(true)
  else running--
}
/** Changes when another drawing is opened. */
let generation = 0
/**
 * Each parse starts a worker with its own WebAssembly memory (LibreDWG commits 1 GB up front), so files are
 * read ahead one at a time, besides the drawing being opened.
 */
const MAX_AHEAD = 1

/** Block records of a parse result: the fields read here (the parser's own types are not imported). */
interface RawBlockRecord {
  name: string
  flags?: number
  /** Set by the parser worker (see `patches/`): an external reference unloaded in the drawing. */
  isUnloaded?: boolean
  /** Set by the parser worker: the path of an external reference's file as saved in the drawing. */
  xrefPathName?: string
}
interface RawModel {
  tables?: { BLOCK_RECORD?: { entries?: RawBlockRecord[] } }
}

/** External references named in a parse result: name, saved path, and whether the drawing has them unloaded. */
export interface ParsedXref {
  name: string
  path: string
  unloaded: boolean
}

function xrefsOf(model: unknown): ParsedXref[] {
  const out: ParsedXref[] = []
  for (const r of (model as RawModel)?.tables?.BLOCK_RECORD?.entries ?? [])
    if ((r.flags ?? 0) & 4) out.push({ name: r.name, path: typeof r.xrefPathName === 'string' ? r.xrefPathName : '', unloaded: r.isUnloaded === true })
  return out
}

/** Called with the external references of each DWG parsed (before its conversion), while set. */
let onParsed: ((xrefs: ParsedXref[]) => void) | undefined
export function setParsedListener(fn: ((xrefs: ParsedXref[]) => void) | undefined): void {
  onParsed = fn
}

/**
 * LibreDWG converter that keeps the parse result of each file (by content) in a local cache:
 * opening the same drawing again skips the parse, the slowest part of opening. A file can be parsed ahead
 * (`prefetchParse`) in a worker of its own while another drawing is converted.
 */
class CachedLibreDwgConverter extends AcDbLibreDwgConverter {
  protected override async parse(data: ArrayBuffer, timeout?: number): Promise<AcDbParsingTaskResult<never>> {
    // hash first: the parser may transfer the buffer to its worker
    const key = await cacheKey(data, PARSER_VERSION).catch(() => undefined)
    let res: AcDbParsingTaskResult<never> | undefined
    const early = key ? ahead.get(key) : undefined
    if (key && early) {
      ahead.delete(key)
      // still waiting for a worker: parsed here at once instead
      if (!early.cancel()) res = await early.job.catch(() => undefined)
    }
    if (!res?.model && key) res = await getParsed<AcDbParsingTaskResult<never>>(key)
    if (!res?.model) {
      res = (await super.parse(data, timeout)) as AcDbParsingTaskResult<never>
      // stored (cloned) before the conversion uses the result
      if (key && res?.model) await putParsed(key, res, data.byteLength, notTaken)
    }
    if (res?.model) {
      // entities with the extrusion −Z into world coordinates (the converter handles them only partly)
      normalizeModel(res.model)
      if (onParsed) {
        const xrefs = xrefsOf(res.model)
        if (xrefs.length) onParsed(xrefs)
      }
    }
    return res
  }

  /** Parse in a worker now; the result waits (in the cache) for the conversion that asks for the same file. */
  async parseAhead(data: ArrayBuffer): Promise<void> {
    const key = await cacheKey(data, PARSER_VERSION).catch(() => undefined)
    if (!key || ahead.has(key)) return
    const gen = generation
    let state: 'waiting' | 'running' | 'cancelled' = 'waiting'
    let wake: ((got: boolean) => void) | undefined
    const cancelled = () => state === 'cancelled'
    const job = (async () => {
      if ((await hasParsed(key)) || gen !== generation || cancelled()) return undefined
      const got = running < MAX_AHEAD ? (running++, true) : await new Promise<boolean>(r => waiting.push((wake = r)))
      if (!got) return undefined
      if (cancelled()) {
        releaseWorker()
        return undefined
      }
      state = 'running'
      try {
        // the worker may take the buffer: the copy is parsed
        const res = (await super.parse(data.slice(0))) as AcDbParsingTaskResult<never>
        if (res?.model && (await putParsed(key, res, data.byteLength, notTaken))) return undefined
        return res
      } finally {
        releaseWorker()
      }
    })()
    const cancel = () => {
      if (state === 'running') return false
      state = 'cancelled'
      const i = wake ? waiting.indexOf(wake) : -1
      if (i >= 0) waiting.splice(i, 1)[0](false)
      return true
    }
    ahead.set(key, { job, cancel })
    await job.catch(() => undefined)
  }

  protected override processBlockTables(model: never, db: AcDbDatabase): void {
    super.processBlockTables(model, db)
    for (const x of xrefsOf(model)) {
      const btr = db.tables.blockTable.getAt(x.name)
      if (!btr) continue
      if (x.path && !btr.pathName) btr.pathName = x.path
      // An xref unloaded in the drawing is shown by AutoCAD as nothing: remember it on its block record.
      if (x.unloaded) markUnloadedXref(btr)
    }
  }
}

let converter: CachedLibreDwgConverter | undefined

export function registerDwgParser(parserWorkerUrl: string): void {
  if (converter) return
  converter = new CachedLibreDwgConverter({
    convertByEntityType: false,
    useWorker: true,
    parserWorkerUrl
  })
  AcDbDatabaseConverterManager.instance.register(AcDbFileType.DWG, converter)
}

/**
 * Start parsing a DWG file in a worker of its own: a later read of the same file (by content) takes the
 * result instead of parsing. Resolves when the parse is done (or not needed); never rejects.
 */
export function prefetchParse(fileName: string, data: ArrayBuffer): Promise<void> {
  if (!converter || !fileName.toLowerCase().endsWith('.dwg')) return Promise.resolve()
  return converter.parseAhead(data).catch(() => undefined)
}

/** Forget read-aheads not used, and the ones still waiting for a worker (another drawing is opened). */
export function dropPrefetched(): void {
  generation++
  ahead.clear()
  for (const wake of waiting.splice(0)) wake(false)
}
