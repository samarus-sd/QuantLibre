// Editing a print template: either built from settings (paper, margins, legend, title block cells with
// fields, logo, header and footer) or a blank — a page of the company's own PDF with the drawing window, the
// legend box and texts placed on it with the mouse over a preview of the page.
import type { LogArea } from '../app/errorLog'
import {
  type BlankText,
  type PaperRect,
  PRINT_FIELDS,
  PRINT_PAPERS,
  type PrintBlank,
  type PrintCell,
  type PrintField,
  type PrintPaper,
  type PrintTemplate
} from '../core/model'
import { PAPER_MM, PT_PER_MM } from '../core/printLayout'
import { PRINT_LIMITS, printFileKind, readPrintTemplate } from '../core/printTemplate'
import { fmt, fmtInput } from '../core/units'
import { t } from '../i18n'
import { segmented } from './controls'
import { h, replace } from './dom'
import { icon, type IconName } from './icons'
import { closeMenu, openMenu } from './menu'

/** A page of a PDF drawn as a picture (for the preview of a blank). */
export interface RenderedPage {
  rgba: Uint8ClampedArray
  width: number
  height: number
}

export interface TemplateEditDeps {
  putFile(name: string, data: ArrayBuffer): Promise<{ id: string; size: number }>
  getFile(id: string): Promise<ArrayBuffer | undefined>
  /** A page of a PDF as a picture `widthPx` wide; absent or undefined — the preview shows the boxes only. */
  renderPdfPage?(data: ArrayBuffer, page: number, widthPx: number): Promise<RenderedPage | undefined>
  /** A message in the status bar; a warning with an `area` also goes to the error log. */
  status(msg: string, kind?: 'info' | 'warn' | 'error', action?: { label: string; run(): void }, area?: LogArea): void
}

const FIELD_KEYS: Record<PrintField, Parameters<typeof t>[0]> = {
  project: 'print.field.project',
  drawing: 'print.field.drawing',
  file: 'print.field.file',
  sheet: 'print.field.sheet',
  revision: 'print.field.revision',
  scale: 'print.field.scale',
  date: 'print.field.date',
  page: 'print.field.page',
  pages: 'print.field.pages',
  paper: 'print.field.paper'
}

const num = (s: string, lo: number, hi: number, dflt: number): number => {
  const v = Number(s.replace(',', '.'))
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt
}
const r1 = (v: number) => Math.round(v * 10) / 10

/**
 * Edit `initial` (a copy is edited). Resolves with the edited template, or null when the dialog is closed
 * without saving.
 */
export function editPrintTemplate(d: TemplateEditDeps, initial: PrintTemplate): Promise<PrintTemplate | null> {
  const tpl: PrintTemplate = JSON.parse(JSON.stringify(initial))
  let blankBytes: ArrayBuffer | undefined
  /** The dialog, once it is built: menus and file pickers go in it (the page outside a modal dialog is inert). */
  let dlgEl: HTMLDialogElement | undefined
  /** The input that last had the focus: "Insert field" writes into it. */
  let lastText: HTMLInputElement | undefined
  const textInput = (value: string, set: (v: string) => void, attrs: Record<string, unknown> = {}) => {
    const el = h('input', { type: 'text', value, maxlength: String(PRINT_LIMITS.text), autocomplete: 'off', ...attrs }) as HTMLInputElement
    el.addEventListener('input', () => set(el.value))
    el.addEventListener('focus', () => (lastText = el))
    return el
  }
  const numInput = (value: number, lo: number, hi: number, set: (v: number) => void, step = '1', label?: string) => {
    const el = h('input', { type: 'number', class: 'tpl-num', value: String(r1(value)), min: String(lo), max: String(hi), step, ...(label ? { 'aria-label': label, title: label } : {}) }) as HTMLInputElement
    el.addEventListener('change', () => {
      const v = num(el.value, lo, hi, value)
      el.value = String(r1(v))
      set(v)
    })
    return el
  }
  const select = <T extends string>(value: T, options: [T, string][], set: (v: T) => void, label?: string) => {
    const el = h('select', label ? { 'aria-label': label } : null, ...options.map(([v, text]) => h('option', { value: v, selected: v === value }, text))) as HTMLSelectElement
    el.addEventListener('change', () => set(el.value as T))
    return el
  }
  /** A row of a section: the caption at the left, the control at the right. */
  const field = (label: string, ...control: Node[]) => h('label', { class: 'pd-field' }, h('span', { class: 'pd-label' }, label), control.length > 1 ? h('span', { class: 'pd-inline' }, ...control) : control[0])
  const section = (title: string, ...children: (Node | null)[]) => h('section', { class: 'pd-sec' }, h('h4', null, title), ...children)
  const iconBtn = (name: IconName, label: string, onclick: (e: Event) => void, disabled = false) =>
    h('button', { type: 'button', class: 'btn tpl-icon-btn', title: label, 'aria-label': label, disabled, onclick }, icon(name, 'ico sm'))
  const addBtn = (label: string, onclick: () => void) => h('button', { type: 'button', class: 'btn small tpl-add', onclick }, icon('plus', 'ico sm'), label)

  // ------------------------------------------------------------------ "insert field"
  const insertField = (f: PrintField) => {
    const el = lastText
    if (!el || !el.isConnected) return d.status(t('print.tpl.insertWhere'), 'warn')
    const at = el.selectionStart ?? el.value.length
    el.setRangeText(`{${f}}`, at, el.selectionEnd ?? at, 'end')
    el.dispatchEvent(new Event('input'))
    el.focus()
  }
  const fieldBtn = h('button', { type: 'button', class: 'btn', 'aria-haspopup': 'menu' }, t('print.tpl.insertField'), icon('chevronDown', 'ico xs')) as HTMLButtonElement
  // keep the caret where it was: the button does not take the focus from the text box
  fieldBtn.addEventListener('pointerdown', e => e.preventDefault())
  fieldBtn.addEventListener('click', () =>
    openMenu(fieldBtn, PRINT_FIELDS.map(f => ({ label: t(FIELD_KEYS[f]), keys: `{${f}}`, run: () => insertField(f) })), { parent: dlgEl })
  )

  // ------------------------------------------------------------------ the layout with a title block
  const cellsBox = h('div', { class: 'tpl-table cells' })
  const renderCells = () => {
    const rows = tpl.cells.map((c, i) => {
      const move = (by: number) => {
        const j = i + by
        if (j < 0 || j >= tpl.cells.length) return
        ;[tpl.cells[i], tpl.cells[j]] = [tpl.cells[j], tpl.cells[i]]
        renderCells()
      }
      return h(
        'div',
        { class: 'tpl-tr' },
        textInput(c.label, v => (c.label = v), { 'aria-label': t('print.tpl.caption') }),
        textInput(c.value, v => (c.value = v), { 'aria-label': t('print.tpl.value') }),
        numInput(c.width ?? 1, 0.1, 10, v => (v === 1 ? delete c.width : (c.width = v)), '0.1', t('print.tpl.width')),
        h(
          'span',
          { class: 'tpl-actions' },
          iconBtn('arrowUp', t('print.tpl.up'), () => move(-1), i === 0),
          iconBtn('arrowDown', t('print.tpl.down'), () => move(1), i === tpl.cells.length - 1),
          iconBtn('trash', t('print.tpl.removeCell'), () => (tpl.cells.splice(i, 1), renderCells()))
        )
      )
    })
    replace(
      cellsBox,
      h('div', { class: 'tpl-tr head' }, h('span', null, t('print.tpl.caption')), h('span', null, t('print.tpl.value')), h('span', null, t('print.tpl.width')), h('span')),
      ...rows,
      tpl.cells.length < PRINT_LIMITS.cells ? h('div', { class: 'tpl-tfoot' }, addBtn(t('print.tpl.addCell'), () => (tpl.cells.push({ label: '', value: '' } satisfies PrintCell), renderCells()))) : null
    )
  }
  renderCells()

  const logoName = h('span', { class: 'tpl-file-name' })
  const logoRemove = h('button', { type: 'button', class: 'btn', onclick: () => (delete tpl.logo, showLogo()) }, t('print.tpl.remove'))
  const showLogo = () => {
    logoName.textContent = tpl.logo ? `${tpl.logo.name} (${fmt(tpl.logo.size / 1024, 0)} KB)` : t('print.tpl.noLogo')
    logoName.classList.toggle('none', !tpl.logo)
    logoRemove.hidden = !tpl.logo
  }
  showLogo()
  const pickFile = (accept: string, then: (f: File) => Promise<void>) =>
    chooseFile(dlgEl ?? document.body, accept, f => then(f).catch((e: unknown) => d.status(t('print.tpl.fileFailed', { name: f.name, error: (e as Error).message }), 'error')))
  const pickLogo = () =>
    pickFile('.png,.jpg,.jpeg,image/png,image/jpeg', async f => {
      if (f.size > PRINT_LIMITS.logo) return d.status(t('print.tpl.tooBig', { name: f.name, mb: fmt(PRINT_LIMITS.logo / 1048576, 0) }), 'error')
      const data = await f.arrayBuffer()
      const kind = printFileKind(new Uint8Array(data))
      if (kind !== 'png' && kind !== 'jpg') return d.status(t('print.tpl.notPicture', { name: f.name }), 'error')
      const rec = await d.putFile(f.name, data)
      tpl.logo = { fileId: rec.id, name: f.name, size: rec.size }
      showLogo()
    })

  const orientation = segmented<'p' | 'l'>(
    [
      ['p', t('print.portrait'), h('span', { class: 'pd-page-ico', 'aria-hidden': 'true' })],
      ['l', t('print.landscape'), h('span', { class: 'pd-page-ico land', 'aria-hidden': 'true' })]
    ],
    tpl.landscape ? 'l' : 'p',
    v => (tpl.landscape = v === 'l'),
    t('print.orientation')
  )
  const paperSize = (p: PrintPaper) => t('print.paperSize', { name: p, w: fmtInput(PAPER_MM[p][0], 1), h: fmtInput(PAPER_MM[p][1], 1) })
  const built = h(
    'div',
    { class: 'tpl-part' },
    h(
      'div',
      { class: 'pd-cols' },
      h(
        'div',
        { class: 'pd-col' },
        section(
          t('print.tpl.section.page'),
          field(t('print.paper'), select(tpl.paper, PRINT_PAPERS.map(p => [p, paperSize(p)]), v => (tpl.paper = v))),
          h('div', { class: 'pd-field' }, h('span', { class: 'pd-label' }, t('print.orientation')), orientation.el),
          field(t('print.tpl.margin'), numInput(tpl.margin, 0, 50, v => (tpl.margin = v))),
          field(t('print.tpl.legend'), select(tpl.legend, [['bottom', t('print.tpl.legend.bottom')], ['right', t('print.tpl.legend.right')], ['none', t('print.tpl.legend.none')]], v => (tpl.legend = v))),
          field(t('print.tpl.titleHeight'), numInput(tpl.titleHeight, 6, 80, v => (tpl.titleHeight = v)))
        )
      ),
      h(
        'div',
        { class: 'pd-col' },
        section(
          t('print.tpl.section.headers'),
          field(t('print.tpl.header'), textInput(tpl.header ?? '', v => (v ? (tpl.header = v) : delete tpl.header))),
          field(t('print.tpl.footer'), textInput(tpl.footer ?? '', v => (v ? (tpl.footer = v) : delete tpl.footer)))
        ),
        section(t('print.tpl.logo'), h('div', { class: 'tpl-file' }, logoName, h('span', { class: 'tpl-file-btns' }, h('button', { type: 'button', class: 'btn', onclick: pickLogo }, t('print.tpl.choose')), logoRemove)))
      )
    ),
    h('div', { class: 'pd-wide' }, section(t('print.tpl.titleBlock'), h('p', { class: 'pd-note' }, t('print.tpl.cellsHint')), cellsBox))
  )

  // ------------------------------------------------------------------ the company title sheet
  type Place = 'drawing' | 'legend' | 'text'
  let selectedText = -1
  const blankName = h('span', { class: 'tpl-file-name' })
  const pageSel = h('select', { 'aria-label': t('print.tpl.section.page') }) as HTMLSelectElement
  const canvas = h('canvas', { class: 'tpl-preview' }) as HTMLCanvasElement
  let picture: ImageBitmap | HTMLCanvasElement | undefined
  const textsBox = h('div', { class: 'tpl-table texts' })
  const drawingBox = h('div', { class: 'tpl-rect' })
  const legendBox = h('div', { class: 'tpl-rect' })
  const place = segmented<Place>(
    [
      ['drawing', t('print.tpl.place.drawing')],
      ['legend', t('print.tpl.place.legend')],
      ['text', t('print.tpl.place.text')]
    ],
    'drawing',
    () => undefined,
    t('print.tpl.placeWhat')
  )

  const blank = (): PrintBlank | undefined => tpl.blank
  const renderRects = () => {
    const b = blank()
    if (!b) {
      replace(drawingBox)
      replace(legendBox)
      return
    }
    const rectFields = (r: PaperRect | undefined, set: (r: PaperRect | undefined) => void, optional: boolean): Node[] => {
      const cur = r ?? { x: 10, y: 10, w: 60, h: 20 }
      const f = (k: keyof PaperRect, max: number, label: string) => {
        // the window and the legend box are at least 5 mm wide and high (as the template is checked)
        const el = numInput(cur[k], k === 'w' || k === 'h' ? 5 : 0, max, v => {
          cur[k] = v
          if (r || !optional) set(cur)
          drawPreview()
        })
        el.disabled = optional && !r
        return field(label, el)
      }
      const fields = [f('x', b.widthMm, t('print.tpl.x')), f('y', b.heightMm, t('print.tpl.y')), f('w', b.widthMm, t('print.tpl.w')), f('h', b.heightMm, t('print.tpl.h'))]
      if (!optional) return fields
      const on = h('input', { type: 'checkbox', checked: !!r }) as HTMLInputElement
      on.addEventListener('change', () => (set(on.checked ? cur : undefined), renderRects(), drawPreview()))
      return [h('label', { class: 'pd-check first' }, on, h('span', null, t('print.tpl.legendOn'))), ...fields]
    }
    replace(drawingBox, ...rectFields(b.drawing, r => (b.drawing = r!), false))
    replace(legendBox, ...rectFields(b.legend, r => (r ? (b.legend = r) : delete b.legend), true))
  }
  /** Select a text (to place it with the mouse): its row is marked, the rows are not built again — the input being typed into keeps the focus. */
  const selectText = (i: number) => {
    if (i === selectedText && place.value() === 'text') return
    selectedText = i
    place.set('text')
    textsBox.querySelectorAll<HTMLElement>('.tpl-tr[data-i]').forEach(r => r.classList.toggle('sel', Number(r.dataset.i) === i))
    drawPreview()
  }
  const renderTexts = () => {
    const b = blank()
    if (!b) return replace(textsBox)
    const rows = b.texts.map((x, i) => {
      const bold = h('button', { type: 'button', class: 'btn tpl-icon-btn tpl-bold', title: t('print.tpl.bold'), 'aria-label': t('print.tpl.bold'), 'aria-pressed': String(!!x.bold) }, t('print.tpl.boldShort')) as HTMLButtonElement
      bold.addEventListener('click', () => {
        if (x.bold) delete x.bold
        else x.bold = true
        bold.setAttribute('aria-pressed', String(!!x.bold))
        drawPreview()
      })
      return h(
        'div',
        { class: `tpl-tr${i === selectedText ? ' sel' : ''}`, 'data-i': String(i), onfocusin: () => selectText(i), onclick: () => selectText(i) },
        textInput(x.text, v => ((x.text = v), drawPreview()), { 'aria-label': t('print.tpl.text') }),
        numInput(x.x, 0, b.widthMm, v => ((x.x = v), drawPreview()), '1', t('print.tpl.x')),
        numInput(x.y, 0, b.heightMm, v => ((x.y = v), drawPreview()), '1', t('print.tpl.y')),
        numInput(x.size, 3, 72, v => ((x.size = v), drawPreview()), '1', t('print.tpl.size')),
        select(
          x.align ?? 'left',
          [['left', t('print.tpl.align.left')], ['center', t('print.tpl.align.center')], ['right', t('print.tpl.align.right')]],
          v => ((v === 'left' ? delete x.align : (x.align = v)), drawPreview()),
          t('print.tpl.align')
        ),
        h('span', { class: 'tpl-actions' }, bold, iconBtn('trash', t('print.tpl.removeText'), (e: Event) => (e.stopPropagation(), b.texts.splice(i, 1), (selectedText = -1), renderTexts(), drawPreview())))
      )
    })
    replace(
      textsBox,
      h('div', { class: 'tpl-tr head' }, h('span', null, t('print.tpl.text')), h('span', null, t('print.tpl.x')), h('span', null, t('print.tpl.y')), h('span', null, t('print.tpl.size')), h('span', null, t('print.tpl.align')), h('span')),
      ...(rows.length ? rows : [h('p', { class: 'tpl-empty' }, t('print.tpl.noTexts'))]),
      b.texts.length < PRINT_LIMITS.texts
        ? h(
            'div',
            { class: 'tpl-tfoot' },
            addBtn(t('print.tpl.addText'), () => {
              b.texts.push({ x: b.widthMm - 60, y: b.heightMm - 20, size: 9, text: '{sheet}' } satisfies BlankText)
              selectedText = b.texts.length - 1
              place.set('text')
              renderTexts()
              drawPreview()
            })
          )
        : null
    )
  }

  /** Preview: the page (its picture when it can be drawn), the drawing window, the legend box and the texts. */
  const drawPreview = () => {
    const b = blank()
    const g = canvas.getContext('2d')
    if (!g) return
    canvas.hidden = !b
    if (!b) return
    const W = 560
    const k = W / b.widthMm
    canvas.width = W
    canvas.height = Math.round(b.heightMm * k)
    g.fillStyle = '#fff'
    g.fillRect(0, 0, canvas.width, canvas.height)
    if (picture) g.drawImage(picture, 0, 0, canvas.width, canvas.height)
    const box = (r: PaperRect, color: string, label: string) => {
      g.fillStyle = `${color}22`
      g.strokeStyle = color
      g.lineWidth = 1.5
      g.fillRect(r.x * k, r.y * k, r.w * k, r.h * k)
      g.strokeRect(r.x * k, r.y * k, r.w * k, r.h * k)
      g.fillStyle = color
      g.font = '11px system-ui, sans-serif'
      g.fillText(label, r.x * k + 4, r.y * k + 13)
    }
    box(b.drawing, '#0b6bcb', t('print.tpl.place.drawing'))
    if (b.legend) box(b.legend, '#16a34a', t('print.tpl.place.legend'))
    b.texts.forEach((x, i) => {
      const px = (x.size / PT_PER_MM) * k
      g.font = `${x.bold ? '600 ' : ''}${Math.max(6, px)}px system-ui, sans-serif`
      g.fillStyle = i === selectedText ? '#d97706' : '#b91c1c'
      g.textAlign = x.align === 'center' ? 'center' : x.align === 'right' ? 'right' : 'left'
      g.textBaseline = 'top'
      g.fillText(x.text, x.x * k, x.y * k)
      g.textAlign = 'left'
      g.textBaseline = 'alphabetic'
    })
  }

  // placing with the mouse: drag a rectangle for the window or legend, click for the selected text
  let drag: { x: number; y: number } | undefined
  const mmAt = (e: PointerEvent) => {
    const b = blank()!
    const r = canvas.getBoundingClientRect()
    return { x: Math.min(b.widthMm, Math.max(0, ((e.clientX - r.left) / r.width) * b.widthMm)), y: Math.min(b.heightMm, Math.max(0, ((e.clientY - r.top) / r.height) * b.heightMm)) }
  }
  canvas.addEventListener('pointerdown', e => {
    const b = blank()
    if (!b) return
    const p = mmAt(e)
    if (place.value() === 'text') {
      const x = b.texts[selectedText]
      if (!x) return d.status(t('print.tpl.pickText'), 'warn')
      x.x = r1(p.x)
      x.y = r1(p.y)
      renderTexts()
      drawPreview()
      return
    }
    drag = p
    canvas.setPointerCapture(e.pointerId)
  })
  canvas.addEventListener('pointermove', e => {
    const b = blank()
    if (!b || !drag) return
    const p = mmAt(e)
    const r = { x: r1(Math.min(drag.x, p.x)), y: r1(Math.min(drag.y, p.y)), w: r1(Math.abs(p.x - drag.x)), h: r1(Math.abs(p.y - drag.y)) }
    if (r.w < 5 || r.h < 5) return
    if (place.value() === 'drawing') b.drawing = r
    else b.legend = r
    drawPreview()
  })
  canvas.addEventListener('pointerup', () => {
    if (!drag) return
    drag = undefined
    renderRects()
  })

  const loadPicture = async () => {
    picture = undefined
    const b = blank()
    if (!b || !d.renderPdfPage) return drawPreview()
    blankBytes ??= await d.getFile(b.fileId)
    if (!blankBytes) return drawPreview()
    const img = await d.renderPdfPage(blankBytes, b.page, 1120).catch(() => undefined)
    if (img) {
      const c = document.createElement('canvas')
      c.width = img.width
      c.height = img.height
      c.getContext('2d')!.putImageData(new ImageData(img.rgba as Uint8ClampedArray<ArrayBuffer>, img.width, img.height), 0, 0)
      picture = c
    }
    drawPreview()
  }

  /** Pages of the blank PDF and their sizes (mm). */
  let pageSizes: { w: number; h: number }[] = []
  const readPages = async (data: ArrayBuffer): Promise<boolean> => {
    try {
      // loaded when a blank is read: pdf-lib stays out of the app's main code (as for printing)
      const [{ PDFDocument }, { pageView }] = await Promise.all([import('pdf-lib'), import('../app/pdfPageView')])
      const doc = await PDFDocument.load(data, { updateMetadata: false })
      // as shown: crop box, turned by /Rotate (as the preview draws it and the print places it)
      pageSizes = doc.getPages().map(p => {
        const v = pageView(p)
        return { w: v.width / PT_PER_MM, h: v.height / PT_PER_MM }
      })
      return pageSizes.length > 0
    } catch {
      return false
    }
  }
  const blankWork = h('div', { class: 'tpl-blank-work' })
  const showBlank = () => {
    const b = blank()
    blankName.textContent = b ? `${b.name} — ${fmtInput(b.widthMm, 0)} × ${fmtInput(b.heightMm, 0)} ${t('print.tpl.mm')}` : t('print.tpl.noBlank')
    blankName.classList.toggle('none', !b)
    replace(pageSel, ...pageSizes.map((_, i) => h('option', { value: String(i), selected: i === b?.page }, t('print.tpl.page', { n: i + 1 }))))
    pageSel.hidden = pageSizes.length < 2
    blankWork.hidden = !b
    renderRects()
    renderTexts()
    void loadPicture()
  }
  pageSel.addEventListener('change', () => {
    const b = blank()
    const i = Number(pageSel.value)
    if (!b || !pageSizes[i]) return
    b.page = i
    b.widthMm = pageSizes[i].w
    b.heightMm = pageSizes[i].h
    fitInside(b)
    showBlank()
  })
  const pickBlank = () =>
    pickFile('.pdf,application/pdf', async f => {
      if (f.size > PRINT_LIMITS.blank) return d.status(t('print.tpl.tooBig', { name: f.name, mb: fmt(PRINT_LIMITS.blank / 1048576, 0) }), 'error')
      const data = await f.arrayBuffer()
      if (printFileKind(new Uint8Array(data)) !== 'pdf' || !(await readPages(data))) return d.status(t('print.tpl.notPdf', { name: f.name }), 'error')
      const rec = await d.putFile(f.name, data)
      blankBytes = data
      const s = pageSizes[0]
      const old = tpl.blank
      tpl.blank = {
        fileId: rec.id,
        name: f.name,
        size: rec.size,
        page: 0,
        widthMm: s.w,
        heightMm: s.h,
        drawing: old?.drawing ?? defaultWindow(s.w, s.h),
        ...(old?.legend ? { legend: old.legend } : {}),
        texts: old?.texts ?? []
      }
      fitInside(tpl.blank)
      showBlank()
    })

  replace(
    blankWork,
    h(
      'div',
      { class: 'pd-cols tpl-blank-cols' },
      h(
        'div',
        { class: 'pd-col' },
        h('div', { class: 'tpl-place' }, h('span', { class: 'pd-label' }, t('print.tpl.placeWhat')), place.el),
        canvas,
        h('p', { class: 'pd-note' }, t('print.tpl.placeHint'))
      ),
      h('div', { class: 'pd-col' }, section(t('print.tpl.place.drawing'), drawingBox), section(t('print.tpl.place.legend'), legendBox))
    ),
    h('div', { class: 'pd-wide' }, section(t('print.tpl.texts'), textsBox))
  )
  const blankPart = h(
    'div',
    { class: 'tpl-part' },
    h(
      'div',
      { class: 'pd-wide' },
      section(
        t('print.tpl.blankFile'),
        h('p', { class: 'pd-note' }, t('print.tpl.blankIntro')),
        h('div', { class: 'pd-field' }, h('span', { class: 'pd-label' }, t('print.tpl.file')), h('div', { class: 'tpl-file' }, blankName, h('span', { class: 'tpl-file-btns' }, pageSel, h('button', { type: 'button', class: 'btn', onclick: pickBlank }, t('print.tpl.choose')))))
      )
    ),
    blankWork
  )

  // ------------------------------------------------------------------ kind and the dialog
  const showKind = () => {
    built.hidden = kind.value() !== 'built'
    blankPart.hidden = kind.value() !== 'blank'
    if (kind.value() === 'blank') drawPreview()
  }
  const kind = segmented<'built' | 'blank'>([['built', t('print.tpl.kind.built')], ['blank', t('print.tpl.kind.blank')]], tpl.blank ? 'blank' : 'built', showKind, t('print.tpl.kind'))
  const nameInput = h('input', { type: 'text', value: tpl.name, maxlength: '200', autocomplete: 'off' }) as HTMLInputElement

  // the note under the dialog: the fields hint, or what keeps the template from being saved
  const noteText = h('span', null, t('print.tpl.fieldsHint'))
  const footNote = h('span', { class: 'pd-foot-note', role: 'status' }, icon('info', 'ico sm'), noteText)
  const showProblem = (msg: string | undefined) => {
    noteText.textContent = msg ?? t('print.tpl.fieldsHint')
    footNote.classList.toggle('err', !!msg)
  }

  return new Promise(resolve => {
    let saved = false
    const form = h(
      'form',
      { method: 'dialog' },
      h('h3', null, t('print.tpl.editTitle')),
      h(
        'div',
        { class: 'dlg-body' },
        h('div', { class: 'pd-wide tpl-head' }, field(t('print.tpl.name'), nameInput), h('div', { class: 'pd-field' }, h('span', { class: 'pd-label' }, t('print.tpl.kind')), kind.el)),
        built,
        blankPart
      ),
      h(
        'div',
        { class: 'dlg-buttons' },
        fieldBtn,
        footNote,
        h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, t('cmd.cancel')),
        h(
          'button',
          {
            type: 'button',
            class: 'btn primary',
            onclick: () => {
              tpl.name = nameInput.value.trim() || tpl.name || t('print.tpl.untitled')
              if (kind.value() === 'blank' && !tpl.blank) return showProblem(t('print.tpl.needBlank'))
              // checked here, as it will be when kept: what cannot be kept is told, the dialog stays open
              const candidate: PrintTemplate = JSON.parse(JSON.stringify(tpl))
              if (kind.value() === 'built') delete candidate.blank
              const problem = templateProblem(candidate)
              if (problem) return showProblem(problem)
              if (kind.value() === 'built') delete tpl.blank
              saved = true
              dlg.close()
            }
          },
          t('print.tpl.save')
        )
      )
    )
    const dlg = h('dialog', { class: 'dlg print-dialog tpl-dialog' }, form) as HTMLDialogElement
    dlgEl = dlg
    dlg.addEventListener('input', () => showProblem(undefined))
    dlg.addEventListener('change', () => showProblem(undefined))
    dlg.addEventListener('close', () => {
      closeMenu()
      dlg.remove()
      resolve(saved ? tpl : null)
    })
    document.body.append(dlg)
    showKind()
    if (tpl.blank) {
      void d.getFile(tpl.blank.fileId).then(async data => {
        blankBytes = data
        if (data) await readPages(data)
        showBlank()
      })
    } else showBlank()
    dlg.showModal()
    nameInput.focus()
  })
}

/** The drawing window of a new blank: inside the page with margins, room left at the bottom for a title block. */
export function defaultWindow(wMm: number, hMm: number): PaperRect {
  const m = Math.min(10, wMm * 0.05, hMm * 0.05)
  const below = Math.min(50, hMm * 0.25)
  return { x: m, y: m, w: Math.max(5, wMm - 2 * m), h: Math.max(5, hMm - 2 * m - below) }
}

/** What keeps the template from being saved, by the field it is in; undefined — it can be saved. */
export function templateProblem(tpl: PrintTemplate): string | undefined {
  try {
    readPrintTemplate(tpl, 'printTemplate', (path, what) => {
      throw new TemplateProblem(path, what)
    })
    return undefined
  } catch (e) {
    if (!(e instanceof TemplateProblem)) return (e as Error).message
    const p = e.path
    const rect = /\.blank\.(drawing|legend)$/.test(p)
    const field = p.includes('.blank.drawing')
      ? t('print.tpl.place.drawing')
      : p.includes('.blank.legend')
        ? t('print.tpl.place.legend')
        : p.includes('.blank.texts')
          ? t('print.tpl.texts')
          : p.includes('.blank')
            ? t('print.tpl.blankFile')
            : p.includes('.cells')
              ? t('print.tpl.titleBlock')
              : p.includes('.logo')
                ? t('print.tpl.logo')
                : p.endsWith('.header')
                  ? t('print.tpl.header')
                  : p.endsWith('.footer')
                    ? t('print.tpl.footer')
                    : p.endsWith('.margin')
                      ? t('print.tpl.margin')
                      : p.endsWith('.titleHeight')
                        ? t('print.tpl.titleHeight')
                        : p.endsWith('.name')
                          ? t('print.tpl.name')
                          : p
    return t('print.tpl.invalid', { field, what: rect ? t('print.tpl.tooSmall') : e.what })
  }
}
class TemplateProblem extends Error {
  constructor(
    readonly path: string,
    readonly what: string
  ) {
    super(`${path}: ${what}`)
  }
}

/** The window and legend kept on the page (after another page or file was chosen). */
function fitInside(b: PrintBlank): void {
  const fit = (r: PaperRect): PaperRect => {
    // at least 5 mm (as the template is checked), on the page
    const w = Math.max(Math.min(5, b.widthMm), Math.min(r.w, b.widthMm))
    const hh = Math.max(Math.min(5, b.heightMm), Math.min(r.h, b.heightMm))
    return { x: Math.max(0, Math.min(r.x, b.widthMm - w)), y: Math.max(0, Math.min(r.y, b.heightMm - hh)), w, h: hh }
  }
  b.drawing = fit(b.drawing)
  if (b.legend) b.legend = fit(b.legend)
  for (const x of b.texts) {
    x.x = Math.min(x.x, b.widthMm)
    x.y = Math.min(x.y, b.heightMm)
  }
}

/** Let the user pick one file (the picker opens from the click being handled); the input is put in `parent`. */
function chooseFile(parent: HTMLElement, accept: string, then: (f: File) => Promise<void>): void {
  const inp = h('input', { type: 'file', accept, class: 'offscreen' }) as HTMLInputElement
  inp.addEventListener('change', () => {
    const f = inp.files?.[0]
    inp.remove()
    if (f) void then(f)
  })
  parent.append(inp)
  inp.click()
}
