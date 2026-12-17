// Project package ".quantlibre": one zip with the project, the files of all its drawings (every
// revision), its BOQ templates and the files of its print templates (logos, blanks), to move a project between computers and browsers. A package is
// untrusted: only known entry names, limited sizes and counts, every file checked against its SHA-256.
import { packageExtension } from './fileKinds'
import { strFromU8, strToU8, Unzip, UnzipInflate, zipSync, type Zippable } from 'fflate'

import { t } from '../i18n'

export const PACKAGE_FORMAT = 'quantlibre-package'
export const PACKAGE_EXT = '.quantlibre'

export interface PackageManifest {
  format: typeof PACKAGE_FORMAT
  version: 1
  createdAt: string
  files: { path: string; sha256: string; name: string; size: number }[]
}

const LIMITS = { entries: 5000, file: 512 * 1048576, project: 100 * 1048576, total: 4 * 1024 * 1048576 }
/**
 * A file entry, named by its SHA-256: a drawing (dwg, dxf, pdf, png, jpg), a BOQ template (xlsx) or a file of a
 * print template (a logo or a blank: pdf, png, jpg).
 */
const FILE = /^(?:drawings\/([0-9a-f]{64})\.(dwg|dxf|pdf|png|jpg)|boq\/([0-9a-f]{64})\.(xlsx)|print\/([0-9a-f]{64})\.(pdf|png|jpg))$/

export type PackageFileKind = 'drawing' | 'boq' | 'print'

/** Extension of a print template file in a package. */
function printExtension(name: string): 'pdf' | 'png' | 'jpg' {
  const e = name.toLowerCase().split('.').pop()
  return e === 'pdf' ? 'pdf' : e === 'png' ? 'png' : 'jpg'
}

async function sha256(data: Uint8Array): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>)
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Build a package: the project JSON, the drawing files (stored, DWG does not compress), the BOQ templates
 * and, when given, the computed quantities (quantities.json, for other programs; ignored when opening).
 */
export function buildPackage(
  projectJson: string,
  files: { sha256: string; name: string; data: Uint8Array; kind?: PackageFileKind }[],
  quantitiesJson?: string
): Uint8Array {
  const manifest: PackageManifest = { format: PACKAGE_FORMAT, version: 1, createdAt: new Date().toISOString(), files: [] }
  const zip: Zippable = { 'project.json': [strToU8(projectJson), { level: 6 }] }
  if (quantitiesJson) zip['quantities.json'] = [strToU8(quantitiesJson), { level: 6 }]
  for (const f of files) {
    const boq = f.kind === 'boq'
    const path = boq ? `boq/${f.sha256}.xlsx` : f.kind === 'print' ? `print/${f.sha256}.${printExtension(f.name)}` : `drawings/${f.sha256}.${packageExtension(f.name)}`
    if (zip[path]) continue
    zip[path] = [f.data, { level: boq || f.kind === 'print' ? 6 : 0 }]
    manifest.files.push({ path, sha256: f.sha256, name: f.name.slice(0, 260), size: f.data.byteLength })
  }
  zip['manifest.json'] = [strToU8(JSON.stringify(manifest, null, 1)), { level: 6 }]
  return zipSync(zip)
}

export interface OpenedPackage {
  projectJson: string
  files: { sha256: string; name: string; data: Uint8Array; kind: PackageFileKind }[]
}

class PackageError extends Error {}
const fail = (what: string): never => {
  throw new PackageError(t('pkg.invalid', { what }))
}

export type PackageLimits = typeof LIMITS

/**
 * Unpack the allowed entries, counting the bytes actually produced: the sizes written in a zip are
 * claims of its author, so a "zip bomb" with small declared sizes stops at the limit instead of
 * filling the memory.
 */
function unpack(zip: Uint8Array, limits: PackageLimits): Record<string, Uint8Array> {
  // a zip starts with a local file header "PK\x03\x04"
  if (zip.length < 4 || zip[0] !== 0x50 || zip[1] !== 0x4b || zip[2] !== 0x03 || zip[3] !== 0x04) fail(t('pkg.notZip'))
  const out: Record<string, Uint8Array> = {}
  let entries = 0
  let total = 0
  let error: unknown
  const unzip = new Unzip()
  unzip.register(UnzipInflate)
  unzip.onfile = f => {
    if (error) return
    const skip = () => {
      f.ondata = () => undefined
      f.terminate()
    }
    try {
      if (++entries > limits.entries) fail(t('val.tooMany'))
      const ok = f.name === 'project.json' || f.name === 'manifest.json' || FILE.test(f.name)
      if (!ok || out[f.name]) return skip() // unknown entries are ignored, not extracted
      const max = f.name.endsWith('.json') ? limits.project : limits.file
      const chunks: Uint8Array[] = []
      let size = 0
      f.ondata = (err, chunk, final) => {
        if (error) return
        if (err) {
          error = err
          return
        }
        size += chunk.length
        total += chunk.length
        if (size > max) error = new PackageError(t('pkg.invalid', { what: f.name }))
        else if (total > limits.total) error = new PackageError(t('pkg.invalid', { what: t('val.tooMany') }))
        if (error) return f.terminate()
        chunks.push(chunk)
        if (final) {
          const data = new Uint8Array(size)
          let at = 0
          for (const c of chunks) {
            data.set(c, at)
            at += c.length
          }
          out[f.name] = data
        }
      }
      f.start()
    } catch (e) {
      error = e
      skip()
    }
  }
  try {
    unzip.push(zip, true)
  } catch (e) {
    error ??= e
  }
  if (error instanceof PackageError) throw error
  if (error) fail(t('pkg.notZip'))
  return out
}

/** Read and check a package. Throws a readable error for anything unexpected. */
export async function readPackage(zip: Uint8Array, limits: Partial<PackageLimits> = {}): Promise<OpenedPackage> {
  const raw = unpack(zip, { ...LIMITS, ...limits })
  const manifestRaw = raw['manifest.json']
  const projectRaw = raw['project.json']
  if (!manifestRaw || !projectRaw) fail('manifest.json / project.json')
  let manifest: PackageManifest
  try {
    manifest = JSON.parse(strFromU8(manifestRaw)) as PackageManifest
  } catch {
    return fail('manifest.json')
  }
  if (manifest?.format !== PACKAGE_FORMAT || manifest.version !== 1 || !Array.isArray(manifest.files)) fail('manifest.json')
  const files: OpenedPackage['files'] = []
  for (const f of manifest.files.slice(0, LIMITS.entries)) {
    const m = typeof f?.path === 'string' ? FILE.exec(f.path) : null
    if (!m || f.sha256 !== (m[1] ?? m[3] ?? m[5])) fail(String(f?.path ?? '?'))
    const data = raw[f.path]
    if (!data) fail(f.path)
    // the content must be the file the project refers to
    if ((await sha256(data)) !== f.sha256) fail(t('pkg.badHash', { name: String(f.name ?? f.path) }))
    const name = typeof f.name === 'string' && f.name.length <= 260 ? f.name.replace(/[\\/]/g, '_') : `${f.sha256}.${m![2] ?? m![4] ?? m![6]}`
    files.push({ sha256: f.sha256, name, data, kind: m![3] ? 'boq' : m![5] ? 'print' : 'drawing' })
  }
  return { projectJson: strFromU8(projectRaw), files }
}

export { PackageError }
