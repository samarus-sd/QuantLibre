// "Print to PDF": the sheet shown — or several sheets of the project, one page each — on paper as a vector PDF,
// laid out by a print template (the standard one or one of the project's), fitted to the paper or at a scale
// 1:n, with the measurements drawn over the drawing in their groups' colours, their labels, a legend with the
// sheet's totals and the template's title block (app/printSheet.ts, loaded on the first print).
import type { Box } from '../core/geometry'
import type { MeasureLine, PrintTemplate, Project } from '../core/model'
import { newId, nowIso } from '../core/ids'
import { PAPER_MM, type PaperSize } from '../core/printLayout'
import { newTemplate, readTemplateFile, STANDARD_TEMPLATE_ID, standardTemplate, templateFileJson, templateFiles } from '../core/printTemplate'
import { projectName, sheetName } from '../core/names'
import { fmt, fmtInput } from '../core/units'
import type { CadEngine } from '../cad/engine'
import type { PrintArea, PrintOptions, PrintSheetRef, SheetJob } from '../app/printSheet'
import { t } from '../i18n'
import { confirmDlg, modal } from './dialogs'
import { download, h, replace, safeFileName } from './dom'
import { icon } from './icons'
import { closeMenu, openMenu } from './menu'
import { editPrintTemplate, type TemplateEditDeps } from './printTemplateDialog'

export interface PrintableSheet extends PrintSheetRef {
  /** Title of its drawing. */
  drawing: string
}

export interface PrintDeps extends TemplateEditDeps {
  engine: CadEngine
  project(): Readonly<Project>
  sheet(): PrintSheetRef | null
  /** Lines shown on the sheet now (the group and zone filters applied). */
  lines(): MeasureLine[]
  /** Lines of any sheet, the zone filter applied. */
  linesOf(s: PrintSheetRef): MeasureLine[]
  /** Sheets that can be printed: those of the open drawing, then the other sheets with measurements. */
  sheets(): PrintableSheet[]
  /** Make a sheet the one shown (opening its drawing); false — it could not be shown. */
  activate(s: PrintSheetRef): Promise<boolean>
  /** Labels on the drawing are on, with group names: the print's labels start the same. */
  labels(): { on: boolean; names: boolean }
  /**
   * What is shown now (sheet, revision, comparison, view), to show again after printing other sheets; absent —
   * the sheet and view are shown again.
   */
  keepShown?(): () => Promise<void>
  /** The revision of the drawing shown when it is an older one (read only), else undefined. */
  viewingRevision?(): string | undefined
  /** The project cannot be changed: templates can be used and exported, not changed. */
  readOnly(): boolean
  saveTemplate(tpl: PrintTemplate): PrintTemplate
  removeTemplate(id: string): void
  log(msg: string, detail?: unknown): void
  busy<T>(msg: string, fn: (progress: (msg: string) => void) => Promise<T>): Promise<T>
}

const KEY = 'quantlibre.print'
type Saved = PrintOptions & { template: string }
const DEFAULTS: Saved = { paper: 'A3', landscape: true, area: 'view', mono: false, labels: true, names: false, legend: true, scale: 0, pdfa: false, entityMarks: false, template: STANDARD_TEMPLATE_ID }
/** Scales offered (1:n). */
const SCALES = [1, 2, 5, 10, 20, 25, 50, 75, 100, 125, 200, 250, 500, 1000, 1250, 2000, 2500, 5000]

function loadOptions(d: PrintDeps): Saved {
  try {
    const o = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Saved> & { mode?: string }
    return {
      paper: typeof o.paper === 'string' && Object.prototype.hasOwnProperty.call(PAPER_MM, o.paper) ? o.paper : DEFAULTS.paper,
      landscape: typeof o.landscape === 'boolean' ? o.landscape : DEFAULTS.landscape,
      area: o.area === 'sheet' || o.area === 'lines' ? o.area : 'view',
      mono: o.mono === true || o.mode === 'mono',
      labels: o.labels !== false,
      names: typeof o.names === 'boolean' ? o.names : d.labels().names,
      legend: o.legend !== false,
      scale: typeof o.scale === 'number' && o.scale > 0 && o.scale <= 1e6 ? o.scale : 0,
      pdfa: o.pdfa === true,
      entityMarks: o.entityMarks === true,
      template: typeof o.template === 'string' ? o.template : STANDARD_TEMPLATE_ID
    }
  } catch {
    return { ...DEFAULTS, names: d.labels().names }
  }
}

const sameSheet = (a: PrintSheetRef | null, b: PrintSheetRef | null) => !!a && !!b && a.drawingId === b.drawingId && a.layoutId === b.layoutId

export function printDialog(d: PrintDeps): void {
  const sh = d.sheet()
  if (!sh) return d.status(t('print.noSheet'), 'warn')
  const o = loadOptions(d)
  const templates = () => [standardTemplate(), ...(d.project().printTemplates ?? [])]
  const current = () => templates().find(x => x.id === o.template) ?? templates()[0]
  if (!templates().some(x => x.id === o.template)) o.template = STANDARD_TEMPLATE_ID
  /** A row of a section: the caption at the left, the control at the right. */
  const field = (label: string, control: Node, id?: string) =>
    h('div', { class: 'pd-field' }, h('label', { class: 'pd-label', ...(id ? { for: id } : {}) }, label), control)
  const checkRow = (box: HTMLInputElement, label: string, extra = '') => h('label', { class: 'pd-check' + extra }, box, h('span', null, label))

  // ------------------------------------------------------------------ page setup: template, paper, orientation
  const tplSel = h('select', { id: 'pd-tpl' }) as HTMLSelectElement
  const paperSel = h(
    'select',
    { id: 'pd-paper' },
    ...(Object.keys(PAPER_MM) as PaperSize[]).map(k => h('option', { value: k }, t('print.paperSize', { name: k, w: fmtInput(PAPER_MM[k][0], 1), h: fmtInput(PAPER_MM[k][1], 1) })))
  ) as HTMLSelectElement
  const orientBtn = (landscape: boolean) =>
    h(
      'button',
      { type: 'button', class: 'pd-seg-btn', onclick: () => {
        o.landscape = landscape
        showOrientation()
      } },
      h('span', { class: 'pd-page-ico' + (landscape ? ' land' : ''), 'aria-hidden': 'true' }),
      landscape ? t('print.landscape') : t('print.portrait')
    ) as HTMLButtonElement
  const portraitBtn = orientBtn(false)
  const landscapeBtn = orientBtn(true)
  const orient = h('div', { class: 'pd-seg', role: 'group', 'aria-label': t('print.orientation') }, portraitBtn, landscapeBtn)
  const showOrientation = () => {
    portraitBtn.classList.toggle('on', !o.landscape)
    landscapeBtn.classList.toggle('on', o.landscape)
    portraitBtn.setAttribute('aria-pressed', String(!o.landscape))
    landscapeBtn.setAttribute('aria-pressed', String(o.landscape))
  }
  const tplNote = h('p', { class: 'pd-note' })
  const fillTemplates = () => {
    replace(tplSel, ...templates().map(x => h('option', { value: x.id, selected: x.id === o.template }, x.name)))
  }
  /** The template chosen: its paper is the print's (a blank has its own). */
  const takeTemplate = () => {
    const tpl = current()
    o.template = tpl.id
    if (tpl.id !== STANDARD_TEMPLATE_ID && !tpl.blank) {
      o.paper = tpl.paper
      o.landscape = tpl.landscape
    }
    paperSel.value = o.paper
    showOrientation()
    paperSel.disabled = portraitBtn.disabled = landscapeBtn.disabled = !!tpl.blank
    tplNote.textContent = tpl.blank ? t('print.tpl.noteBlank', { name: tpl.blank.name, w: Math.round(tpl.blank.widthMm), h: Math.round(tpl.blank.heightMm) }) : ''
    tplNote.hidden = !tpl.blank
  }
  tplSel.addEventListener('change', () => {
    o.template = tplSel.value
    takeTemplate()
  })
  paperSel.addEventListener('change', () => (o.paper = paperSel.value as PaperSize))

  const edit = async (tpl: PrintTemplate) => {
    const res = await editPrintTemplate(d, tpl)
    if (!res) return
    try {
      const saved = d.saveTemplate(res)
      o.template = saved.id
      fillTemplates()
      takeTemplate()
    } catch (e) {
      d.status(t('print.tpl.saveFailed', { error: (e as Error).message }), 'error')
    }
  }
  const remove = async () => {
    const tpl = current()
    if (tpl.id === STANDARD_TEMPLATE_ID || !(await confirmDlg(t('print.tpl.deleteTitle'), t('print.tpl.deleteText', { name: tpl.name }), t('cmd.delete'), { danger: true }))) return
    try {
      d.removeTemplate(tpl.id)
    } catch (e) {
      return d.status(t('print.tpl.saveFailed', { error: (e as Error).message }), 'error')
    }
    o.template = STANDARD_TEMPLATE_ID
    fillTemplates()
    takeTemplate()
  }
  const exportTemplate = async () => {
    const tpl = current()
    const files = new Map<string, Uint8Array>()
    const missing: string[] = []
    for (const f of templateFiles(tpl)) {
      const data = await d.getFile(f.fileId)
      if (data) files.set(f.fileId, new Uint8Array(data))
      else missing.push(f.name)
    }
    // a file not in this browser is left out of the file (it would not be read back), and said so
    const out: PrintTemplate = JSON.parse(JSON.stringify(tpl))
    if (out.logo && !files.has(out.logo.fileId)) delete out.logo
    if (out.blank && !files.has(out.blank.fileId)) return d.status(t('print.tpl.exportNoBlank', { name: out.blank.name }), 'error')
    download(`${safeFileName(tpl.name)}.print.json`, new Blob([templateFileJson(out, files)], { type: 'application/json' }))
    if (missing.length) d.status(t('print.tpl.exportWithout', { names: missing.join(', ') }), 'warn', undefined, 'export')
  }
  const importTemplate = () => {
    const inp = h('input', { type: 'file', accept: '.json,application/json', class: 'offscreen' }) as HTMLInputElement
    inp.addEventListener('change', async () => {
      const f = inp.files?.[0]
      inp.remove()
      if (!f) return
      try {
        if (f.size > 40 * 1048576) throw new Error(t('val.tooLong'))
        const { template, files } = await readTemplateFile(await f.text())
        for (const x of files) await d.putFile(x.name, x.data.slice().buffer)
        const names = new Set(templates().map(x => x.name))
        let name = template.name
        for (let n = 2; names.has(name); n++) name = `${template.name} (${n})`
        const saved = d.saveTemplate({ ...template, id: newId(), name, createdAt: nowIso() })
        o.template = saved.id
        fillTemplates()
        takeTemplate()
        d.status(t('print.tpl.imported', { name }))
      } catch (e) {
        d.status(t('print.tpl.importFailed', { error: (e as Error).message }), 'error')
      }
    })
    // inside the dialog: the page outside a modal dialog is inert
    ;(dlg ?? document.body).append(inp)
    inp.click()
  }
  const manageBtn = h('button', { type: 'button', class: 'btn pd-icon-btn', title: t('print.tpl.manage'), 'aria-label': t('print.tpl.manage'), 'aria-haspopup': 'menu' }, icon('more', 'ico sm')) as HTMLButtonElement
  manageBtn.addEventListener('click', () => {
    const builtIn = current().id === STANDARD_TEMPLATE_ID
    // a read-only project: templates are used and exported, not changed
    const ro = d.readOnly()
    openMenu(
      manageBtn,
      [
        { label: t('print.tpl.edit'), disabled: builtIn || ro, run: () => void edit(current()) },
        { label: t('print.tpl.new'), disabled: ro, run: () => void edit(newTemplate(t('print.tpl.newName'), newId(), nowIso())) },
        {
          label: t('print.tpl.duplicate'),
          disabled: builtIn || ro,
          run: () => {
            const base = current()
            void edit({ ...(JSON.parse(JSON.stringify(base)) as PrintTemplate), id: newId(), name: t('print.tpl.copyName', { name: base.name }), createdAt: nowIso() })
          }
        },
        'sep',
        { label: t('print.tpl.import'), disabled: ro, run: importTemplate },
        { label: t('print.tpl.export'), disabled: builtIn, run: () => void exportTemplate() },
        'sep',
        { label: t('print.tpl.delete'), danger: true, disabled: builtIn || ro, run: () => void remove() }
      ],
      { parent: dlg }
    )
  })

  // ------------------------------------------------------------------ print area: area, scale
  const select = <K extends 'area' | 'mono'>(id: string, key: K, options: [Saved[K], string][]) =>
    h('select', { id, onchange: (e: Event) => {
      const v = (e.target as HTMLSelectElement).value
      ;(o as unknown as Record<string, unknown>)[key] = typeof o[key] === 'boolean' ? v === 'true' : v
    } }, ...options.map(([v, label]) => h('option', { value: String(v), selected: o[key] === v }, label)))
  const scaleList = h('datalist', { id: 'print-scales' }, ...SCALES.map(n => h('option', { value: String(n) })))
  /** The scale typed last: unticking "fit" brings it back. */
  let lastScale = o.scale || 100
  const scaleIn = h('input', { type: 'number', id: 'pd-scale', min: '0.01', step: 'any', list: 'print-scales', class: 'pd-scale', value: String(lastScale), 'aria-label': t('print.scale') }) as HTMLInputElement
  const fitBox = h('input', { type: 'checkbox', checked: !o.scale }) as HTMLInputElement
  const scaleRatio = h('span', { class: 'pd-ratio' }, '1 :')
  const showScale = () => {
    scaleIn.disabled = fitBox.checked
    scaleRatio.classList.toggle('off', fitBox.checked)
  }
  fitBox.addEventListener('change', () => {
    o.scale = fitBox.checked ? 0 : lastScale
    showScale()
    if (!fitBox.checked) scaleIn.focus()
  })
  scaleIn.addEventListener('change', () => {
    const v = Number(scaleIn.value.replace(',', '.'))
    if (Number.isFinite(v) && v > 0 && v <= 1e6) lastScale = v
    scaleIn.value = String(lastScale)
    o.scale = lastScale
  })
  showScale()

  // ------------------------------------------------------------------ appearance and the PDF file
  const box = (checked: boolean, onchange: (on: boolean) => void) =>
    h('input', { type: 'checkbox', checked, onchange: (e: Event) => onchange((e.target as HTMLInputElement).checked) }) as HTMLInputElement
  const namesBox = box(o.names, on => (o.names = on))
  const namesRow = checkRow(namesBox, t('print.labelNames'), ' sub')
  const showNames = () => {
    namesBox.disabled = !o.labels
    namesRow.classList.toggle('off', !o.labels)
  }
  const labelsBox = box(o.labels, on => {
    o.labels = on
    showNames()
  })
  showNames()
  /** A check box with a line of explanation under its label. */
  const checkWithNote = (b: HTMLInputElement, label: string, note: string) =>
    h('label', { class: 'pd-check described' }, b, h('span', null, h('span', { class: 'pd-check-label' }, label), h('span', { class: 'pd-check-note' }, note)))

  // ------------------------------------------------------------------ sheets
  const all = d.sheets()
  const keyOf = (s: PrintSheetRef) => `${s.drawingId}\n${s.layoutId}`
  const chosen = new Set<string>([keyOf(sh)])
  let many = false
  /** The sheets by drawing, in the order given. */
  const byDrawing: { title: string; sheets: PrintableSheet[] }[] = []
  for (const s of all) {
    const last = byDrawing[byDrawing.length - 1]
    if (last && last.sheets[0].drawingId === s.drawingId) last.sheets.push(s)
    else byDrawing.push({ title: s.drawing, sheets: [s] })
  }
  /** A box for a set of sheets: ticked when all are chosen, a dash when some are. */
  const setBox = (sheets: readonly PrintableSheet[]) => {
    const b = h('input', { type: 'checkbox' }) as HTMLInputElement
    const n = sheets.filter(s => chosen.has(keyOf(s))).length
    b.checked = n === sheets.length
    b.indeterminate = n > 0 && n < sheets.length
    b.addEventListener('change', () => {
      for (const s of sheets) b.checked ? chosen.add(keyOf(s)) : chosen.delete(keyOf(s))
      renderSheets()
    })
    return b
  }
  const listRows = h('div', { class: 'pd-list-rows' })
  const listHead = h('div', { class: 'pd-list-head' })
  const list = h('div', { class: 'pd-list' }, listHead, listRows)
  const pageCount = h('span', { class: 'pd-count' })
  const renderSheets = () => {
    const rows: Node[] = []
    for (const g of byDrawing) {
      rows.push(h('label', { class: 'pd-row drw' }, setBox(g.sheets), h('span', { class: 'pd-name' }, g.title)))
      for (const s of g.sheets) {
        const b = h('input', { type: 'checkbox', checked: chosen.has(keyOf(s)) }) as HTMLInputElement
        b.addEventListener('change', () => {
          if (b.checked) chosen.add(keyOf(s))
          else chosen.delete(keyOf(s))
          renderSheets()
        })
        rows.push(h('label', { class: 'pd-row' }, b, h('span', { class: 'pd-name' }, sheetName(s.layoutName)), sameSheet(s, sh) ? h('span', { class: 'pd-badge' }, t('print.sheets.current')) : null))
      }
    }
    const n = all.filter(s => chosen.has(keyOf(s))).length
    replace(listRows, ...rows)
    replace(listHead, h('label', { class: 'pd-row' }, setBox(all), h('span', { class: 'pd-name' }, t('print.sheets.all'))), h('span', { class: 'pd-sel' }, t('print.sheets.count', { n, total: all.length })))
    list.classList.toggle('off', !many)
    list.inert = !many
    pageCount.textContent = t('print.pageCount', { n: many ? n : 1 })
  }
  const radio = (v: boolean, label: string) => {
    const r = h('input', { type: 'radio', name: 'printsheets', checked: many === v }) as HTMLInputElement
    r.addEventListener('change', () => {
      many = v
      renderSheets()
    })
    return checkRow(r, label)
  }

  fillTemplates()
  takeTemplate()
  renderSheets()
  const section = (title: string, ...children: (Node | null)[]) => h('section', { class: 'pd-sec' }, h('h4', null, title), ...children)
  const body = [
    h(
      'div',
      { class: 'pd-cols' },
      h(
        'div',
        { class: 'pd-col' },
        section(
          t('print.section.page'),
          field(t('print.tpl.template'), h('div', { class: 'pd-inline' }, tplSel, manageBtn), 'pd-tpl'),
          tplNote,
          field(t('print.paper'), paperSel, 'pd-paper'),
          field(t('print.orientation'), orient)
        ),
        section(
          t('print.section.area'),
          field(t('print.area'), select('pd-area', 'area', [['view', t('print.area.view')], ['sheet', t('print.area.sheet')], ['lines', t('print.area.lines')]]), 'pd-area'),
          h('div', { class: 'pd-field top' }, h('span', { class: 'pd-label' }, t('print.scale')), h('div', null, checkRow(fitBox, t('print.scale.fit'), ' first'), h('div', { class: 'pd-inline' }, scaleRatio, scaleIn, scaleList)))
        ),
        section(
          t('print.section.look'),
          field(t('print.colour'), select('pd-colour', 'mono', [[false, t('print.colour.paper')], [true, t('print.colour.mono')]]), 'pd-colour'),
          checkRow(labelsBox, t('print.labels')),
          namesRow,
          checkRow(box(o.legend, on => (o.legend = on)), t('print.legend'))
        )
      ),
      h(
        'div',
        { class: 'pd-col' },
        section(
          t('print.section.sheets'),
          all.length > 1
            ? h('div', null, radio(false, t('print.sheets.one')), radio(true, t('print.sheets.many')), list)
            : h('p', { class: 'pd-single' }, sheetName(sh.layoutName))
        ),
        section(
          t('print.section.file'),
          checkWithNote(box(o.pdfa === true, on => (o.pdfa = on)), t('print.pdfa'), t('print.pdfa.tip')),
          checkWithNote(box(o.entityMarks === true, on => (o.entityMarks = on)), t('print.entityMarks'), t('print.entityMarks.tip'))
        )
      )
    )
  ]
  const dlg: HTMLDialogElement = modal(t('print.title'), body, ok => {
    closeMenu()
    if (!ok) return
    try {
      localStorage.setItem(KEY, JSON.stringify(o))
    } catch {
      // settings not kept
    }
    const sheets = many ? all.filter(s => chosen.has(keyOf(s))) : [sh]
    if (!sheets.length) return d.status(t('print.sheets.noneChosen'), 'warn')
    void d.busy(t('print.busy'), progress => printPdf(d, o, current(), sheets, progress)).catch(e => {
      const msg = t('print.failed', { error: (e as Error).message })
      d.status(msg, 'error')
      d.log(msg, e)
    })
  }, t('print.save'))
  dlg.classList.add('print-dialog')
  dlg.querySelector('.dlg-buttons')?.prepend(h('span', { class: 'pd-foot-note' }, icon('info', 'ico sm'), h('span', null, t('print.zoneNote'))), pageCount)
  dlg.showModal()
  // the first control, not the scrolled body (a scroller can take the focus too)
  tplSel.focus()
}

/** The world box of a sheet to print: what is shown, the whole sheet, or around its measurements. */
async function areaBox(d: PrintDeps, area: PrintArea, lines: readonly MeasureLine[]): Promise<Box | undefined> {
  const e = d.engine
  if (area === 'lines') {
    const pts = lines.flatMap(l => l.points)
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
  const all = area === 'sheet' || area === 'lines' ? e.sheetExtents?.() : undefined
  if (all) {
    const m = Math.max(all.maxX - all.minX, all.maxY - all.minY) * 0.02
    return { minX: all.minX - m, minY: all.minY - m, maxX: all.maxX + m, maxY: all.maxY + m }
  }
  if (area !== 'view' && e.viewBox && e.setViewBox) {
    // the engine knows the sheet's extents through its own zoom: take them, then put the view back
    const was = e.viewBox()
    e.zoomExtents()
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
    const ext = e.viewBox()
    e.setViewBox(was)
    return ext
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

async function printPdf(d: PrintDeps, o: PrintOptions, tpl: PrintTemplate, sheets: PrintSheetRef[], progress: (msg: string) => void): Promise<void> {
  const start = d.sheet()
  if (!start || !d.engine.exportPdfPage) throw new Error(t('print.noExport'))
  const files: { logo?: Uint8Array; blank?: Uint8Array } = {}
  /** Warnings, shown with the result (the status bar shows one message: one after another would hide them). */
  const warnings: string[] = []
  if (tpl.logo) {
    const f = await d.getFile(tpl.logo.fileId)
    if (f) files.logo = new Uint8Array(f)
    else warnings.push(t('print.logoMissing', { name: tpl.logo.name }))
  }
  if (tpl.blank) {
    const f = await d.getFile(tpl.blank.fileId)
    if (!f) throw new Error(t('print.blankMissing', { name: tpl.blank.name }))
    files.blank = new Uint8Array(f)
  }
  // what is shown now, kept for the sheet shown (printing others moves the view)
  const view = d.engine.viewBox?.()
  const jobs: SheetJob[] = sheets.map(s => {
    const here = sameSheet(s, start)
    const lines = here ? d.lines() : d.linesOf(s)
    const job: SheetJob = {
      sheet: s,
      lines,
      prepare: async () => {
        if (!sameSheet(s, d.sheet()) && !(await d.activate(s))) return undefined
        // the revision printed is the one shown now (an older one stays shown on the drawing's other sheets)
        const rev = d.viewingRevision?.()
        if (rev) job.revisionId = rev
        else delete job.revisionId
        if (here && o.area === 'view') return view ?? d.engine.viewBox?.()
        return areaBox(d, o.area === 'view' ? 'sheet' : o.area, lines)
      }
    }
    return job
  })
  const { printSheets } = await import('../app/printSheet')
  const p = d.project()
  const back = d.keepShown?.()
  let res
  try {
    res = await printSheets(
      { engine: d.engine, project: p, options: o, template: tpl, files, rasterText, onSheet: (i, n) => n > 1 && progress(t('print.progress', { i: i + 1, n })) },
      jobs
    )
  } finally {
    // back to what was shown, as it was shown (the sheet printed last may be it, shown again at its whole extent)
    if (back) await back()
    else if (sheets.length > 1 || !sameSheet(start, d.sheet())) {
      if (!sameSheet(start, d.sheet())) await d.activate(start)
      if (view) d.engine.setViewBox?.(view)
    }
  }
  if (!res.pages) throw new Error(t('print.noArea'))
  const name = sheets.length === 1 ? `${projectName(p)} - ${sheetName(sheets[0].layoutName)}` : `${projectName(p)} - ${t('print.sheetsFile', { n: res.pages })}`
  download(`${safeFileName(name)}.pdf`, new Blob([res.pdf as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }))
  const mb = res.pdf.length / 1048576
  const size = fmt(mb, mb < 1 ? 2 : 1)
  const done = res.skipped.length
    ? t('print.doneSkipped', { size, n: res.pages, names: res.skipped.join(', ') })
    : res.pages > 1
      ? t('print.doneMany', { size, n: res.pages })
      : t('print.done', { size })
  // PDF/A: what keeps the file from being one (a blank's), and text that could not be written
  const breaks = [
    ...(res.fontsNotEmbedded?.length ? [t('print.pdfa.what.fonts', { fonts: res.fontsNotEmbedded.slice(0, 5).join(', ') })] : []),
    ...(res.pdfaBreaks ?? []).map(b => t(`print.pdfa.what.${b}`))
  ]
  if (breaks.length) warnings.push(t('print.pdfa.not', { what: breaks.join('; ') }))
  const own = [
    ...(res.pdfaOther?.fonts.length ? [t('print.pdfa.what.fonts', { fonts: res.pdfaOther.fonts.slice(0, 5).join(', ') })] : []),
    ...(res.pdfaOther?.breaks ?? []).map(b => t(`print.pdfa.what.${b}`))
  ]
  if (own.length) warnings.push(t('print.pdfa.notDrawing', { what: own.join('; ') }))
  if (res.mixedScale?.length) warnings.push(t('print.scaleMixed', { names: res.mixedScale.join(', ') }))
  if (res.noScale?.length) warnings.push(t('print.scaleNone', { names: res.noScale.join(', ') }))
  if (res.uncheckedScale?.length) warnings.push(t('print.scaleUnchecked', { names: res.uncheckedScale.join(', ') }))
  if (res.textsLeftOut) warnings.push(t('print.pdfa.textLeftOut', { n: res.textsLeftOut }))
  printResult(d, done, res.skipped.length > 0, warnings)
}

/**
 * The result of a print in the status bar, with every warning after it (none hides another); the skipped sheets
 * and each warning also go to the error log, where they stay once the status bar shows something else.
 */
export function printResult(d: Pick<PrintDeps, 'status'>, done: string, skipped: boolean, warnings: readonly string[]): void {
  if (skipped) d.status(done, 'warn', undefined, 'export')
  for (const w of warnings) d.status(w, 'warn', undefined, 'export')
  d.status([done, ...warnings].join(' · '), skipped || warnings.length ? 'warn' : 'info')
}
