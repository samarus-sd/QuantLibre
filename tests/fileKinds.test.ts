import { describe, expect, it } from 'vitest'

import { drawingKind, extensionOf, imageDpi, imageHeader, isDrawingFileName, packageExtension, pdfPageName, shownImageSize, stripDrawingExtension } from '../src/core/fileKinds'
import { setLocale } from '../src/i18n'
import { projectFromJson, projectToJson } from '../src/core/exchange'
import { buildPackage, readPackage } from '../src/core/package'
import { emptyProject, ProjectStore } from '../src/core/project'

async function sha(data: Uint8Array) {
  const h = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>)
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** A PNG signature and a pHYs chunk (CRC not checked by the reader). */
function png(ppm: number, unit = 1, before: number[][] = []): Uint8Array {
  const u32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]
  const chunk = (type: string, data: number[]) => [...u32(data.length), ...[...type].map(c => c.charCodeAt(0)), ...data, 0, 0, 0, 0]
  const ihdr = chunk('IHDR', [...u32(10), ...u32(10), 8, 2, 0, 0, 0])
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...ihdr, ...before.flat(), ...chunk('pHYs', [...u32(ppm), ...u32(ppm), unit]), ...chunk('IDAT', [1, 2, 3])])
}

/** A JPEG with a JFIF APP0 segment. */
function jfif(unit: number, density: number): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, unit, density >> 8, density & 255, density >> 8, density & 255, 0, 0, 0xff, 0xda, 0, 2])
}

/** A JPEG with an EXIF APP1 segment (big-endian TIFF header, one IFD with XResolution and ResolutionUnit). */
function exif(res: number, unit: number, le = false): Uint8Array {
  const u16 = (v: number) => (le ? [v & 255, v >> 8] : [v >> 8, v & 255])
  const u32 = (v: number) => (le ? [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255] : [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255])
  // header (8) + count (2) + 2 entries (24) + next IFD (4) = 38, then the rational
  const tiff = [...(le ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(8), ...u16(2), ...u16(0x011a), ...u16(5), ...u32(1), ...u32(38), ...u16(0x0128), ...u16(3), ...u32(1), ...u16(unit), 0, 0, ...u32(0), ...u32(res), ...u32(1)]
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]
  const len = body.length + 2
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 255, ...body, 0xff, 0xda, 0, 2])
}

describe('drawing file kinds', () => {
  it('tells DWG / DXF, PDF and pictures apart by the extension', () => {
    expect(drawingKind('A-101.DWG')).toBe('cad')
    expect(drawingKind('a.dxf')).toBe('cad')
    expect(drawingKind('Set.pdf')).toBe('pdf')
    expect(drawingKind('scan.JPEG')).toBe('image')
    expect(drawingKind('scan.png')).toBe('image')
    // opened and packed as a DWG: compared like one
    expect(drawingKind('plan.tif')).toBe('cad')
    expect(drawingKind('noext')).toBe('cad')
    expect(isDrawingFileName('plan.tif')).toBe(false)
    expect(isDrawingFileName('Set.PDF')).toBe(true)
    expect(extensionOf('a.b.PDF')).toBe('pdf')
  })

  it('keeps the kind in a package and strips the extension for names', () => {
    expect(packageExtension('x.jpeg')).toBe('jpg')
    expect(packageExtension('x.PDF')).toBe('pdf')
    expect(packageExtension('x.dxf')).toBe('dxf')
    expect(packageExtension('weird')).toBe('dwg')
    expect(stripDrawingExtension('A-101 GA.pdf')).toBe('A-101 GA')
    expect(stripDrawingExtension('notes.txt')).toBe('notes.txt')
  })

  it('a package carries PDF files and pictures', async () => {
    const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 1, 2])
    const pic = jfif(1, 300)
    const st = new ProjectStore(emptyProject('Pkg'))
    const [hp, hi] = [await sha(pdf), await sha(pic)]
    st.addDrawing({ name: 'Set.pdf', fileId: hp, size: pdf.byteLength })
    st.addDrawing({ name: 'Scan.jpeg', fileId: hi, size: pic.byteLength })
    const zip = buildPackage(projectToJson(st.project), [
      { sha256: hp, name: 'Set.pdf', data: pdf },
      { sha256: hi, name: 'Scan.jpeg', data: pic }
    ])
    const back = await readPackage(zip)
    expect(back.files.map(f => f.name).sort()).toEqual(['Scan.jpeg', 'Set.pdf'])
    expect(projectFromJson(back.projectJson).drawings.map(d => d.name).sort()).toEqual(['Scan.jpeg', 'Set.pdf'])
  })
})

describe('resolution of a picture', () => {
  it('PNG pHYs in pixels per metre', () => {
    expect(imageDpi(png(11811))).toBeCloseTo(300, 0) // 300 dpi
    expect(imageDpi(png(3780))).toBeCloseTo(96, 0)
    expect(imageDpi(png(11811, 0))).toBeUndefined() // aspect ratio only
    expect(imageDpi(png(11811, 1, [[0, 0, 0, 1, 0x74, 0x45, 0x58, 0x74, 65, 0, 0, 0, 0]]))).toBeCloseTo(300, 0) // after another chunk
  })

  it('JPEG JFIF density in inches or centimetres, EXIF resolution', () => {
    expect(imageDpi(jfif(1, 200))).toBe(200)
    expect(imageDpi(jfif(2, 118))).toBeCloseTo(299.72, 1)
    expect(imageDpi(jfif(0, 1))).toBeUndefined() // aspect ratio only
    expect(imageDpi(exif(300, 2))).toBe(300)
    expect(imageDpi(exif(300, 2, true))).toBe(300)
    expect(imageDpi(exif(118, 3))).toBeCloseTo(299.72, 1)
  })

  it('nothing or nonsense: no resolution, no exception', () => {
    expect(imageDpi(new Uint8Array())).toBeUndefined()
    expect(imageDpi(new Uint8Array([0xff, 0xd8, 0xff]))).toBeUndefined()
    expect(imageDpi(png(1))).toBeUndefined() // 0.0254 dpi
    expect(imageDpi(png(0xffffffff))).toBeUndefined()
    const junk = new Uint8Array(4096).map((_, i) => (i * 37) & 255)
    junk.set([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff], 0)
    expect(() => imageDpi(junk)).not.toThrow()
  })
})

/** A JPEG: an optional EXIF orientation, a frame header of `w` × `h`, the start of the scan. */
function jpeg(w: number, h: number, orientation?: number, sof = 0xc2): Uint8Array {
  const parts: number[] = [0xff, 0xd8]
  if (orientation) {
    // big-endian TIFF header, one IFD with the orientation (SHORT, in the entry itself)
    const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]
    const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]
    parts.push(0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255, ...body)
  }
  // a quantisation table before the frame (skipped), then the frame: precision, height, width, 1 component
  parts.push(0xff, 0xdb, 0, 4, 0, 0)
  parts.push(0xff, sof, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0)
  parts.push(0xff, 0xda, 0, 2)
  return new Uint8Array(parts)
}

describe('sheet names of a PDF', () => {
  it('are the same in every language (measurements keep them)', () => {
    setLocale('ru')
    try {
      expect(pdfPageName(2)).toBe('Page 2')
      expect(pdfPageName(3, 'A-101')).toBe('Page 3 (A-101)')
      expect(pdfPageName(4, '4')).toBe('Page 4')
    } finally {
      setLocale('en')
    }
  })
})

describe('size of a picture before it is decoded', () => {
  it('reads the size of a PNG and of a JPEG, and the EXIF orientation', () => {
    expect(imageHeader(png(3780))).toEqual({ width: 10, height: 10, orientation: 1 })
    expect(imageHeader(jpeg(4000, 3000))).toEqual({ width: 4000, height: 3000, orientation: 1 })
    expect(imageHeader(jpeg(4000, 3000, 6, 0xc0))).toEqual({ width: 4000, height: 3000, orientation: 6 })
    // a phone photo held upright: stored sideways, shown turned
    expect(shownImageSize({ width: 4000, height: 3000, orientation: 6 })).toEqual({ width: 3000, height: 4000 })
    expect(shownImageSize({ width: 4000, height: 3000, orientation: 3 })).toEqual({ width: 4000, height: 3000 })
  })

  it('a huge size claimed by a small file is read as claimed (refused before decoding)', () => {
    const h = imageHeader(jpeg(65535, 65535))!
    expect(h.width * h.height).toBeGreaterThan(4e9)
  })

  it('anything else is not a picture', () => {
    expect(imageHeader(new Uint8Array())).toBeUndefined()
    expect(imageHeader(new Uint8Array([0x25, 0x50, 0x44, 0x46, 1, 2]))).toBeUndefined()
    expect(imageHeader(jpeg(0, 10))).toBeUndefined()
    expect(imageHeader(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toBeUndefined() // scan before any frame
    const junk = new Uint8Array(4096).map((_, i) => (i * 37) & 255)
    junk.set([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff], 0)
    expect(() => imageHeader(junk)).not.toThrow()
  })
})
