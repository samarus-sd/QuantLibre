// An sRGB ICC profile (version 2.1, display class), written here rather than shipped as a file: the output intent
// of a PDF/A file needs one. Primaries adapted to D50 by Bradford (as in the IEC 61966-2-1 profiles), the sRGB
// tone curve as a 1024-entry table.

const tag = (s: string) => [...s].map(c => c.charCodeAt(0))

class Bytes {
  readonly out: number[] = []
  u8(...v: number[]) {
    this.out.push(...v)
    return this
  }
  u16(v: number) {
    return this.u8((v >>> 8) & 255, v & 255)
  }
  u32(v: number) {
    return this.u8((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255)
  }
  /** s15Fixed16Number. */
  fixed(v: number) {
    return this.u32(Math.round(v * 65536) | 0)
  }
  sig(s: string) {
    return this.u8(...tag(s))
  }
  pad() {
    while (this.out.length % 4) this.out.push(0)
    return this
  }
}

const D50 = [0.9642, 1.0, 0.8249]
const PRIMARIES: Record<'rXYZ' | 'gXYZ' | 'bXYZ', number[]> = {
  rXYZ: [0.4360747, 0.2225045, 0.0139322],
  gXYZ: [0.3850649, 0.7168786, 0.0971045],
  bXYZ: [0.1430804, 0.0606169, 0.7141733]
}

function xyz(v: number[]): number[] {
  const b = new Bytes().sig('XYZ ').u32(0)
  for (const c of v) b.fixed(c)
  return b.out
}

function curve(): number[] {
  const n = 1024
  const b = new Bytes().sig('curv').u32(0).u32(n)
  for (let i = 0; i < n; i++) {
    const v = i / (n - 1)
    const lin = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
    b.u16(Math.round(lin * 65535))
  }
  return b.out
}

function description(s: string): number[] {
  const b = new Bytes().sig('desc').u32(0).u32(s.length + 1).u8(...tag(s), 0)
  // no Unicode and no ScriptCode description: their counts, then the 67-byte ScriptCode field
  b.u32(0).u32(0).u16(0).u8(0)
  b.u8(...new Array(67).fill(0))
  return b.out
}

function text(s: string): number[] {
  return new Bytes().sig('text').u32(0).u8(...tag(s), 0).out
}

let cached: Uint8Array | undefined

/** The profile's bytes (the same every time). */
export function srgbIccProfile(): Uint8Array {
  if (cached) return cached.slice()
  const trc = curve()
  const tags: [string, number[]][] = [
    ['desc', description('sRGB IEC61966-2.1')],
    ['cprt', text('No copyright, use freely')],
    ['wtpt', xyz(D50)],
    ['rXYZ', xyz(PRIMARIES.rXYZ)],
    ['gXYZ', xyz(PRIMARIES.gXYZ)],
    ['bXYZ', xyz(PRIMARIES.bXYZ)],
    ['rTRC', trc]
  ]
  // the three tone curves share one table
  const table: { sig: string; offset: number; size: number }[] = []
  let offset = 128 + 4 + 12 * (tags.length + 2)
  const data = new Bytes()
  for (const [sig, body] of tags) {
    table.push({ sig, offset, size: body.length })
    data.u8(...body).pad()
    offset = 128 + 4 + 12 * (tags.length + 2) + data.out.length
  }
  const t = table.find(e => e.sig === 'rTRC')!
  table.push({ sig: 'gTRC', offset: t.offset, size: t.size }, { sig: 'bTRC', offset: t.offset, size: t.size })
  const size = 128 + 4 + 12 * table.length + data.out.length

  const head = new Bytes()
  head.u32(size).u32(0) // size, preferred CMM: none
  head.u32(0x02100000) // version 2.1
  head.sig('mntr').sig('RGB ').sig('XYZ ')
  head.u16(2026).u16(1).u16(1).u16(0).u16(0).u16(0) // date
  head.sig('acsp').u32(0).u32(0).u32(0).u32(0) // platform, flags, manufacturer, model
  head.u32(0).u32(0) // attributes
  head.u32(0) // perceptual
  for (const c of D50) head.fixed(c) // illuminant of the connection space
  head.u32(0) // creator
  head.u8(...new Array(44).fill(0)) // profile id (none in version 2) and reserved
  const tagTable = new Bytes().u32(table.length)
  for (const e of table) tagTable.sig(e.sig).u32(e.offset).u32(e.size)
  cached = Uint8Array.from([...head.out, ...tagTable.out, ...data.out])
  return cached.slice()
}
