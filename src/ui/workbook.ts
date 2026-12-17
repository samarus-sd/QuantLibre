// The "Workbook" tab: headings and items whose quantities come from measurement groups (through a zone
// filter) or formulas, with rates and amounts. The table on the left (a cell is edited in place on a double
// click), the selected row's editor on the right: linked groups, zone filter, quantity and rate formulas.
import type { DimensionGroup, Project, WorkbookRow } from '../core/model'
import { type Calc, firstLine, groupUnit, MAX_DESCRIPTION, MAX_ROW_DEPTH, rowDepth, type RowResult, rowTree } from '../core/workbook'
import { CONTEXT_NAMES } from '../core/formula'
import { formulaErrorText, NO_ZONE, type ProjectStore } from '../core/project'
import { folderPathText } from '../core/tree'
import { groupName, zoneCategoryName } from '../core/names'
import { fmt } from '../core/units'
import { t } from '../i18n'
import { h, replace } from './dom'
import { icon, type IconName } from './icons'

export interface WorkbookDeps {
  store: ProjectStore
  calc(): Calc
  status(msg: string, kind?: 'info' | 'warn' | 'error'): void
  confirm(title: string, text: string, ok?: string, opts?: { danger?: boolean; note?: string }): Promise<boolean>
  /** Select a group in the tree and show its measurements. */
  showGroup(id: string): void
  variables(): void
  boq(): void
  exportXlsx(): void
  /** Groups dragged from the groups tree: its drag data type, and the groups a dragged key stands for. */
  dragGroups?: { type: string; ids(key: string): string[] }
}

type Field = 'code' | 'description' | 'qty' | 'unit' | 'rate' | 'note'
const CELL_FIELDS: Field[] = ['code', 'description', 'qty', 'unit', 'rate']

/** Keeps the focused field (and its caret) of `root` across a rebuild of it. */
function keepFocus(root: HTMLElement, rebuild: () => void) {
  const a = document.activeElement as HTMLInputElement | null
  const key = a && root.contains(a) ? a.dataset.focusKey : undefined
  const sel = key && 'selectionStart' in a! ? [a!.selectionStart, a!.selectionEnd] : undefined
  rebuild()
  if (!key) return
  const next = root.querySelector<HTMLInputElement>(`[data-focus-key="${CSS.escape(key)}"]`)
  if (!next) return
  next.focus()
  if (sel && typeof next.setSelectionRange === 'function') {
    try {
      next.setSelectionRange(sel[0], sel[1])
    } catch {
      // not a text field
    }
  }
}

export class WorkbookPane {
  readonly el = h('div', { class: 'wb' })
  selected: string | undefined
  private readonly collapsed = new Set<string>()
  private groupFilter = ''
  /** A cell to edit once the table is drawn again (Tab moved to it). */
  private pendingEdit: { id: string; field: Field } | undefined
  private editing = false

  constructor(private readonly d: WorkbookDeps) {
    this.el.addEventListener('keydown', e => this.onKey(e))
    this.wireDrop()
  }

  // ---------------------------------------------------------------- groups dragged from the tree
  /** Onto a row: link the groups to it; onto free space: a row per group (after the selected row). */
  private wireDrop() {
    const drag = this.d.dragGroups
    if (!drag) return
    const ours = (e: DragEvent) => !this.ro && !!e.dataTransfer?.types.includes(drag.type)
    const rowAt = (e: DragEvent) => (e.target as Element | null)?.closest?.<HTMLElement>('tbody tr[data-id]') ?? null
    const clear = () => {
      this.el.classList.remove('dropzone')
      this.el.querySelectorAll('.dropinto').forEach(x => x.classList.remove('dropinto'))
    }
    this.el.addEventListener('dragover', e => {
      if (!ours(e)) return
      e.preventDefault()
      e.dataTransfer!.dropEffect = 'move'
      const tr = rowAt(e)
      clear()
      if (tr) tr.classList.add('dropinto')
      else this.el.classList.add('dropzone')
    })
    this.el.addEventListener('dragleave', e => {
      if (!this.el.contains(e.relatedTarget as Node | null)) clear()
    })
    this.el.addEventListener('drop', e => {
      if (!ours(e)) return
      e.preventDefault()
      const tr = rowAt(e)
      clear()
      const ids = drag.ids(e.dataTransfer!.getData(drag.type))
      if (!ids.length) return
      if (tr) this.linkGroups(tr.dataset.id!, ids)
      else
        this.run(() => {
          const add = this.d.store.addWorkbookRowsForGroups(ids, this.selected)
          if (add.length) {
            this.selected = add[0].id
            this.d.status(t('wb.built', { n: add.length }))
          }
        })
    })
  }

  private linkGroups(rowId: string, ids: string[]) {
    const rows = this.p.workbook ?? []
    const row = rows.find(r => r.id === rowId)
    if (!row) return
    if (rows.some(r => r.parentId === rowId)) return this.d.status(t('wb.drop.heading'), 'warn')
    const have = new Set(row.groupIds ?? [])
    const add = ids.filter(id => !have.has(id))
    this.selected = rowId
    if (!add.length) {
      this.d.status(t('wb.drop.already'), 'warn')
      return this.render()
    }
    this.run(() => this.d.store.updateWorkbookRow(rowId, { groupIds: [...have, ...add] }))
    const names = add.map(id => this.p.groups.find(g => g.id === id)).filter((g): g is DimensionGroup => !!g).map(groupName)
    this.d.status(t('wb.drop.linked', { row: firstLine(row.description) || row.code || '…', names: names.join(', ') }))
  }

  private get p(): Readonly<Project> {
    return this.d.store.project
  }

  private get ro(): boolean {
    return this.d.store.readOnly
  }

  private run(fn: () => void) {
    try {
      fn()
    } catch (e) {
      this.d.status((e as Error).message, 'warn')
    }
  }

  render(): void {
    if (this.editing) return
    const rows = this.p.workbook ?? []
    if (this.selected && !rows.some(r => r.id === this.selected)) this.selected = undefined
    keepFocus(this.el, () => replace(this.el, this.toolbar(), rows.length ? h('div', { class: 'wb-main' }, this.table(), this.editor()) : this.empty()))
    if (this.pendingEdit) {
      const { id, field } = this.pendingEdit
      this.pendingEdit = undefined
      const td = this.el.querySelector<HTMLElement>(`tr[data-id="${CSS.escape(id)}"] td[data-field="${field}"]`)
      if (td) this.editCell(td)
    }
  }

  // ---------------------------------------------------------------- toolbar
  private toolbar(): HTMLElement {
    const sel = this.selected ? this.d.store.workbookRow(this.selected) : undefined
    const rows = this.p.workbook ?? []
    const btn = (ic: IconName, label: string, tip: string, on: () => void, disabled = false, text = false) =>
      h('button', { type: 'button', class: text ? 'btn small' : 'iconbtn', disabled, 'aria-label': label, dataset: { tip: `${label}\n${tip}` }, onclick: on }, icon(ic, text ? 'ico xs' : 'ico sm'), text ? label : null)
    const sibs = sel ? rows.filter(r => r.parentId === sel.parentId) : []
    const k = sel ? sibs.findIndex(r => r.id === sel.id) : -1
    const currency = h('input', {
      type: 'text',
      class: 'wb-cur',
      value: this.p.currency ?? '',
      maxlength: '8',
      placeholder: '¤',
      disabled: this.ro,
      autocomplete: 'off',
      dataset: { tip: t('wb.currency.tip'), focusKey: 'currency' },
      onchange: (e: Event) => this.run(() => this.d.store.setCurrency((e.target as HTMLInputElement).value))
    })
    const total = this.d.calc().total()
    return h(
      'div',
      { class: 'wb-tools' },
      btn('rowAdd', t('wb.add'), t('wb.add.tip'), () => this.add({ after: this.selected }), this.ro),
      btn('rowChild', t('wb.addChild'), t('wb.addChild.tip'), () => this.add({ parentOf: this.selected }), this.ro || !sel || rowDepth(rows, sel.id) >= MAX_ROW_DEPTH),
      btn('trash', t('cmd.delete'), t('wb.delete.tip'), () => void this.remove(), this.ro || !sel),
      h('span', { class: 'sep' }),
      btn('arrowUp', t('wb.up'), t('wb.up.tip'), () => this.run(() => this.d.store.moveWorkbookRow(sel!.id, -1)), this.ro || k <= 0),
      btn('arrowDown', t('wb.down'), t('wb.down.tip'), () => this.run(() => this.d.store.moveWorkbookRow(sel!.id, 1)), this.ro || k < 0 || k >= sibs.length - 1),
      btn('outdent', t('wb.outdent'), t('wb.outdent.tip'), () => this.run(() => this.d.store.indentWorkbookRow(sel!.id, -1)), this.ro || !sel?.parentId),
      btn('indent', t('wb.indent'), t('wb.indent.tip'), () => this.run(() => this.d.store.indentWorkbookRow(sel!.id, 1)), this.ro || k <= 0),
      h('span', { class: 'sep' }),
      btn('workbook', t('wb.fromGroups'), t('wb.fromGroups.tip'), () => this.fromGroups(), this.ro || !this.p.groups.length, true),
      btn('variable', t('wb.variables'), t('wb.variables.tip'), () => this.d.variables(), false, true),
      btn('link', t('boq.cmd'), t('boq.cmd.tip'), () => this.d.boq(), false, true),
      btn('xlsx', t('cmd.xlsx'), t('cmd.xlsx.tip'), () => this.d.exportXlsx(), false, true),
      h('span', { class: 'spacer' }),
      h('label', { class: 'row muted small' }, t('wb.currency'), currency),
      rows.length ? h('span', { class: 'wb-total' }, t('wb.total'), ': ', h('b', null, total === undefined ? '—' : fmt(total, 2)), this.p.currency ? ` ${this.p.currency}` : '') : null
    )
  }

  private empty(): HTMLElement {
    return h(
      'div',
      { class: 'wb-empty' },
      h('p', null, t('wb.empty')),
      h(
        'div',
        { class: 'row' },
        h('button', { type: 'button', class: 'btn primary', disabled: this.ro || !this.p.groups.length, onclick: () => this.fromGroups() }, icon('workbook', 'ico xs'), t('wb.fromGroups')),
        h('button', { type: 'button', class: 'btn', disabled: this.ro, onclick: () => this.add({}) }, icon('rowAdd', 'ico xs'), t('wb.add'))
      ),
      h('p', { class: 'muted small' }, t('wb.empty.hint')),
      this.d.dragGroups ? h('p', { class: 'muted small' }, t('wb.drop.hint')) : null
    )
  }

  private add(at: { after?: string; parentOf?: string }) {
    this.run(() => {
      const r = this.d.store.addWorkbookRow({}, at)
      this.selected = r.id
      if (at.parentOf) this.collapsed.delete(at.parentOf)
      this.pendingEdit = { id: r.id, field: 'description' }
    })
  }

  private fromGroups() {
    this.run(() => {
      const add = this.d.store.workbookFromGroups()
      this.d.status(add.length ? t('wb.built', { n: add.length }) : t('wb.built.none'), add.length ? 'info' : 'warn')
      if (add.length) this.selected = add[0].id
    })
  }

  private async remove() {
    const id = this.selected
    if (!id) return
    const rows = this.p.workbook ?? []
    const r = rows.find(x => x.id === id)
    const kids = rows.filter(x => x.parentId === id).length
    if (kids && !(await this.d.confirm(t('wb.delete.title'), t('wb.delete.text', { name: firstLine(r?.description ?? '') || r?.code || '…' }), t('cmd.delete'), { danger: true, note: t('dlg.canUndo') }))) return
    const i = rows.findIndex(x => x.id === id)
    this.run(() => {
      const n = this.d.store.removeWorkbookRows([id])
      const left = this.p.workbook ?? []
      this.selected = left[Math.min(i, left.length - 1)]?.id
      this.d.status(t('wb.deleted', { n }))
    })
  }

  // ---------------------------------------------------------------- table
  private table(): HTMLElement {
    const calc = this.d.calc()
    const res = calc.rows()
    const cur = this.p.currency ? `, ${this.p.currency}` : ''
    const tree = rowTree(this.p.workbook ?? [])
    const hasKids = new Set(tree.filter(x => x.row.parentId).map(x => x.row.parentId!))
    const hidden = new Set<string>()
    const body: HTMLElement[] = []
    for (const { row, depth } of tree) {
      if (row.parentId && (hidden.has(row.parentId) || this.collapsed.has(row.parentId))) {
        hidden.add(row.id)
        continue
      }
      body.push(this.tableRow(row, depth, res.get(row.id) ?? { heading: false }, hasKids.has(row.id)))
    }
    const total = calc.total()
    return h(
      'div',
      { class: 'wb-tablewrap tablewrap' },
      h(
        'table',
        { class: 'wb-table' },
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            h('th', { class: 'code' }, t('wb.col.code')),
            h('th', null, t('wb.col.description')),
            h('th', { class: 'num' }, t('wb.col.qty')),
            h('th', null, t('wb.col.unit')),
            h('th', { class: 'num' }, t('wb.col.rate') + cur),
            h('th', { class: 'num' }, t('wb.col.amount') + cur),
            h('th', null, t('wb.col.source'))
          )
        ),
        h('tbody', null, ...body),
        h('tfoot', null, h('tr', { class: 'sum' }, h('td'), h('td', null, t('wb.total')), h('td'), h('td'), h('td'), h('td', { class: 'num' }, total === undefined ? '' : fmt(total, 2)), h('td')))
      )
    )
  }

  private tableRow(row: WorkbookRow, depth: number, r: RowResult, kids: boolean): HTMLElement {
    const groups = (row.groupIds ?? []).map(id => this.p.groups.find(g => g.id === id)).filter((g): g is DimensionGroup => !!g)
    const errText = (e: RowResult['qtyError']) => (e ? formulaErrorText(e.error, e.detail) : '')
    const qtyCell = r.heading
      ? h('td', { class: 'num' })
      : h(
          'td',
          { class: 'num' + (r.qtyError ? ' err' : ''), dataset: { field: 'qty', tip: r.qtyError ? errText(r.qtyError) : row.qty ? `ƒ ${row.qty}` : '' } },
          row.qty ? h('span', { class: 'fx' }, 'ƒ') : null,
          r.qtyError ? t('wb.error') : r.qty === undefined ? '' : fmt(r.qty, 3)
        )
    const zoneText = this.zoneText(row.zones)
    const src: (Node | string)[] = []
    if (r.mixedUnits) src.push(h('span', { class: 'warnmark', dataset: { tip: t('wb.mixedUnits') } }, icon('warning', 'ico xs')))
    if (groups.length) src.push(groups.map(groupName).join(', '))
    if (zoneText) src.push(h('span', { class: 'muted' }, ` · ${zoneText}`))
    const twisty = kids
      ? h('button', { type: 'button', class: 'twisty', 'aria-label': t('wb.toggle'), onclick: (e: MouseEvent) => {
          e.stopPropagation()
          if (this.collapsed.has(row.id)) this.collapsed.delete(row.id)
          else this.collapsed.add(row.id)
          this.render()
        } }, icon(this.collapsed.has(row.id) ? 'chevronRight' : 'chevronDown', 'ico xs'))
      : h('span', { class: 'twisty' })
    const tr = h(
      'tr',
      {
        class: [r.heading ? 'heading' : '', row.id === this.selected ? 'sel' : '', r.qtyError || r.rateError ? 'bad' : ''].filter(Boolean).join(' '),
        tabindex: '-1',
        dataset: { id: row.id },
        onclick: () => this.select(row.id),
        ondblclick: (e: MouseEvent) => {
          // the description's field is the text inside its cell (beside the fold arrow)
          const td = (e.target as HTMLElement).closest<HTMLElement>('td')
          if (td && (td.dataset.field || td.querySelector('[data-field]')) && !this.ro) this.editCell(td)
        }
      },
      h('td', { class: 'code', dataset: { field: 'code' } }, row.code ?? ''),
      h('td', { class: 'desc', style: { paddingLeft: `${4 + (depth - 1) * 18}px` } }, twisty, h('span', { dataset: { field: 'description' }, class: 'dtext' }, row.description || h('span', { class: 'muted' }, t('wb.noDescription')))),
      qtyCell,
      h('td', { dataset: { field: r.heading ? '' : 'unit' } }, r.heading ? '' : (r.unit ?? '')),
      r.heading
        ? h('td', { class: 'num' })
        : h('td', { class: 'num' + (r.rateError ? ' err' : ''), dataset: { field: 'rate', tip: r.rateError ? errText(r.rateError) : '' } }, r.rateError ? t('wb.error') : r.rate === undefined ? '' : fmt(r.rate, 2)),
      h('td', { class: 'num amount' }, r.amount === undefined ? '' : fmt(r.amount, 2)),
      h('td', { class: 'src' }, ...src)
    )
    return tr
  }

  private zoneText(z: Record<string, string[]> | undefined): string {
    if (!z) return ''
    const parts: string[] = []
    for (const c of this.p.zoneCategories) {
      const ids = z[c.id]
      if (!ids?.length) continue
      parts.push(ids.map(id => (id === NO_ZONE ? t('zones.without') : (c.zones.find(x => x.id === id)?.name ?? '?'))).join(', '))
    }
    return parts.join('; ')
  }

  private select(id: string) {
    if (this.selected === id) return
    this.selected = id
    this.render()
  }

  /** In-place editing of a cell: Enter or leaving it keeps the text, Escape drops it, Tab goes on to the next cell. */
  private editCell(td: HTMLElement) {
    const target = td.dataset.field ? td : td.querySelector<HTMLElement>('[data-field]')
    const field = (target?.dataset.field || '') as Field
    const tr = td.closest<HTMLElement>('tr[data-id]')
    if (!field || !tr || this.ro) return
    const id = tr.dataset.id!
    const row = this.d.store.workbookRow(id)
    if (!row) return
    this.selected = id
    // the description may have several lines: Enter keeps it, Shift+Enter or Alt+Enter starts a new line
    const multi = field === 'description'
    const input: HTMLInputElement | HTMLTextAreaElement = multi
      ? h('textarea', { class: 'cell-edit', rows: String(Math.max(1, (row.description.match(/\n/g)?.length ?? 0) + 1)), maxlength: String(MAX_DESCRIPTION), spellcheck: true })
      : h('input', { type: 'text', class: 'cell-edit', value: row[field] ?? '', maxlength: '500', autocomplete: 'off' })
    if (multi) {
      input.value = row.description
      const fit = () => {
        input.style.height = 'auto'
        input.style.height = `${input.scrollHeight + 2}px`
      }
      input.addEventListener('input', fit)
      queueMicrotask(fit)
    }
    let done = false
    const finish = (keep: boolean, next?: 1 | -1) => {
      if (done) return
      done = true
      this.editing = false
      if (next) {
        const i = CELL_FIELDS.indexOf(field) + next
        if (i >= 0 && i < CELL_FIELDS.length) this.pendingEdit = { id, field: CELL_FIELDS[i] }
      }
      if (keep && input.value !== (row[field] ?? '')) this.commit(id, field, input.value)
      else this.render()
    }
    ;(input as HTMLElement).addEventListener('keydown', e => {
      e.stopPropagation()
      if (e.key === 'Enter' && multi && (e.shiftKey || e.altKey)) {
        // Shift+Enter makes a new line by itself; Alt+Enter as in a spreadsheet
        if (e.altKey) {
          e.preventDefault()
          input.setRangeText('\n', input.selectionStart ?? input.value.length, input.selectionEnd ?? input.value.length, 'end')
          input.dispatchEvent(new Event('input'))
        }
      } else if (e.key === 'Enter') {
        e.preventDefault()
        finish(true)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        finish(false)
      } else if (e.key === 'Tab') {
        e.preventDefault()
        finish(true, e.shiftKey ? -1 : 1)
      }
    })
    input.addEventListener('blur', () => finish(true))
    this.editing = true
    target!.replaceChildren(input)
    input.focus()
    // several lines: the caret at the end, so typing adds to the text; one line: all of it selected
    if (multi && input.value.includes('\n')) input.setSelectionRange(input.value.length, input.value.length)
    else input.select()
  }

  private commit(id: string, field: Field, value: string) {
    this.run(() => {
      const v = value.trim()
      if (field === 'description') this.d.store.updateWorkbookRow(id, { description: v })
      else this.d.store.updateWorkbookRow(id, { [field]: v || null })
    })
    this.render()
  }

  private onKey(e: KeyboardEvent) {
    const target = e.target as HTMLElement
    if (target.closest('input, textarea, select')) return
    const rows = [...this.el.querySelectorAll<HTMLElement>('tbody tr[data-id]')]
    const i = rows.findIndex(r => r.dataset.id === this.selected)
    const go = (k: number) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, k))]
      if (!r) return
      this.select(r.dataset.id!)
      this.el.querySelector<HTMLElement>(`tr[data-id="${CSS.escape(r.dataset.id!)}"]`)?.focus()
    }
    let handled = true
    if (e.key === 'ArrowDown') go(i + 1)
    else if (e.key === 'ArrowUp') go(i - 1)
    else if ((e.key === 'F2' || e.key === 'Enter') && this.selected) {
      const td = this.el.querySelector<HTMLElement>(`tr[data-id="${CSS.escape(this.selected)}"] [data-field="description"]`)
      if (td) this.editCell(td)
    } else if (e.key === 'Delete' && this.selected && !this.ro) void this.remove()
    else if (e.key === 'Insert' && !this.ro) this.add({ after: this.selected })
    else handled = false
    if (handled) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  // ---------------------------------------------------------------- editor of the selected row
  private editor(): HTMLElement {
    const row = this.selected ? this.d.store.workbookRow(this.selected) : undefined
    if (!row) return h('div', { class: 'wb-edit empty' }, h('p', { class: 'muted small' }, t('wb.edit.none')))
    const r = this.d.calc().rows().get(row.id) ?? { heading: false }
    const text = (field: Field, label: string, opts: { ph?: string; tip?: string; wide?: boolean; multi?: boolean } = {}) => {
      const attrs = {
        placeholder: opts.ph ?? '',
        disabled: this.ro,
        autocomplete: 'off',
        spellcheck: field === 'description' || field === 'note',
        dataset: { focusKey: `row-${field}` },
        onchange: (e: Event) => this.commit(row.id, field, (e.target as HTMLInputElement | HTMLTextAreaElement).value)
      }
      // a description of several lines (Enter starts a new line; the change is kept when the field is left)
      const input = opts.multi
        ? h('textarea', { ...attrs, rows: String(Math.min(8, Math.max(3, (row[field] ?? '').split('\n').length))), maxlength: String(MAX_DESCRIPTION) })
        : h('input', { ...attrs, type: 'text', value: row[field] ?? '', maxlength: '500' })
      if (opts.multi) input.value = row[field] ?? ''
      return h('label', { class: 'field' + (opts.wide ? ' wide' : ''), dataset: opts.tip ? { tip: opts.tip } : {} }, label, input)
    }
    const result = (label: string, v: number | undefined, err: RowResult['qtyError'], digits: number, unit = '') =>
      h('div', { class: 'wb-res' + (err ? ' err' : '') }, h('span', { class: 'muted' }, label), err ? formulaErrorText(err.error, err.detail) : v === undefined ? '—' : `${fmt(v, digits)}${unit ? ` ${unit}` : ''}`)
    const parts: (Node | null)[] = [
      h('div', { class: 'wb-edit-head' }, h('b', null, row.code ? `${row.code} ` : '', firstLine(row.description) || t('wb.noDescription'))),
      h('div', { class: 'grid2' }, text('code', t('wb.col.code')), text('unit', t('wb.col.unit'), { ph: r.heading ? '' : (r.unit ?? '') })),
      text('description', t('wb.col.description'), { wide: true, multi: true })
    ]
    if (r.heading) {
      parts.push(h('p', { class: 'muted small' }, t('wb.heading.hint')), result(t('wb.col.amount'), r.amount, undefined, 2, this.p.currency ?? ''))
    } else {
      const m = r.measured
      parts.push(
        text('qty', t('wb.qtyFormula'), { ph: (row.groupIds?.length ? t('wb.qty.ph.groups') : t('wb.qty.ph.none')), tip: t('wb.qty.tip'), wide: true }),
        h('p', { class: 'muted small' }, t('wb.qty.names', { names: CONTEXT_NAMES.join(', ') })),
        text('rate', t('wb.col.rate'), { ph: '0', tip: t('wb.rate.tip'), wide: true }),
        text('note', t('wb.note'), { wide: true }),
        h(
          'div',
          { class: 'wb-results' },
          m ? h('div', { class: 'wb-res' }, h('span', { class: 'muted' }, t('wb.measured')), t('wb.measuredValue', { n: m.n, qty: fmt(m.qty, 3) })) : null,
          result(t('wb.col.qty'), r.qty, r.qtyError, 3, r.unit),
          result(t('wb.col.rate'), r.rate, r.rateError, 2),
          result(t('wb.col.amount'), r.amount, undefined, 2, this.p.currency ?? ''),
          r.mixedUnits ? h('p', { class: 'warn small' }, icon('warning', 'ico xs'), t('wb.mixedUnits')) : null
        ),
        this.groupPicker(row),
        this.zonePicker(row)
      )
    }
    return h('div', { class: 'wb-edit' }, ...parts)
  }

  private groupPicker(row: WorkbookRow): HTMLElement {
    const linked = new Set(row.groupIds ?? [])
    const calc = this.d.calc()
    const q = this.groupFilter.trim().toLowerCase()
    const set = (id: string, on: boolean) => {
      const next = (this.p.groups.map(g => g.id)).filter(g => (g === id ? on : linked.has(g)))
      this.run(() => this.d.store.updateWorkbookRow(row.id, { groupIds: next.length ? next : null }))
    }
    const items = this.p.groups
      .map(g => ({ g, path: folderPathText(this.p.groupFolders, g.parentId) }))
      .filter(({ g, path }) => linked.has(g.id) || !q || groupName(g).toLowerCase().includes(q) || path.toLowerCase().includes(q))
      .sort((a, b) => Number(linked.has(b.g.id)) - Number(linked.has(a.g.id)))
      .slice(0, 300)
      .map(({ g, path }) => {
        let qty = ''
        try {
          qty = `${fmt(calc.groupQty(g, row.zones ?? {}), 3)} ${groupUnit(g)}`
        } catch {
          qty = t('wb.error')
        }
        return h(
          'label',
          { class: 'wb-group' + (linked.has(g.id) ? ' on' : '') },
          h('input', { type: 'checkbox', checked: linked.has(g.id), disabled: this.ro, onchange: (e: Event) => set(g.id, (e.target as HTMLInputElement).checked) }),
          h('span', { class: 'gdot', style: { background: g.color } }),
          h('span', { class: 'name' }, groupName(g), path ? h('span', { class: 'muted' }, ` · ${path}`) : null, g.formula ? h('span', { class: 'fx', dataset: { tip: `ƒ ${g.formula.expr}` } }, ' ƒ') : null),
          h('span', { class: 'qty' }, qty),
          h('button', { type: 'button', class: 'iconbtn xs', 'aria-label': t('wb.showGroup'), dataset: { tip: t('wb.showGroup') }, onclick: (e: MouseEvent) => {
            e.preventDefault()
            this.d.showGroup(g.id)
          } }, icon('zoomSelection', 'ico xs'))
        )
      })
    return h(
      'div',
      { class: 'wb-sect' },
      h('h4', null, t('wb.groups'), h('span', { class: 'muted small' }, ` ${linked.size}`)),
      h('input', {
        type: 'search',
        class: 'wb-search',
        placeholder: t('wb.groups.search'),
        value: this.groupFilter,
        dataset: { focusKey: 'group-search' },
        oninput: (e: Event) => {
          this.groupFilter = (e.target as HTMLInputElement).value
          this.render()
        }
      }),
      items.length ? h('div', { class: 'wb-groups' }, ...items) : h('p', { class: 'muted small' }, this.p.groups.length ? t('wb.groups.none') : t('wb.groups.empty'))
    )
  }

  private zonePicker(row: WorkbookRow): HTMLElement | null {
    if (!this.p.zoneCategories.length) return null
    const filter = row.zones ?? {}
    const toggle = (cat: string, id: string) => {
      const next: Record<string, string[]> = { ...filter }
      const cur = new Set(next[cat] ?? [])
      if (cur.has(id)) cur.delete(id)
      else cur.add(id)
      if (cur.size) next[cat] = [...cur]
      else delete next[cat]
      this.run(() => this.d.store.updateWorkbookRow(row.id, { zones: Object.keys(next).length ? next : null }))
    }
    return h(
      'div',
      { class: 'wb-sect' },
      h('h4', null, t('wb.zones')),
      h('p', { class: 'muted small' }, t('wb.zones.hint')),
      ...this.p.zoneCategories.map(c =>
        h(
          'div',
          { class: 'wb-zones' },
          h('span', { class: 'muted small' }, zoneCategoryName(c)),
          ...[...c.zones.map(z => ({ id: z.id, name: z.name })), { id: NO_ZONE, name: t('zones.without') }].map(z =>
            h('button', { type: 'button', class: 'chip' + ((filter[c.id] ?? []).includes(z.id) ? ' on' : ''), disabled: this.ro, 'aria-pressed': String((filter[c.id] ?? []).includes(z.id)), onclick: () => toggle(c.id, z.id) }, z.name)
          )
        )
      )
    )
  }
}
