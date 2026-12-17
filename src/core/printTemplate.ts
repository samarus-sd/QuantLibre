// Print templates: the standard one, the fields of their texts and the checks of a template read from a file
// (untrusted, like the rest of a project). Pure: no DOM, no engine.
import { t } from '../i18n'
import {
  type BlankText,
  type PaperRect,
  PRINT_FIELDS,
  PRINT_PAPERS,
  type PrintBlank,
  type PrintCell,
  type PrintField,
  type PrintFile,
  type PrintTemplate
} from './model'

/** Id of the standard template (not stored in the project). */
export const STANDARD_TEMPLATE_ID = 'standard'

export const PRINT_LIMITS = {
  templates: 100,
  cells: 12,
  texts: 60,
  text: 300,
  /** A logo picture, bytes. */
  logo: 2 * 1048576,
  /** A blank PDF, bytes. */
  blank: 20 * 1048576,
  /** Largest paper side, mm (A0 is 1189). */
  paperMm: 5000
}

/** The standard template, in the language of the UI: the sheet as printed before templates existed. */
export function standardTemplate(): PrintTemplate {
  return {
    id: STANDARD_TEMPLATE_ID,
    name: t('print.tpl.standard'),
    paper: 'A3',
    landscape: true,
    margin: 8,
    legend: 'bottom',
    cells: [
      { label: t('print.tb.project'), value: '{project}' },
      { label: t('print.tb.drawing'), value: '{drawing}' },
      { label: t('print.tb.sheet'), value: '{sheet}' },
      { label: t('print.tb.date'), value: '{date}' }
    ],
    titleHeight: 16,
    createdAt: ''
  }
}

/** A new template to edit: the standard one with the scale and revision cells and a footer with page numbers. */
export function newTemplate(name: string, id: string, now: string): PrintTemplate {
  const s = standardTemplate()
  return {
    ...s,
    id,
    name,
    cells: [
      ...s.cells.slice(0, 3),
      { label: t('print.tb.revision'), value: '{revision}', width: 0.5 },
      { label: t('print.tb.scale'), value: '{scale}', width: 0.6 },
      { label: t('print.tb.date'), value: '{date}', width: 0.7 }
    ],
    footer: t('print.tpl.footerDefault'),
    createdAt: now
  }
}

export type FieldValues = Partial<Record<PrintField, string>>

/** A text with its fields replaced; `{{` and `}}` write a brace. An unknown field stays as written. */
export function fillFields(text: string, values: FieldValues): string {
  return text.replace(/\{\{|\}\}|\{([a-z]+)\}/g, (m, name: string | undefined) => {
    if (m === '{{') return '{'
    if (m === '}}') return '}'
    return (PRINT_FIELDS as readonly string[]).includes(name!) ? (values[name as PrintField] ?? '') : m
  })
}

/** Fields a text uses. */
export function fieldsOf(text: string): PrintField[] {
  const out = new Set<PrintField>()
  for (const m of text.matchAll(/\{([a-z]+)\}/g)) if ((PRINT_FIELDS as readonly string[]).includes(m[1])) out.add(m[1] as PrintField)
  return [...out]
}

/** Every text of a template (for the font, which must write all of them). */
export function templateTexts(tpl: PrintTemplate): string[] {
  if (tpl.blank) return tpl.blank.texts.map(x => x.text)
  return [...tpl.cells.flatMap(c => [c.label, c.value]), tpl.header ?? '', tpl.footer ?? '']
}

/** Files a template needs (logo, blank). */
export function templateFiles(tpl: PrintTemplate): PrintFile[] {
  return [tpl.logo, tpl.blank].filter((f): f is PrintFile | PrintBlank => !!f)
}

// ------------------------------------------------------------------------------------------ checks
/** A failed check: `path` names the place, `what` says what is wrong (i18n text). */
export type Fail = (path: string, what: string) => never

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * A print template read from a file: every field checked, numbers kept within sensible limits, texts cut to
 * their limit. Throws through `fail` for what cannot be used.
 */
export function readPrintTemplate(v: unknown, path: string, fail: Fail): PrintTemplate {
  if (!isObj(v)) fail(path, t('val.object'))
  const x = v as Record<string, unknown>
  const s = (u: unknown, p: string, max = PRINT_LIMITS.text): string => {
    if (typeof u !== 'string') fail(`${path}.${p}`, t('val.string'))
    return (u as string).slice(0, max)
  }
  const optS = (u: unknown, p: string) => (u === undefined ? undefined : s(u, p) || undefined)
  const n = (u: unknown, p: string, lo: number, hi: number): number => {
    if (typeof u !== 'number' || !Number.isFinite(u)) fail(`${path}.${p}`, t('val.number'))
    return Math.min(hi, Math.max(lo, u as number))
  }
  const list = (u: unknown, p: string, max: number): unknown[] => {
    if (!Array.isArray(u)) fail(`${path}.${p}`, t('val.array'))
    if ((u as unknown[]).length > max) fail(`${path}.${p}`, t('val.tooMany'))
    return u as unknown[]
  }
  const file = (u: unknown, p: string): PrintFile => {
    if (!isObj(u)) fail(`${path}.${p}`, t('val.object'))
    const f = u as Record<string, unknown>
    const fileId = s(f.fileId, `${p}.fileId`)
    if (!/^[0-9a-f]{64}$/.test(fileId)) fail(`${path}.${p}.fileId`, t('val.string'))
    return { fileId, name: s(f.name, `${p}.name`, 260), size: n(f.size, `${p}.size`, 0, PRINT_LIMITS.blank) }
  }
  const rect = (u: unknown, p: string, wMm: number, hMm: number): PaperRect => {
    if (!isObj(u)) fail(`${path}.${p}`, t('val.object'))
    const r = u as Record<string, unknown>
    const x0 = n(r.x, `${p}.x`, 0, wMm)
    const y0 = n(r.y, `${p}.y`, 0, hMm)
    const w = n(r.w, `${p}.w`, 0, wMm - x0)
    const h = n(r.h, `${p}.h`, 0, hMm - y0)
    if (!(w >= 5 && h >= 5)) fail(`${path}.${p}`, t('val.positive'))
    return { x: x0, y: y0, w, h }
  }
  const paper = x.paper
  if (typeof paper !== 'string' || !(PRINT_PAPERS as readonly string[]).includes(paper)) fail(`${path}.paper`, t('val.oneOf', { list: PRINT_PAPERS.join(', ') }))
  const legend = x.legend
  if (legend !== 'bottom' && legend !== 'right' && legend !== 'none') fail(`${path}.legend`, t('val.oneOf', { list: 'bottom, right, none' }))
  const cells: PrintCell[] = list(x.cells ?? [], 'cells', PRINT_LIMITS.cells).map((c, i) => {
    if (!isObj(c)) fail(`${path}.cells[${i}]`, t('val.object'))
    const y = c as Record<string, unknown>
    const cell: PrintCell = { label: s(y.label ?? '', `cells[${i}].label`), value: s(y.value ?? '', `cells[${i}].value`) }
    if (y.width !== undefined) {
      const w = n(y.width, `cells[${i}].width`, 0.1, 10)
      if (w !== 1) cell.width = w
    }
    return cell
  })
  const tpl: PrintTemplate = {
    id: s(x.id, 'id', 100),
    name: s(x.name, 'name', 200).trim() || '?',
    paper: paper as PrintTemplate['paper'],
    landscape: x.landscape === true,
    margin: n(x.margin, 'margin', 0, 50),
    legend: legend as PrintTemplate['legend'],
    cells,
    titleHeight: n(x.titleHeight, 'titleHeight', 6, 80),
    createdAt: typeof x.createdAt === 'string' ? x.createdAt.slice(0, 40) : ''
  }
  if (!tpl.id) fail(`${path}.id`, t('val.string'))
  if (x.logo !== undefined) tpl.logo = file(x.logo, 'logo')
  const header = optS(x.header, 'header')
  const footer = optS(x.footer, 'footer')
  if (header) tpl.header = header
  if (footer) tpl.footer = footer
  if (x.blank !== undefined) {
    if (!isObj(x.blank)) fail(`${path}.blank`, t('val.object'))
    const b = x.blank as Record<string, unknown>
    const widthMm = n(b.widthMm, 'blank.widthMm', 20, PRINT_LIMITS.paperMm)
    const heightMm = n(b.heightMm, 'blank.heightMm', 20, PRINT_LIMITS.paperMm)
    const page = n(b.page ?? 0, 'blank.page', 0, 9999)
    const blank: PrintBlank = {
      ...file(b, 'blank'),
      page: Math.floor(page),
      widthMm,
      heightMm,
      drawing: rect(b.drawing, 'blank.drawing', widthMm, heightMm),
      texts: list(b.texts ?? [], 'blank.texts', PRINT_LIMITS.texts).map((u, i): BlankText => {
        if (!isObj(u)) fail(`${path}.blank.texts[${i}]`, t('val.object'))
        const y = u as Record<string, unknown>
        const bt: BlankText = {
          x: n(y.x, `blank.texts[${i}].x`, 0, widthMm),
          y: n(y.y, `blank.texts[${i}].y`, 0, heightMm),
          size: n(y.size, `blank.texts[${i}].size`, 3, 72),
          text: s(y.text, `blank.texts[${i}].text`)
        }
        if (y.align === 'center' || y.align === 'right') bt.align = y.align
        if (y.bold === true) bt.bold = true
        return bt
      })
    }
    if (b.legend !== undefined) blank.legend = rect(b.legend, 'blank.legend', widthMm, heightMm)
    tpl.blank = blank
  }
  return tpl
}

// ------------------------------------------------------------------------------- template files
export const TEMPLATE_FILE_FORMAT = 'quantlibre-print-template'

/** What kind of file a template file is: a picture (logo) or a PDF (blank); undefined — neither. */
export function printFileKind(data: Uint8Array): 'png' | 'jpg' | 'pdf' | undefined {
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'png'
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpg'
  // "%PDF-" within the first kilobyte (some writers put bytes before it)
  const head = String.fromCharCode(...data.subarray(0, 1024))
  if (head.includes('%PDF-')) return 'pdf'
  return undefined
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>)
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('')
}

function toBase64(data: Uint8Array): string {
  let s = ''
  for (let i = 0; i < data.length; i += 0x8000) s += String.fromCharCode(...data.subarray(i, i + 0x8000))
  return btoa(s)
}

function fromBase64(s: string): Uint8Array {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** A template with its logo and blank as one JSON file, to carry it to another project. */
export function templateFileJson(tpl: PrintTemplate, files: Map<string, Uint8Array>): string {
  const list = templateFiles(tpl)
    .filter(f => files.has(f.fileId))
    .map(f => ({ fileId: f.fileId, name: f.name, data: toBase64(files.get(f.fileId)!) }))
  return JSON.stringify({ format: TEMPLATE_FILE_FORMAT, version: 1, template: tpl, files: list }, null, 1)
}

/**
 * A template file read back (untrusted): the template checked like one of a project, each of its files checked
 * against its SHA-256, size and kind. Throws a readable error.
 */
export async function readTemplateFile(text: string): Promise<{ template: PrintTemplate; files: { fileId: string; name: string; data: Uint8Array }[] }> {
  const bad = (what: string): never => {
    throw new Error(t('print.tpl.badFile', { what }))
  }
  if (text.length > 40 * 1048576) bad(t('val.tooLong'))
  let o: Record<string, unknown>
  try {
    o = JSON.parse(text) as Record<string, unknown>
  } catch {
    return bad('JSON')
  }
  if (!isObj(o) || o.format !== TEMPLATE_FILE_FORMAT || o.version !== 1) bad('format')
  const template = readPrintTemplate(o.template, 'template', (path, what) => bad(`${path}: ${what}`))
  const given = Array.isArray(o.files) ? (o.files as unknown[]).slice(0, 4) : []
  const files: { fileId: string; name: string; data: Uint8Array }[] = []
  for (const need of templateFiles(template)) {
    const f = given.find(x => isObj(x) && x.fileId === need.fileId) as Record<string, unknown> | undefined
    if (!f || typeof f.data !== 'string') bad(need.name)
    let data: Uint8Array
    try {
      data = fromBase64(f!.data as string)
    } catch {
      return bad(need.name)
    }
    const kind = printFileKind(data)
    const isBlank = need === template.blank
    if (isBlank ? kind !== 'pdf' || data.length > PRINT_LIMITS.blank : (kind !== 'png' && kind !== 'jpg') || data.length > PRINT_LIMITS.logo) bad(need.name)
    if ((await sha256Hex(data)) !== need.fileId) bad(need.name)
    files.push({ fileId: need.fileId, name: need.name, data })
  }
  return { template, files }
}
