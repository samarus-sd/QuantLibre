// "BOQ from Excel": the client's bill of quantities (.xlsx) kept with the project; its rows linked to workbook
// rows or groups (matched by code and description, changed by hand); saved filled in — only the quantity cells
// change, the rest of the file stays as it was.
import type { BoqTemplate } from '../core/model'
import { colIndex } from '../core/xlsx'
import { fillXlsx, openXlsx, readSheet, type SheetData, XLSX_LIMITS, XlsxError, type XlsxBook } from '../core/xlsxRead'
import { autoLinks, boqRows, boqValues, guessColumns, linkValue } from '../core/boq'
import type { ProjectStore } from '../core/project'
import { type Calc, firstLine, rowTree } from '../core/workbook'
import { groupName } from '../core/names'
import { fmt } from '../core/units'
import { t } from '../i18n'
import { modal } from './dialogs'
import { download, h, replace, safeFileName } from './dom'
import { icon } from './icons'
import { closeMenu, openMenu } from './menu'

export interface BoqDeps {
  store: ProjectStore
  calc(): Calc
  putFile(name: string, data: ArrayBuffer): Promise<{ id: string; size: number }>
  getFile(id: string): Promise<ArrayBuffer | undefined>
  status(msg: string, kind?: 'info' | 'warn' | 'error'): void
  /** A failure to keep in the error log. */
  log(area: 'import' | 'export', msg: string, detail?: unknown): void
}

const xlsxMessage = (e: unknown) => (e instanceof XlsxError ? t(`boq.err.${e.code}`) : (e as Error).message)

export function boqDialog(d: BoqDeps): void {
  const box = h('div', { class: 'boq' })
  const fileInput = h('input', { type: 'file', accept: '.xlsx', class: 'offscreen' })
  let current: string | undefined = d.store.project.boqs?.[0]?.id
  const books = new Map<string, XlsxBook | null>()
  let filter = ''
  const ro = () => d.store.readOnly

  const bookOf = async (b: BoqTemplate): Promise<XlsxBook | null> => {
    if (books.has(b.fileId)) return books.get(b.fileId)!
    const data = await d.getFile(b.fileId)
    let book: XlsxBook | null = null
    if (data) {
      try {
        book = openXlsx(new Uint8Array(data))
      } catch (e) {
        d.log('import', t('boq.err.open', { name: b.name, error: xlsxMessage(e) }), e)
      }
    }
    books.set(b.fileId, book)
    return book
  }

  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0]
    fileInput.value = ''
    if (!f) return
    try {
      if (f.size > XLSX_LIMITS.file) throw new XlsxError('tooBig')
      const data = await f.arrayBuffer()
      const book = openXlsx(new Uint8Array(data))
      if (!book.sheets.length) throw new XlsxError('noSheet')
      // the sheet whose header names a quantity column, else the first one
      let pick = { sheet: book.sheets[0].name, cols: {} as ReturnType<typeof guessColumns>['cols'], headerRow: undefined as number | undefined }
      for (const s of book.sheets.slice(0, 20)) {
        const g = guessColumns(readSheet(book, s.name, 60))
        if (g.cols.qtyCol) {
          pick = { sheet: s.name, cols: g.cols, headerRow: g.headerRow }
          break
        }
      }
      const stored = await d.putFile(f.name, data)
      books.set(stored.id, book)
      const b = d.store.addBoq({ name: f.name.slice(0, 200), fileId: stored.id, size: stored.size, sheet: pick.sheet, qtyCol: pick.cols.qtyCol ?? 'D', codeCol: pick.cols.codeCol, descCol: pick.cols.descCol, rateCol: pick.cols.rateCol })
      current = b.id
      const sheet = readSheet(book, b.sheet)
      const links = autoLinks(d.store.project, boqRows(sheet, b, pick.headerRow))
      if (links.length) d.store.setBoqLinks(b.id, links)
      d.status(t('boq.added', { name: b.name, n: links.length }))
    } catch (e) {
      const msg = t('boq.err.open', { name: f.name, error: xlsxMessage(e) })
      d.status(msg, 'error')
      d.log('import', msg, e)
    }
    void render()
  })

  const save = async (b: BoqTemplate) => {
    const book = await bookOf(b)
    if (!book) return d.status(t('boq.err.noFile', { name: b.name }), 'warn')
    try {
      const values = boqValues(d.store.project, d.calc(), b)
      const res = fillXlsx(book, b.sheet, values)
      const name = b.name.replace(/\.xlsx$/i, '')
      download(`${safeFileName(name)} — QuantLibre.xlsx`, new Blob([res.bytes as Uint8Array<ArrayBuffer>], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
      const unset = b.links.length - values.length
      d.status(t('boq.saved', { n: res.written }) + (res.skipped.length ? ' ' + t('boq.skipped', { cells: res.skipped.slice(0, 10).join(', ') }) : '') + (unset ? ' ' + t('boq.noValue', { n: unset }) : ''), res.skipped.length || unset ? 'warn' : 'info')
      if (res.skipped.length) d.log('export', t('boq.skipped', { cells: res.skipped.join(', ') }))
    } catch (e) {
      const msg = t('boq.err.save', { error: xlsxMessage(e) })
      d.status(msg, 'error')
      d.log('export', msg, e)
    }
  }

  /** The choice of a link target: shown as text, a select only once clicked (a long list per row is heavy). */
  const targetCell = (b: BoqTemplate, row: number) => {
    const p = d.store.project
    const link = b.links.find(l => l.row === row)
    const label = link?.rowId
      ? (() => {
          const r = p.workbook?.find(x => x.id === link.rowId)
          return r ? `${r.code ? r.code + ' ' : ''}${firstLine(r.description)}` : '?'
        })()
      : link?.groupId
        ? groupName(p.groups.find(g => g.id === link.groupId) ?? { name: '?', kind: 'area' })
        : ''
    const btn = h('button', { type: 'button', class: 'linklike boq-target' + (link ? '' : ' muted'), disabled: ro() }, label || t('boq.link.none'))
    btn.addEventListener('click', () => {
      const sel = h(
        'select',
        { class: 'boq-select' },
        h('option', { value: '' }, t('boq.link.none')),
        h('optgroup', { label: t('pane.workbook') }, ...rowTree(p.workbook ?? []).map(({ row: r, depth }) => h('option', { value: `r:${r.id}`, selected: link?.rowId === r.id }, `${'  '.repeat(depth - 1)}${r.code ? r.code + ' ' : ''}${firstLine(r.description)}`))),
        h('optgroup', { label: t('xlsx.sheet.groups') }, ...p.groups.map(g => h('option', { value: `g:${g.id}`, selected: link?.groupId === g.id }, groupName(g))))
      )
      const done = () => {
        const v = sel.value
        d.store.setBoqLinks(b.id, [{ row, ...(v.startsWith('r:') ? { rowId: v.slice(2) } : v.startsWith('g:') ? { groupId: v.slice(2) } : {}) }])
        void render()
      }
      sel.addEventListener('change', done)
      sel.addEventListener('blur', () => void render())
      btn.replaceWith(sel)
      sel.focus()
    })
    return btn
  }

  /** A column of the sheet: its letter and, when the sheet has a header row, the caption in it ("C — Qty"). */
  const colSelect = (b: BoqTemplate, sheet: SheetData, field: 'codeCol' | 'descCol' | 'qtyCol' | 'rateCol', optional: boolean, headerRow?: number) => {
    const cols = [...new Set([...sheet.cols, b[field] ?? ''])].filter(Boolean).sort((a, c) => colIndex(a) - colIndex(c))
    const caption = (c: string) => {
      const text = headerRow ? sheet.rows.get(headerRow)?.get(c)?.text?.trim() : ''
      return text ? `${c} — ${text.length > 40 ? text.slice(0, 39) + '…' : text}` : c
    }
    return h(
      'select',
      { disabled: ro(), onchange: (e: Event) => {
        const v = (e.target as HTMLSelectElement).value
        d.store.updateBoq(b.id, { [field]: v || undefined })
        void render()
      } },
      optional ? h('option', { value: '' }, '—') : null,
      ...cols.map(c => h('option', { value: c, selected: b[field] === c }, caption(c)))
    )
  }

  const section = (title: string, ...children: (Node | null)[]) => h('section', { class: 'pd-sec' }, h('h4', null, title), ...children)
  const field = (label: string, control: Node) => h('label', { class: 'pd-field' }, h('span', { class: 'pd-label' }, label), control)
  // the footer: what the file holds and how much is linked, the saving
  const stats = h('span', { class: 'pd-foot-note' })
  const saveBtn = h('button', { type: 'button', class: 'btn primary', hidden: true }, t('boq.save'))
  saveBtn.addEventListener('click', () => {
    const b = d.store.project.boqs?.find(x => x.id === current)
    if (b) void save(b)
  })
  const fileMenu = (at: HTMLElement, b: BoqTemplate | undefined) =>
    openMenu(
      at,
      [
        { label: t('boq.open'), icon: 'import', disabled: ro(), run: () => fileInput.click() },
        ...(b ? ['sep' as const, { label: t('boq.remove'), icon: 'trash' as const, danger: true, disabled: ro(), run: () => {
          d.store.removeBoq(b.id)
          void render()
        } }] : [])
      ],
      { parent: dlg }
    )

  const render = async () => {
    const p = d.store.project
    const list = p.boqs ?? []
    if (current && !list.some(b => b.id === current)) current = list[0]?.id
    const b = list.find(x => x.id === current)
    saveBtn.hidden = !b
    stats.textContent = ''
    if (!b) {
      return replace(
        box,
        h('div', { class: 'pd-wide' }, h('p', { class: 'pd-note boq-intro' }, t('boq.intro')), h('button', { type: 'button', class: 'btn', disabled: ro(), onclick: () => fileInput.click() }, icon('import', 'ico xs'), t('boq.open')), fileInput)
      )
    }
    const more = h('button', { type: 'button', class: 'btn pd-icon-btn', 'aria-label': t('boq.more'), dataset: { tip: t('boq.more') } }, icon('more', 'ico sm'))
    more.addEventListener('click', () => fileMenu(more, b))
    const fileSel = h('select', { onchange: (e: Event) => {
      current = (e.target as HTMLSelectElement).value
      void render()
    } }, ...list.map(x => h('option', { value: x.id, selected: x.id === current }, x.name)))
    const fileRow = field(t('boq.file'), h('div', { class: 'pd-inline' }, fileSel, more, fileInput))
    const book = await bookOf(b)
    const problem = !book ? t('boq.err.noFile', { name: b.name }) : !book.sheets.some(s => s.name === b.sheet) ? t('boq.err.sheetGone', { sheet: b.sheet }) : ''
    if (!book || problem) return replace(box, h('div', { class: 'pd-wide' }, section(t('boq.section.file'), fileRow), h('p', { class: 'warntext' }, problem)))
    const sheet = readSheet(book, b.sheet)
    const g = guessColumns(sheet)
    const headerRow = g.cols.qtyCol === b.qtyCol ? g.headerRow : 0
    const rows = boqRows(sheet, b, headerRow)
    const calc = d.calc()
    const q = filter.trim().toLowerCase()
    const shown = rows.filter(r => !q || r.code.toLowerCase().includes(q) || r.description.toLowerCase().includes(q)).slice(0, 2000)
    stats.textContent = `${t('boq.stats', { rows: rows.length, linked: b.links.length })}${sheet.cut ? ' ' + t('boq.cut') : ''} ${t('boq.onlyQty')}`
    const sheetSel = h('select', { disabled: ro(), onchange: (e: Event) => {
      d.store.updateBoq(b.id, { sheet: (e.target as HTMLSelectElement).value })
      void render()
    } }, ...book.sheets.map(s => h('option', { value: s.name, selected: s.name === b.sheet }, s.name)))
    const match = h('button', { type: 'button', class: 'btn', disabled: ro(), dataset: { tip: t('boq.match.tip') }, onclick: () => {
      const before = b.links.length
      d.store.setBoqLinks(b.id, autoLinks(d.store.project, rows, b.links))
      d.status(t('boq.matched', { n: (d.store.project.boqs?.find(x => x.id === b.id)?.links.length ?? before) - before }))
      void render()
    } }, icon('link', 'ico xs'), t('boq.match'))
    replace(
      box,
      h(
        'div',
        { class: 'pd-cols' },
        h('div', { class: 'pd-col' }, section(t('boq.section.file'), fileRow, field(t('boq.sheet'), sheetSel))),
        h(
          'div',
          { class: 'pd-col' },
          section(
            t('boq.section.columns'),
            field(t('wb.col.code'), colSelect(b, sheet, 'codeCol', true, headerRow)),
            field(t('wb.col.description'), colSelect(b, sheet, 'descCol', true, headerRow)),
            field(t('wb.col.qty'), colSelect(b, sheet, 'qtyCol', false, headerRow))
          )
        )
      ),
      h(
        'div',
        { class: 'pd-wide boq-rows' },
        h(
          'div',
          { class: 'boq-tools' },
          h('input', { type: 'search', class: 'boq-search', placeholder: t('boq.search'), value: filter, oninput: (e: Event) => {
            filter = (e.target as HTMLInputElement).value
            void render().then(() => box.querySelector<HTMLInputElement>('input[type=search]')?.focus())
          } }),
          match
        ),
        h(
          'div',
          { class: 'tablewrap boq-wrap' },
          h(
            'table',
            { class: 'boq-table' },
            h('thead', null, h('tr', null, h('th', null, '#'), h('th', null, t('wb.col.code')), h('th', null, t('wb.col.description')), h('th', { class: 'num' }, t('boq.inFile')), h('th', null, t('boq.link')), h('th', { class: 'num' }, t('boq.value')))),
            h(
              'tbody',
              null,
              ...shown.map(r => {
                const link = b.links.find(l => l.row === r.row)
                const v = link ? linkValue(p, calc, link) : undefined
                return h(
                  'tr',
                  { class: link ? 'on' : '' },
                  h('td', { class: 'muted' }, String(r.row)),
                  h('td', null, r.code),
                  h('td', { class: 'desc' }, r.description),
                  h('td', { class: 'num' + (r.qty?.formula || !r.qty?.text ? ' muted' : '') }, r.qty?.formula ? 'ƒ' : (r.qty?.text || '—')),
                  h('td', null, targetCell(b, r.row)),
                  h('td', { class: 'num' + (link ? '' : ' muted') }, link ? (v === undefined ? t('wb.error') : fmt(v, 3)) : '—')
                )
              })
            )
          )
        )
      )
    )
  }
  void render()
  const dlg = modal(t('boq.title'), [box], () => closeMenu(), t('cmd.close'), false)
  dlg.classList.add('print-dialog', 'boq-dialog')
  // Close stays the plain button; saving the filled file is the main action
  const buttons = dlg.querySelector('.dlg-buttons')
  buttons?.querySelector('.btn.primary')?.classList.remove('primary')
  buttons?.prepend(stats)
  buttons?.append(saveBtn)
  dlg.showModal()
}
