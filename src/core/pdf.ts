// A minimal PDF writer for printed sheets: every page is one RGB raster (the drawing, the measurements and the
// labels composed on a canvas), kept lossless with FlateDecode and the PNG "Up" predictor, which line art
// compresses well. No fonts: text is part of the picture, so every script prints the same. Pure: no DOM.
import { zlibSync } from 'fflate'

/** Points per millimetre. */
export const PT_PER_MM = 72 / 25.4

export interface PdfPage {
  /** Page size in points. */
  widthPt: number
  heightPt: number
  /** The picture: `width × height` pixels, 3 bytes each (R, G, B), rows top to bottom. */
  width: number
  height: number
  rgb: Uint8Array
}

export interface PdfInfo {
  title?: string
  author?: string
  subject?: string
  creator?: string
  created?: Date
}

const enc = new TextEncoder()

/** A PDF text string: plain ASCII as a literal, anything else as UTF-16BE with the byte order mark. */
export function pdfString(s: string): string {
  if (/^[\x20-\x7e]*$/.test(s)) return `(${s.replace(/[\\()]/g, c => '\\' + c)})`
  let hex = 'FEFF'
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase()
  return `<${hex}>`
}

/** A PDF date, D:YYYYMMDDHHmmSSZ (UTC). */
export function pdfDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`
}

/** Rows of RGB pixels, each led by the PNG filter byte 2 ("Up": the difference from the row above). */
export function upFiltered(rgb: Uint8Array, width: number, height: number): Uint8Array {
  const stride = width * 3
  if (rgb.length !== stride * height) throw new Error('pdf: picture size')
  const out = new Uint8Array((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    const o = y * (stride + 1)
    const s = y * stride
    out[o] = 2
    if (y === 0) out.set(rgb.subarray(s, s + stride), o + 1)
    else for (let x = 0; x < stride; x++) out[o + 1 + x] = (rgb[s + x] - rgb[s - stride + x]) & 0xff
  }
  return out
}

/** A PDF of raster pages. */
export function buildPdf(pages: readonly PdfPage[], info: PdfInfo = {}): Uint8Array {
  if (!pages.length) throw new Error('pdf: no pages')
  const chunks: Uint8Array[] = []
  let size = 0
  const offsets: number[] = []
  const put = (b: Uint8Array | string) => {
    const bytes = typeof b === 'string' ? enc.encode(b) : b
    chunks.push(bytes)
    size += bytes.length
  }
  // objects: 1 catalog, 2 pages, 3 info, then per page: page, content, image
  const n = 3 + pages.length * 3
  const obj = (id: number, body: string, stream?: Uint8Array) => {
    offsets[id] = size
    put(`${id} 0 obj\n${body}\n`)
    if (stream) {
      put('stream\n')
      put(stream)
      put('\nendstream\n')
    }
    put('endobj\n')
  }
  // the second line: a comment of bytes above 127, so that tools take the file for binary
  put('%PDF-1.4\n%')
  put(new Uint8Array([0xe2, 0xe3, 0xcf, 0xd3, 0x0a]))
  const pageIds = pages.map((_, i) => 4 + i * 3)
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>')
  obj(2, `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`)
  const meta: string[] = []
  if (info.title) meta.push(`/Title ${pdfString(info.title)}`)
  if (info.author) meta.push(`/Author ${pdfString(info.author)}`)
  if (info.subject) meta.push(`/Subject ${pdfString(info.subject)}`)
  if (info.creator) meta.push(`/Creator ${pdfString(info.creator)} /Producer ${pdfString(info.creator)}`)
  meta.push(`/CreationDate ${pdfString(pdfDate(info.created ?? new Date()))}`)
  obj(3, `<< ${meta.join(' ')} >>`)
  pages.forEach((pg, i) => {
    const id = pageIds[i]
    const w = +pg.widthPt.toFixed(2)
    const h = +pg.heightPt.toFixed(2)
    const content = enc.encode(`q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`)
    const image = zlibSync(upFiltered(pg.rgb, pg.width, pg.height), { level: 6 })
    obj(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`)
    obj(id + 1, `<< /Length ${content.length} >>`, content)
    obj(
      id + 2,
      `<< /Type /XObject /Subtype /Image /Width ${pg.width} /Height ${pg.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns ${pg.width} >> /Length ${image.length} >>`,
      image
    )
  })
  const xref = size
  let table = `xref\n0 ${n + 1}\n0000000000 65535 f \n`
  for (let id = 1; id <= n; id++) table += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`
  put(table)
  put(`trailer\n<< /Size ${n + 1} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
  const out = new Uint8Array(size)
  let o = 0
  for (const c of chunks) {
    out.set(c, o)
    o += c.length
  }
  return out
}

/** Paper sizes, millimetres, portrait. */
export const PAPER_MM = {
  A4: [210, 297],
  A3: [297, 420],
  A2: [420, 594],
  A1: [594, 841],
  A0: [841, 1189],
  Letter: [215.9, 279.4],
  Tabloid: [279.4, 431.8]
} as const satisfies Record<string, readonly [number, number]>

export type PaperSize = keyof typeof PAPER_MM
