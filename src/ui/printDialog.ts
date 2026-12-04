// "Print to PDF": the sheet shown (its visible part, the whole of it, or just where its measurements are) on a
// paper page as a vector PDF, with the measurements drawn over it in their groups' colours, their labels, a
// legend with the sheet's totals and a title block (app/printSheet.ts, loaded on the first print).
import type { Box } from '../core/geometry'
import type { MeasureLine, Project } from '../core/model'
import { PAPER_MM, type PaperSize } from '../core/printLayout'
import { projectName } from '../core/names'
import { fmt } from '../core/units'
import type { CadEngine } from '../cad/engine'
import type { PrintArea, PrintOptions } from '../app/printSheet'
import { t } from '../i18n'
import { modal } from './dialogs'
import { download, h, safeFileName } from './dom'

export interface PrintDeps {
  engine: CadEngine
  project(): Readonly<Project>
  sheet(): { drawingId: string; layoutId: string; layoutName: string } | null
  /** Lines shown on the sheet now (the group and zone filters applied). */
  lines(): MeasureLine[]
  /** Labels on the drawing are on, with group names: the print's labels start the same. */
  labels(): { on: boolean; names: boolean }
  status(msg: string, kind?: 'info' | 'warn' | 'error'): void
  log(msg: string, detail?: unknown): void
  busy<T>(msg: string, fn: () => Promise<T>): Promise<T>
}

const KEY = 'quantlibre.print'
const DEFAULTS: PrintOptions = { paper: 'A3', landscape: true, area: 'view', mono: false, labels: true, names: false, legend: true }

function loadOptions(d: PrintDeps): PrintOptions {
  try {
    const o = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<PrintOptions> & { mode?: string }
    return {
      paper: typeof o.paper === 'string' && Object.prototype.hasOwnProperty.call(PAPER_MM, o.paper) ? o.paper : DEFAULTS.paper,
      landscape: typeof o.landscape === 'boolean' ? o.landscape : DEFAULTS.landscape,
      area: o.area === 'sheet' || o.area === 'lines' ? o.area : 'view',
      mono: o.mono === true || o.mode === 'mono',
      labels: o.labels !== false,
      names: typeof o.names === 'boolean' ? o.names : d.labels().names,
      legend: o.legend !== false
    }
  } catch {
    return { ...DEFAULTS, names: d.labels().names }
  }
}

export function printDialog(d: PrintDeps): void {
  const sh = d.sheet()
  if (!sh) return d.status(t('print.noSheet'), 'warn')
  const o = loadOptions(d)
  const sel = <K extends 'paper' | 'landscape' | 'area' | 'mono'>(key: K, options: [PrintOptions[K], string][]) =>
    h('select', { onchange: (e: Event) => {
      const v = (e.target as HTMLSelectElement).value
      ;(o as unknown as Record<string, unknown>)[key] = typeof o[key] === 'boolean' ? v === 'true' : v
    } }, ...options.map(([v, label]) => h('option', { value: String(v), selected: o[key] === v }, label)))
  const namesBox = h('input', { type: 'checkbox', checked: o.names, disabled: !o.labels, onchange: (e: Event) => (o.names = (e.target as HTMLInputElement).checked) }) as HTMLInputElement
  const check = (key: 'labels' | 'legend', label: string) =>
    h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: o[key], onchange: (e: Event) => {
      o[key] = (e.target as HTMLInputElement).checked
      namesBox.disabled = !o.labels
    } }), label)
  const body = [
    h('p', { class: 'muted small' }, t('print.intro', { sheet: sh.layoutName })),
    h('div', { class: 'grid2' },
      h('label', { class: 'field' }, t('print.paper'), sel('paper', (Object.keys(PAPER_MM) as PaperSize[]).map(k => [k, k]))),
      h('label', { class: 'field' }, t('print.orientation'), sel('landscape', [[true, t('print.landscape')], [false, t('print.portrait')]])),
      h('label', { class: 'field' }, t('print.area'), sel('area', [['view', t('print.area.view')], ['sheet', t('print.area.sheet')], ['lines', t('print.area.lines')]])),
      h('label', { class: 'field' }, t('print.colour'), sel('mono', [[false, t('print.colour.paper')], [true, t('print.colour.mono')]]))
    ),
    h('div', { class: 'row wrap' },
      check('labels', t('print.labels')),
      h('label', { class: 'row' }, namesBox, t('print.labelNames')),
      check('legend', t('print.legend'))
    )
  ]
  const dlg = modal(t('print.title'), body, ok => {
    if (!ok) return
    try {
      localStorage.setItem(KEY, JSON.stringify(o))
    } catch {
      // settings not kept
    }
    void d.busy(t('print.busy'), () => printPdf(d, o)).catch(e => {
      const msg = t('print.failed', { error: (e as Error).message })
      d.status(msg, 'error')
      d.log(msg, e)
    })
  }, t('print.save'))
  dlg.showModal()
}

async function areaBox(d: PrintDeps, area: PrintArea): Promise<Box | undefined> {
  const e = d.engine
  if (area === 'lines') {
    const pts = d.lines().flatMap(l => l.points)
    if (pts.length) {
      // a loop, not Math.min(...points): a sheet may hold more points than a call takes arguments
      const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
      for (const p of pts) {
        if (p.x < b.minX) b.minX = p.x
        if (p.y < b.minY) b.minY = p.y
        if (p.x > b.maxX) b.maxX = p.x
        if (p.y > b.maxY) b.maxY = p.y
      }
      const m = Math.max(b.maxX - b.minX, b.maxY - b.minY, 1) * 0.06
      return { minX: b.minX - m, minY: b.minY - m, maxX: b.maxX + m, maxY: b.maxY + m }
    }
  }
  const all = area === 'sheet' ? e.sheetExtents?.() : undefined
  if (all) {
    const m = Math.max(all.maxX - all.minX, all.maxY - all.minY) * 0.02
    return { minX: all.minX - m, minY: all.minY - m, maxX: all.maxX + m, maxY: all.maxY + m }
  }
  if (area === 'sheet' && e.viewBox && e.setViewBox) {
    // the engine knows the sheet's extents through its own zoom: take them, then put the view back
    const was = e.viewBox()
    e.zoomExtents()
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
    const all = e.viewBox()
    e.setViewBox(was)
    return all
  }
  return e.viewBox?.()
}

/** Text as a picture (300 dpi), for characters no font of the catalog has: the browser's own fonts write them. */
async function rasterText(text: string, sizePt: number, bold: boolean, color: string): Promise<{ png: Uint8Array; widthPt: number; heightPt: number }> {
  const k = 300 / 72
  const font = `${bold ? '600 ' : ''}${Math.round(sizePt * k)}px system-ui, sans-serif`
  const c = document.createElement('canvas')
  const g0 = c.getContext('2d')!
  g0.font = font
  const w = Math.max(1, Math.ceil(g0.measureText(text).width))
  const hgt = Math.ceil(sizePt * 1.4 * k)
  c.width = w
  c.height = hgt
  const g = c.getContext('2d')!
  g.font = font
  g.textBaseline = 'middle'
  g.fillStyle = color
  g.fillText(text, 0, hgt / 2)
  const blob = await new Promise<Blob | null>(r => c.toBlob(r, 'image/png'))
  if (!blob) throw new Error('canvas')
  return { png: new Uint8Array(await blob.arrayBuffer()), widthPt: w / k, heightPt: hgt / k }
}

async function printPdf(d: PrintDeps, o: PrintOptions): Promise<void> {
  const sh = d.sheet()
  if (!sh || !d.engine.exportPdfPage) throw new Error(t('print.noExport'))
  const box = await areaBox(d, o.area)
  if (!box || !(box.maxX > box.minX) || !(box.maxY > box.minY)) throw new Error(t('print.noArea'))
  const { printSheet } = await import('../app/printSheet')
  const p = d.project()
  const pdf = await printSheet({ engine: d.engine, project: p, sheet: sh, lines: d.lines(), box, options: o, rasterText })
  download(`${safeFileName(`${projectName(p)} - ${sh.layoutName}`)}.pdf`, new Blob([pdf as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }))
  const mb = pdf.length / 1048576
  d.status(t('print.done', { size: fmt(mb, mb < 1 ? 2 : 1) }))
}
