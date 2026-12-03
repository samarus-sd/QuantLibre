// "Print to PDF": the sheet shown (its visible part, the whole of it, or just where its measurements are) on a
// paper page, with the measurements drawn over it in their groups' colours and labelled "group #n", a legend
// with the sheet's totals and a title block. The page is composed on a canvas and saved as a raster PDF
// (core/pdf.ts): text is part of the picture, so any script prints.
import type { Box } from '../core/geometry'
import { isAreaKind, type DimensionGroup, type MeasureLine, type Project, type Pt } from '../core/model'
import { buildPdf, PAPER_MM, type PaperSize, PT_PER_MM } from '../core/pdf'
import { type PaperMode, rgbOf, toPaper } from '../core/paper'
import { factorOf } from '../core/multiplier'
import { drawingTitle, groupName, projectName } from '../core/names'
import { fmt } from '../core/units'
import type { CadEngine } from '../cad/engine'
import { drawMarker } from '../app/markers'
import { DEFAULT_MARKER } from '../core/model'
import { intlLocale, t } from '../i18n'
import { modal } from './dialogs'
import { download, h, safeFileName } from './dom'

export interface PrintDeps {
  engine: CadEngine
  project(): Readonly<Project>
  sheet(): { drawingId: string; layoutId: string; layoutName: string } | null
  /** Lines shown on the sheet now (the group and zone filters applied). */
  lines(): MeasureLine[]
  status(msg: string, kind?: 'info' | 'warn' | 'error'): void
  log(msg: string, detail?: unknown): void
  busy<T>(msg: string, fn: () => Promise<T>): Promise<T>
}

type Area = 'view' | 'sheet' | 'lines'
interface PrintOptions {
  paper: PaperSize
  landscape: boolean
  area: Area
  mode: PaperMode
  dpi: number
  labels: boolean
  legend: boolean
}

const KEY = 'quantlibre.print'
const DEFAULTS: PrintOptions = { paper: 'A3', landscape: true, area: 'view', mode: 'colour', dpi: 150, labels: true, legend: true }

function loadOptions(): PrintOptions {
  try {
    const o = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<PrintOptions>
    return {
      paper: o.paper && o.paper in PAPER_MM ? o.paper : DEFAULTS.paper,
      landscape: typeof o.landscape === 'boolean' ? o.landscape : DEFAULTS.landscape,
      area: o.area === 'sheet' || o.area === 'lines' ? o.area : 'view',
      mode: o.mode === 'mono' ? 'mono' : 'colour',
      dpi: [100, 150, 200, 300].includes(o.dpi as number) ? o.dpi! : DEFAULTS.dpi,
      labels: o.labels !== false,
      legend: o.legend !== false
    }
  } catch {
    return { ...DEFAULTS }
  }
}

/** The world box shown on the page: grown to the drawing area's proportions, centred. */
export function fitBox(b: Box, aspect: number): Box {
  const w = b.maxX - b.minX
  const hgt = b.maxY - b.minY
  const cx = (b.minX + b.maxX) / 2
  const cy = (b.minY + b.maxY) / 2
  const [nw, nh] = w / hgt > aspect ? [w, w / aspect] : [hgt * aspect, hgt]
  return { minX: cx - nw / 2, maxX: cx + nw / 2, minY: cy - nh / 2, maxY: cy + nh / 2 }
}

export function printDialog(d: PrintDeps): void {
  const sh = d.sheet()
  if (!sh) return d.status(t('print.noSheet'), 'warn')
  const o = loadOptions()
  const sel = <K extends keyof PrintOptions>(key: K, options: [PrintOptions[K], string][]) =>
    h('select', { onchange: (e: Event) => {
      const v = (e.target as HTMLSelectElement).value
      ;(o as unknown as Record<string, unknown>)[key] = typeof o[key] === 'number' ? Number(v) : typeof o[key] === 'boolean' ? v === 'true' : v
    } }, ...options.map(([v, label]) => h('option', { value: String(v), selected: o[key] === v }, label)))
  const check = (key: 'labels' | 'legend', label: string) =>
    h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: o[key], onchange: (e: Event) => (o[key] = (e.target as HTMLInputElement).checked) }), label)
  const body = [
    h('p', { class: 'muted small' }, t('print.intro', { sheet: sh.layoutName })),
    h('div', { class: 'grid2' },
      h('label', { class: 'field' }, t('print.paper'), sel('paper', (Object.keys(PAPER_MM) as PaperSize[]).map(k => [k, k]))),
      h('label', { class: 'field' }, t('print.orientation'), sel('landscape', [[true, t('print.landscape')], [false, t('print.portrait')]])),
      h('label', { class: 'field' }, t('print.area'), sel('area', [['view', t('print.area.view')], ['sheet', t('print.area.sheet')], ['lines', t('print.area.lines')]])),
      h('label', { class: 'field' }, t('print.colour'), sel('mode', [['colour', t('print.colour.paper')], ['mono', t('print.colour.mono')]])),
      h('label', { class: 'field' }, t('print.dpi'), sel('dpi', [[100, '100 dpi'], [150, '150 dpi'], [200, '200 dpi'], [300, '300 dpi']]))
    ),
    h('div', { class: 'row wrap' }, check('labels', t('print.labels')), check('legend', t('print.legend')))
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

async function areaBox(d: PrintDeps, area: Area): Promise<Box | undefined> {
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

async function printPdf(d: PrintDeps, o: PrintOptions): Promise<void> {
  const sh = d.sheet()
  const e = d.engine
  if (!sh || !e.snapshot) throw new Error(t('print.noSnapshot'))
  const p = d.project()
  const [pw0, ph0] = PAPER_MM[o.paper]
  const [wMm, hMm] = o.landscape ? [Math.max(pw0, ph0), Math.min(pw0, ph0)] : [Math.min(pw0, ph0), Math.max(pw0, ph0)]
  const px = o.dpi / 25.4
  const W = Math.round(wMm * px)
  const H = Math.round(hMm * px)
  const margin = Math.round(8 * px)
  const lines = d.lines()
  const groups = new Map(p.groups.map(g => [g.id, g]))
  const usedGroups = [...new Set(lines.map(l => l.groupId))].map(id => groups.get(id)).filter((g): g is DimensionGroup => !!g)
  const titleH = Math.round(16 * px)
  const legendRowH = Math.round(5 * px)
  const legendCols = Math.max(1, Math.floor((W - 2 * margin) / Math.round(70 * px)))
  const legendH = o.legend && usedGroups.length ? Math.ceil(Math.min(usedGroups.length, legendCols * 6) / legendCols) * legendRowH + Math.round(3 * px) : 0
  const area = { x: margin, y: margin, w: W - 2 * margin, h: H - 2 * margin - titleH - legendH }
  const box0 = await areaBox(d, o.area)
  if (!box0 || !(box0.maxX > box0.minX) || !(box0.maxY > box0.minY)) throw new Error(t('print.noArea'))
  const box = fitBox(box0, area.w / area.h)
  const shot = await e.snapshot(box, Math.max(area.w, area.h))
  if (!shot) throw new Error(t('print.noSnapshot'))
  toPaper(shot.data, shot.background, o.mode)

  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const g = c.getContext('2d', { willReadFrequently: true })!
  g.fillStyle = '#ffffff'
  g.fillRect(0, 0, W, H)
  // the drawing
  const tmp = document.createElement('canvas')
  tmp.width = shot.width
  tmp.height = shot.height
  tmp.getContext('2d')!.putImageData(new ImageData(shot.data as Uint8ClampedArray<ArrayBuffer>, shot.width, shot.height), 0, 0)
  g.drawImage(tmp, area.x, area.y, area.w, area.h)
  // the measurements
  const s = area.w / (box.maxX - box.minX)
  const at = (q: Pt) => ({ x: area.x + (q.x - box.minX) * s, y: area.y + (box.maxY - q.y) * s })
  g.save()
  g.beginPath()
  g.rect(area.x, area.y, area.w, area.h)
  g.clip()
  const lw = Math.max(1, 0.35 * px)
  const numberOf = new Map<string, number>()
  const perGroup = new Map<string, number>()
  for (const l of p.lines) {
    const n = (perGroup.get(l.groupId) ?? 0) + 1
    perGroup.set(l.groupId, n)
    numberOf.set(l.id, n)
  }
  const labels: { text: string; at: Pt; color: string; left?: boolean }[] = []
  for (const l of lines) {
    const gr = groups.get(l.groupId)
    if (!gr || !l.points.length) continue
    const color = gr.color
    const pts = l.points.map(at)
    const label = `${groupName(gr)} #${numberOf.get(l.id)}`
    if (gr.kind === 'count') {
      const m = gr.marker ?? DEFAULT_MARKER
      for (const q of pts) drawMarker(g, m.shape, q, Math.max(6, m.size * (o.dpi / 96)), color)
      if (pts.length === 1) labels.push({ text: label, at: { x: pts[0].x + 3 * px, y: pts[0].y }, color, left: true })
      continue
    }
    g.beginPath()
    pts.forEach((q, i) => (i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y)))
    if (isAreaKind(gr.kind) && pts.length > 2) {
      g.closePath()
      for (const hole of l.cutouts ?? []) {
        hole.map(at).forEach((q, i) => (i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y)))
        g.closePath()
      }
      g.globalAlpha = 0.22
      g.fillStyle = color
      g.fill('evenodd')
      g.globalAlpha = 1
      const cx = pts.reduce((a, q) => a + q.x, 0) / pts.length
      const cy = pts.reduce((a, q) => a + q.y, 0) / pts.length
      labels.push({ text: label, at: { x: cx, y: cy }, color })
    } else {
      const mid = pts[Math.floor((pts.length - 1) / 2)]
      const nxt = pts[Math.min(pts.length - 1, Math.floor((pts.length - 1) / 2) + 1)]
      labels.push({ text: label, at: { x: (mid.x + nxt.x) / 2, y: (mid.y + nxt.y) / 2 }, color })
    }
    g.strokeStyle = color
    g.lineWidth = lw * 1.6
    g.lineJoin = 'round'
    g.stroke()
  }
  if (o.labels) {
    g.font = `${Math.round(2.6 * px)}px system-ui, sans-serif`
    g.textBaseline = 'middle'
    for (const lb of labels) {
      const w = g.measureText(lb.text).width
      const pad = 0.8 * px
      const x = lb.left ? lb.at.x + pad : lb.at.x - w / 2 // a count label goes beside its marker, not over it
      g.fillStyle = 'rgba(255,255,255,.85)'
      g.fillRect(x - pad, lb.at.y - 1.8 * px, w + 2 * pad, 3.6 * px)
      g.strokeStyle = lb.color
      g.lineWidth = Math.max(1, 0.2 * px)
      g.strokeRect(x - pad, lb.at.y - 1.8 * px, w + 2 * pad, 3.6 * px)
      g.fillStyle = '#111'
      g.fillText(lb.text, x, lb.at.y)
    }
  }
  g.restore()
  g.strokeStyle = '#000'
  g.lineWidth = Math.max(1, 0.25 * px)
  g.strokeRect(area.x, area.y, area.w, area.h)

  // the legend: the groups on the sheet with what they add up to here
  const f = factorOf(p as Project)
  if (legendH) {
    g.font = `${Math.round(2.6 * px)}px system-ui, sans-serif`
    g.textBaseline = 'middle'
    const colW = (W - 2 * margin) / legendCols
    usedGroups.slice(0, legendCols * 6).forEach((gr, i) => {
      const x = margin + (i % legendCols) * colW
      const y = area.y + area.h + Math.round(2 * px) + Math.floor(i / legendCols) * legendRowH + legendRowH / 2
      g.fillStyle = gr.color
      g.fillRect(x, y - 1.5 * px, 3 * px, 3 * px)
      const total = lines.filter(l => l.groupId === gr.id && !l.review).reduce((a, l) => a + l.value * f(l), 0)
      g.fillStyle = '#111'
      const text = `${groupName(gr)} — ${fmt(total, gr.kind === 'count' ? 0 : 2)} ${t(`unit.${gr.kind}`)}`
      g.fillText(fitText(g, text, colW - 5 * px), x + 4.5 * px, y)
    })
  }
  // the title block
  const ty = H - margin - titleH
  g.strokeRect(margin, ty, W - 2 * margin, titleH)
  const dr = p.drawings.find(x => x.id === sh.drawingId)
  const cells: [string, string][] = [
    [t('print.tb.project'), projectName(p)],
    [t('print.tb.drawing'), dr ? drawingTitle(dr) : ''],
    [t('print.tb.sheet'), sh.layoutName],
    [t('print.tb.date'), new Date().toLocaleDateString(intlLocale())]
  ]
  const cw = (W - 2 * margin) / cells.length
  cells.forEach(([k, v], i) => {
    const x = margin + i * cw
    if (i) {
      g.beginPath()
      g.moveTo(x, ty)
      g.lineTo(x, ty + titleH)
      g.stroke()
    }
    g.fillStyle = '#666'
    g.font = `${Math.round(2.2 * px)}px system-ui, sans-serif`
    g.textBaseline = 'top'
    g.fillText(k, x + 2 * px, ty + 2 * px)
    g.fillStyle = '#000'
    g.font = `600 ${Math.round(3.6 * px)}px system-ui, sans-serif`
    g.fillText(fitText(g, v, cw - 4 * px), x + 2 * px, ty + 7 * px)
  })
  g.fillStyle = '#888'
  g.font = `${Math.round(1.8 * px)}px system-ui, sans-serif`
  g.textBaseline = 'bottom'
  g.fillText('QuantLibre', W - margin - g.measureText('QuantLibre').width, H - margin / 3)

  const rgb = rgbOf(g.getImageData(0, 0, W, H).data)
  const pdf = buildPdf([{ widthPt: wMm * PT_PER_MM, heightPt: hMm * PT_PER_MM, width: W, height: H, rgb }], {
    title: `${projectName(p)} — ${dr ? drawingTitle(dr) : ''} — ${sh.layoutName}`,
    creator: 'QuantLibre'
  })
  download(`${safeFileName(`${projectName(p)} - ${sh.layoutName}`)}.pdf`, new Blob([pdf as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }))
  d.status(t('print.done', { size: fmt(pdf.length / 1048576, 1) }))
}

/** The text cut with "…" to fit a width. */
function fitText(g: CanvasRenderingContext2D, s: string, w: number): string {
  if (g.measureText(s).width <= w) return s
  let lo = 0
  let hi = s.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (g.measureText(s.slice(0, mid) + '…').width <= w) lo = mid
    else hi = mid - 1
  }
  return s.slice(0, lo) + '…'
}
