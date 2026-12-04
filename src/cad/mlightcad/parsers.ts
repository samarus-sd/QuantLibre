// DWG parser registration. Kept in its own module on purpose:
// LibreDWG is GPL-3.0, everything else in the engine is MIT. Replacing the parser
// (e.g. with a commercial one, or ODA DrawingWeb as a separate engine) touches only this file.
// DXF is parsed by @mlightcad/data-model itself (MIT) and needs no registration.
import { AcDbDatabaseConverterManager, AcDbFileType, type AcDbParsingTaskResult } from '@mlightcad/data-model'
import { AcDbLibreDwgConverter } from '@mlightcad/libredwg-converter'

import { cacheKey, getParsed, putParsed } from './parseCache'
import { normalizeModel } from './ocs'

/** Parser identity in cache keys: a new parser version re-parses every drawing. */
const PARSER_VERSION = 'libredwg-converter@3.16.11/libredwg-web@0.9.7'

/**
 * LibreDWG converter that keeps the parse result of each file (by content) in a local cache:
 * opening the same drawing again skips the parse, the slowest part of opening.
 */
class CachedLibreDwgConverter extends AcDbLibreDwgConverter {
  protected override async parse(data: ArrayBuffer, timeout?: number): Promise<AcDbParsingTaskResult<never>> {
    const bytes = data.byteLength
    // hash first: the parser may transfer the buffer to its worker
    const key = await cacheKey(data, PARSER_VERSION).catch(() => undefined)
    if (key) {
      const hit = await getParsed<AcDbParsingTaskResult<never>>(key)
      if (hit?.model) {
        normalizeModel(hit.model)
        return hit
      }
    }
    const res = (await super.parse(data, timeout)) as AcDbParsingTaskResult<never>
    // stored (cloned) before the conversion uses the result
    if (key && res?.model) await putParsed(key, res, bytes)
    // entities with the extrusion −Z into world coordinates (the converter handles them only partly)
    if (res?.model) normalizeModel(res.model)
    return res
  }
}

let registered = false

export function registerDwgParser(parserWorkerUrl: string): void {
  if (registered) return
  const converter = new CachedLibreDwgConverter({
    convertByEntityType: false,
    useWorker: true,
    parserWorkerUrl
  })
  AcDbDatabaseConverterManager.instance.register(AcDbFileType.DWG, converter)
  registered = true
}
