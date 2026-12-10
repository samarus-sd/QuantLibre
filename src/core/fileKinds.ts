// Kinds of files that can be a drawing of a project: CAD drawings, PDF sets and pictures (scans, photos of plans).
// Pure: no DOM, no engine.

/** cad — DWG / DXF; pdf — a PDF whose pages are the sheets; image — one picture, one sheet. */
export type DrawingFileKind = 'cad' | 'pdf' | 'image'

const KINDS: Record<string, DrawingFileKind> = {
  dwg: 'cad',
  dxf: 'cad',
  pdf: 'pdf',
  png: 'image',
  jpg: 'image',
  jpeg: 'image'
}

/** Extensions accepted as drawings, with the dot (for file inputs and messages). */
export const DRAWING_EXTENSIONS = Object.keys(KINDS).map(e => `.${e}`)

/** Extension of a file name, lower case, without the dot ('' when none). */
export function extensionOf(name: string): string {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(name)
  return m ? m[1].toLowerCase() : ''
}

/** Can a file be a drawing, by its name (one of `DRAWING_EXTENSIONS`)? */
export function isDrawingFileName(name: string): boolean {
  return extensionOf(name) in KINDS
}

/**
 * What a drawing's file is by its name. A name without one of the known extensions is a DWG: that is how such a
 * file is opened and packed (`packageExtension`), so it is compared like one too.
 */
export function drawingKind(name: string): DrawingFileKind {
  return KINDS[extensionOf(name)] ?? 'cad'
}

/** Extension under which a drawing file is kept in a project package (`drawings/<sha256>.<ext>`). */
export function packageExtension(name: string): string {
  const ext = extensionOf(name)
  if (ext === 'jpeg') return 'jpg'
  return KINDS[ext] ? ext : 'dwg'
}

/** Name of the file without a drawing extension ("A-101.pdf" → "A-101"). */
export function stripDrawingExtension(name: string): string {
  return isDrawingFileName(name) ? name.replace(/\.[A-Za-z0-9]{1,8}$/, '') : name
}

/** Sheet names of PDF pages and of a picture: not translated, like DWG layout names (measurements store them). */
export function pdfPageName(n: number, label?: string): string {
  return label && label !== String(n) ? `Page ${n} (${label})` : `Page ${n}`
}
export const PICTURE_SHEET_NAME = 'Picture'

/** Dots per inch assumed for a picture that does not say its own. */
export const DEFAULT_IMAGE_DPI = 96

/**
 * Resolution a picture states for itself, in dots per inch: the `pHYs` chunk of a PNG, the JFIF density or
 * the EXIF X resolution of a JPEG. Undefined when the file states none (or nonsense: below 10 or above
 * 10,000 dpi). Reads only the first 256 KB; the bytes are untrusted.
 */
export function imageDpi(bytes: Uint8Array): number | undefined {
  const b = bytes.subarray(0, 256 * 1024)
  const ok = (v: number) => (Number.isFinite(v) && v >= 10 && v <= 10000 ? Math.round(v * 100) / 100 : undefined)
  const u32 = (i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0
  // PNG: signature, then chunks (length, type, data, CRC) until IDAT
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    for (let i = 8; i + 12 <= b.length; ) {
      const len = u32(i)
      const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7])
      if (type === 'pHYs' && len >= 9 && i + 17 <= b.length) {
        // pixels per unit; unit 1 = metre
        return b[i + 16] === 1 ? ok(u32(i + 8) * 0.0254) : undefined
      }
      if (type === 'IDAT' || type === 'IEND' || len > b.length) return undefined
      i += 12 + len
    }
    return undefined
  }
  // JPEG: markers until the start of the scan
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 4 <= b.length; ) {
      if (b[i] !== 0xff) return undefined
      const marker = b[i + 1]
      if (marker === 0xd9 || marker === 0xda) return undefined
      const len = (b[i + 2] << 8) | b[i + 3]
      if (len < 2) return undefined
      const seg = i + 4
      if (marker === 0xe0 && len >= 14 && seg + 12 <= b.length && String.fromCharCode(b[seg], b[seg + 1], b[seg + 2], b[seg + 3]) === 'JFIF') {
        const unit = b[seg + 7]
        const x = (b[seg + 8] << 8) | b[seg + 9]
        if (unit === 1) return ok(x)
        if (unit === 2) return ok(x * 2.54)
      }
      if (marker === 0xe1 && len >= 16 && seg + len - 2 <= b.length && String.fromCharCode(b[seg], b[seg + 1], b[seg + 2], b[seg + 3]) === 'Exif') {
        const dpi = exifTags(b.subarray(seg + 6, seg + len - 2)).dpi
        if (dpi) return dpi
      }
      i += 2 + len
    }
  }
  return undefined
}

/** Size of a picture as its header gives it, and how it is to be turned to be shown (EXIF orientation). */
export interface ImageHeader {
  /** Pixels as stored. */
  width: number
  height: number
  /** EXIF orientation 1–8 (1: as stored; 5–8: turned by a quarter, width and height swap). */
  orientation: number
}

/**
 * Read the size of a PNG (IHDR) or a JPEG (its frame header) without decoding it, and the EXIF orientation of
 * a JPEG. Undefined when the bytes are neither or the header is broken. The bytes are untrusted: a small file
 * may claim a huge size — check it before decoding.
 */
export function imageHeader(b: Uint8Array): ImageHeader | undefined {
  const u32 = (i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    if (String.fromCharCode(b[12], b[13], b[14], b[15]) !== 'IHDR') return undefined
    const width = u32(16)
    const height = u32(20)
    return width && height ? { width, height, orientation: 1 } : undefined
  }
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return undefined
  let orientation = 1
  for (let i = 2; i + 4 <= b.length; ) {
    if (b[i] !== 0xff) return undefined
    const marker = b[i + 1]
    // fill bytes before a marker
    if (marker === 0xff) {
      i++
      continue
    }
    if (marker === 0xd9 || marker === 0xda) return undefined
    const len = (b[i + 2] << 8) | b[i + 3]
    if (len < 2) return undefined
    const seg = i + 4
    if (marker === 0xe1 && len >= 16 && seg + len - 2 <= b.length && String.fromCharCode(b[seg], b[seg + 1], b[seg + 2], b[seg + 3]) === 'Exif') {
      const o = exifTags(b.subarray(seg + 6, seg + len - 2)).orientation
      if (o) orientation = o
    }
    // start of frame (baseline, progressive, lossless, arithmetic; not DHT C4, JPG C8, DAC CC)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (seg + 5 > b.length) return undefined
      const height = (b[seg + 1] << 8) | b[seg + 2]
      const width = (b[seg + 3] << 8) | b[seg + 4]
      return width && height ? { width, height, orientation } : undefined
    }
    i += 2 + len
  }
  return undefined
}

/** Size of a picture as shown: turned by its orientation. */
export function shownImageSize(h: ImageHeader): { width: number; height: number } {
  return h.orientation >= 5 && h.orientation <= 8 ? { width: h.height, height: h.width } : { width: h.width, height: h.height }
}

/** X resolution (tags 0x011A, 0x0128; in dpi) and orientation (0x0112) of the first EXIF directory. */
function exifTags(t: Uint8Array): { dpi?: number; orientation?: number } {
  if (t.length < 8) return {}
  const le = t[0] === 0x49 && t[1] === 0x49
  if (!le && !(t[0] === 0x4d && t[1] === 0x4d)) return {}
  const u16 = (i: number) => (i + 2 <= t.length ? (le ? t[i] | (t[i + 1] << 8) : (t[i] << 8) | t[i + 1]) : NaN)
  const u32 = (i: number) => (i + 4 <= t.length ? (le ? (t[i] | (t[i + 1] << 8) | (t[i + 2] << 16) | (t[i + 3] << 24)) >>> 0 : ((t[i] << 24) | (t[i + 1] << 16) | (t[i + 2] << 8) | t[i + 3]) >>> 0) : NaN)
  const ifd = u32(4)
  const n = u16(ifd)
  if (!Number.isFinite(n) || n > 500) return {}
  let res: number | undefined
  let unit = 2 // inches by default
  let orientation: number | undefined
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + k * 12
    const tag = u16(e)
    if (tag === 0x011a) {
      const off = u32(e + 8)
      const num = u32(off)
      const den = u32(off + 4)
      if (den > 0) res = num / den
    } else if (tag === 0x0128) unit = u16(e + 8)
    else if (tag === 0x0112) {
      const o = u16(e + 8)
      if (o >= 1 && o <= 8) orientation = o
    }
  }
  const dpi = res === undefined ? undefined : unit === 3 ? res * 2.54 : unit === 2 ? res : undefined
  return { orientation, dpi: dpi !== undefined && dpi >= 10 && dpi <= 10000 ? Math.round(dpi * 100) / 100 : undefined }
}
