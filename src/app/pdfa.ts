// PDF/A-2b for the print: what a file needs on top of what printSheets writes — XMP metadata matching the
// document information, an sRGB output intent, a file identifier — and a check of what the app cannot vouch for
// (fonts not embedded and other content a company blank, or a drawing, can bring), told by where it is found.
import { decodePDFRawStream, PDFArray, PDFBool, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFString } from 'pdf-lib'
import { srgbIccProfile } from '../core/srgbIcc'

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** The date as the document information writes it (pdf-lib: UTC, seconds) and as XMP does. */
function isoSeconds(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

function xmp(title: string, date: Date, tool: string): string {
  const when = isoSeconds(date)
  return `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"
    xmlns:dc="http://purl.org/dc/elements/1.1/"
    xmlns:xmp="http://ns.adobe.com/xap/1.0/"
    xmlns:pdf="http://ns.adobe.com/pdf/1.3/">
   <pdfaid:part>2</pdfaid:part>
   <pdfaid:conformance>B</pdfaid:conformance>
   <dc:format>application/pdf</dc:format>
   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xml(title)}</rdf:li></rdf:Alt></dc:title>
   <xmp:CreatorTool>${xml(tool)}</xmp:CreatorTool>
   <xmp:CreateDate>${when}</xmp:CreateDate>
   <xmp:ModifyDate>${when}</xmp:ModifyDate>
   <xmp:MetadataDate>${when}</xmp:MetadataDate>
   <pdf:Producer>${xml(tool)}</pdf:Producer>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`
}

/**
 * Makes `doc` a PDF/A-2b file as far as its structure goes: title, creator, producer and dates in both the
 * document information and the XMP metadata, the sRGB output intent, the file identifier. Call last, before save.
 */
export function makePdfA(doc: PDFDocument, title: string, date: Date, tool = 'QuantLibre'): void {
  const when = new Date(Math.floor(date.getTime() / 1000) * 1000)
  doc.setTitle(title)
  doc.setCreator(tool)
  doc.setProducer(tool)
  doc.setCreationDate(when)
  doc.setModificationDate(when)
  const ctx = doc.context
  const meta = PDFRawStream.of(ctx.obj({ Type: 'Metadata', Subtype: 'XML' }), new TextEncoder().encode(xmp(title, when, tool)))
  doc.catalog.set(PDFName.of('Metadata'), ctx.register(meta))
  const icc = srgbIccProfile()
  const profile = ctx.register(ctx.flateStream(icc, { N: 3 }))
  const intent = ctx.obj({
    Type: 'OutputIntent',
    S: 'GTS_PDFA1',
    OutputConditionIdentifier: PDFString.of('sRGB IEC61966-2.1'),
    Info: PDFString.of('sRGB IEC61966-2.1'),
    RegistryName: PDFString.of('http://www.color.org'),
    DestOutputProfile: profile
  })
  doc.catalog.set(PDFName.of('OutputIntents'), ctx.obj([intent]))
  const id = new Uint8Array(16)
  crypto.getRandomValues(id)
  const hex = [...id].map(b => b.toString(16).padStart(2, '0')).join('')
  ctx.trailerInfo.ID = ctx.obj([PDFHexString.of(hex), PDFHexString.of(hex)])
}

/** Names of the fonts the document uses without their program (not allowed in PDF/A). */
export function fontsNotEmbedded(doc: PDFDocument, which: (ref: PDFRef) => boolean = () => true): string[] {
  const out = new Set<string>()
  const name = (d: PDFDict) => String(d.get(PDFName.of('BaseFont')) ?? '?').replace(/^\//, '')
  const embedded = (desc: PDFDict | undefined) => !!desc && ['FontFile', 'FontFile2', 'FontFile3'].some(k => desc.has(PDFName.of(k)))
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!which(ref) || !(obj instanceof PDFDict) || String(obj.get(PDFName.of('Type'))) !== '/Font') continue
    const sub = String(obj.get(PDFName.of('Subtype')))
    if (sub === '/Type3' || sub === '/CIDFontType0' || sub === '/CIDFontType2') continue
    if (sub === '/Type0') {
      const kids = obj.lookupMaybe(PDFName.of('DescendantFonts'), PDFArray)
      const kid = kids?.size() ? kids.lookup(0) : undefined
      const desc = kid instanceof PDFDict ? kid.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict) : undefined
      if (!embedded(desc)) out.add(name(obj))
      continue
    }
    if (!embedded(obj.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict))) out.add(name(obj))
  }
  return [...out]
}

/** What, besides fonts, keeps a file from being PDF/A-2b (content of a blank or of a drawing). */
export type PdfaBreak = 'cmyk' | 'lzw' | 'transfer' | 'interpolate' | 'postscript'

const CMYK_OP = /(?:^|[\s\])>])(?:[-+]?(?:\d+\.?\d*|\.\d+)\s+){4}[kK](?=[\s[(/<]|$)/
const LZW = new Set(['/LZWDecode', '/LZW'])

/**
 * The checks of PDF/A-2b that the content of a blank can fail: CMYK colour (the output intent is sRGB), LZW
 * compression, transfer functions, image interpolation, PostScript. Every indirect object of the file is looked
 * at, and the content streams of pages and forms are read for `k`/`K` and `/DeviceCMYK`.
 */
export function pdfaBreaks(doc: PDFDocument, which: (ref: PDFRef) => boolean = () => true): PdfaBreak[] {
  const out = new Set<PdfaBreak>()
  const isName = (v: unknown, n: string) => v instanceof PDFName && v.asString() === n
  const walk = (v: unknown, depth = 0): void => {
    if (depth > 32) return
    if (v instanceof PDFName) {
      if (v.asString() === '/DeviceCMYK') out.add('cmyk')
    } else if (v instanceof PDFArray) {
      for (let i = 0; i < v.size(); i++) walk(v.get(i), depth + 1)
    } else if (v instanceof PDFDict) {
      for (const [k, x] of v.entries()) {
        const key = k.asString()
        if (key === '/Filter' && [x instanceof PDFArray ? x.asArray() : [x]].flat().some(f => f instanceof PDFName && LZW.has(f.asString()))) out.add('lzw')
        if ((key === '/TR' || key === '/TR2') && !isName(x, '/Default') && !isName(x, '/Identity')) out.add('transfer')
        if (key === '/Interpolate' && x instanceof PDFBool && x.asBoolean()) out.add('interpolate')
        if (key === '/Subtype' && isName(x, '/PS')) out.add('postscript')
        walk(x, depth + 1)
      }
    }
  }
  const content = new Set<PDFRawStream>()
  for (const page of doc.getPages()) {
    const c = page.node.lookup(PDFName.of('Contents'))
    const refs = c instanceof PDFArray ? c.asArray() : [page.node.get(PDFName.of('Contents'))]
    for (const r of refs) {
      const x = r instanceof PDFRef ? doc.context.lookup(r) : undefined
      if (r instanceof PDFRef && which(r) && x instanceof PDFRawStream) content.add(x)
    }
  }
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!which(ref)) continue
    if (obj instanceof PDFRawStream) {
      walk(obj.dict)
      if (isName(obj.dict.get(PDFName.of('Subtype')), '/Form')) content.add(obj)
    } else walk(obj)
  }
  for (const s of content) {
    if (out.has('cmyk')) break
    let text: string
    try {
      text = new TextDecoder('latin1').decode(decodePDFRawStream(s).decode())
    } catch {
      continue
    }
    if (text.includes('/DeviceCMYK') || CMYK_OP.test(text)) out.add('cmyk')
  }
  return [...out]
}

/** The objects reached from `root` (by reference, at any depth): an embedded page with all it uses. */
export function reachable(doc: PDFDocument, root: PDFRef): Set<string> {
  const seen = new Set<string>()
  const walk = (v: unknown): void => {
    if (v instanceof PDFRef) {
      if (seen.has(String(v))) return
      seen.add(String(v))
      const o = doc.context.lookup(v)
      if (o) walk(o instanceof PDFRawStream ? o.dict : o)
    } else if (v instanceof PDFArray) v.asArray().forEach(walk)
    else if (v instanceof PDFDict) for (const [, x] of v.entries()) walk(x)
  }
  walk(root)
  return seen
}
