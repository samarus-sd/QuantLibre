// Project variables (named values or formulas used in workbook rows and group formulas) and a group's own
// formula (its quantity worked out from what was measured: kg per metre × length, area × thickness).
import type { DimensionGroup, Project, Variable } from '../core/model'
import { Calc, groupUnit } from '../core/workbook'
import { checkSyntax, CONTEXT_NAMES } from '../core/formula'
import { formulaErrorText, type ProjectStore } from '../core/project'
import { groupName } from '../core/names'
import { fmt } from '../core/units'
import { t } from '../i18n'
import { modal } from './dialogs'
import { h, replace } from './dom'
import { icon } from './icons'

export interface FormulaDeps {
  store: ProjectStore
  calc(): Calc
  status(msg: string, kind?: 'info' | 'warn' | 'error'): void
}

/** The list of variables: add, change, remove; values are shown as computed now. */
export function variablesDialog(d: FormulaDeps): void {
  const box = h('div', { class: 'vars' })
  const err = h('p', { class: 'err small', hidden: true })
  const ro = d.store.readOnly
  const save = (v: { id?: string; name: string; expr: string; unit?: string }): boolean => {
    try {
      d.store.setVariable(v)
      err.hidden = true
      return true
    } catch (e) {
      err.textContent = (e as Error).message
      err.hidden = false
      return false
    }
  }
  const valueOf = (v: Variable) => {
    const r = d.calc().variableResult(v)
    return r.error ? h('span', { class: 'err' }, formulaErrorText(r.error.error, r.error.detail)) : fmt(r.value!, 6)
  }
  const nameIn = h('input', { type: 'text', maxlength: '40', placeholder: t('var.name.ph'), autocomplete: 'off', spellcheck: false, disabled: ro })
  const exprIn = h('input', { type: 'text', maxlength: '500', placeholder: t('var.expr.ph'), autocomplete: 'off', spellcheck: false, disabled: ro })
  const unitIn = h('input', { type: 'text', maxlength: '20', placeholder: t('wb.col.unit'), autocomplete: 'off', class: 'narrow', disabled: ro })
  const add = () => {
    if (!nameIn.value.trim()) return nameIn.focus()
    if (save({ name: nameIn.value, expr: exprIn.value, unit: unitIn.value })) {
      nameIn.value = exprIn.value = unitIn.value = ''
      render()
      nameIn.focus()
    }
  }
  for (const el of [nameIn, exprIn, unitIn])
    el.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault()
        add()
      }
    })
  const render = () => {
    const list = d.store.project.variables ?? []
    const rows = list.map(v => {
      const cell = (field: 'name' | 'expr' | 'unit', cls = '') =>
        h('td', { class: cls }, h('input', {
          type: 'text',
          value: v[field] ?? '',
          maxlength: field === 'expr' ? '500' : field === 'name' ? '40' : '20',
          autocomplete: 'off',
          spellcheck: false,
          disabled: ro,
          onchange: (e: Event) => {
            const value = (e.target as HTMLInputElement).value
            if (!save({ id: v.id, name: v.name, expr: v.expr, unit: v.unit, [field]: value })) (e.target as HTMLInputElement).value = v[field] ?? ''
            render()
          }
        }))
      return h(
        'tr',
        null,
        cell('name'),
        cell('expr', 'wide'),
        cell('unit', 'narrow'),
        h('td', { class: 'num' }, valueOf(v)),
        h('td', null, h('button', { type: 'button', class: 'iconbtn xs', disabled: ro, 'aria-label': t('cmd.delete'), dataset: { tip: t('cmd.delete') }, onclick: () => {
          d.store.removeVariable(v.id)
          render()
        } }, icon('trash', 'ico xs')))
      )
    })
    replace(
      box,
      h('p', { class: 'muted small' }, t('var.intro')),
      h(
        'table',
        { class: 'vars-table' },
        h('thead', null, h('tr', null, h('th', null, t('var.col.name')), h('th', null, t('var.col.expr')), h('th', null, t('wb.col.unit')), h('th', { class: 'num' }, t('var.col.value')), h('th'))),
        h('tbody', null, ...rows, h('tr', { class: 'add' }, h('td', null, nameIn), h('td', null, exprIn), h('td', null, unitIn), h('td'), h('td', null, h('button', { type: 'button', class: 'iconbtn xs', disabled: ro, 'aria-label': t('var.add'), dataset: { tip: t('var.add') }, onclick: add }, icon('plus', 'ico xs')))))
      ),
      err,
      h('p', { class: 'muted small' }, t('var.help'))
    )
  }
  render()
  const dlg = modal(t('var.title'), [box], () => undefined, t('cmd.close'), false)
  dlg.classList.add('wide')
  dlg.showModal()
  nameIn.focus()
}

/** A group's formula: empty — its quantity is what was measured. */
export function groupFormulaDialog(d: FormulaDeps, g: DimensionGroup): void {
  const expr = h('input', { type: 'text', maxlength: '500', value: g.formula?.expr ?? '', placeholder: t('gf.expr.ph'), autocomplete: 'off', spellcheck: false, disabled: d.store.readOnly })
  const unit = h('input', { type: 'text', maxlength: '20', value: g.formula?.unit ?? '', placeholder: t(`unit.${g.kind}`), autocomplete: 'off', disabled: d.store.readOnly })
  const preview = h('p', { class: 'small' })
  const measured = d.calc().measured([g.id])
  const show = () => {
    const src = expr.value.trim()
    if (!src) return replace(preview, h('span', { class: 'muted' }, t('gf.none', { qty: fmt(measured.qty, 3), unit: t(`unit.${g.kind}`) })))
    const syn = checkSyntax(src)
    if (!syn.ok) return replace(preview, h('span', { class: 'err' }, formulaErrorText(syn.error, syn.detail)))
    // the value with the formula as typed: worked out on a copy of the project
    const p = { ...d.store.project, groups: d.store.project.groups.map(x => (x.id === g.id ? { ...x, formula: { expr: src, ...(unit.value.trim() ? { unit: unit.value.trim() } : {}) } } : x)) }
    const ng = p.groups.find(x => x.id === g.id)!
    const calc = new Calc(p as Project)
    const r = calc.groupResult(ng)
    replace(preview, r.error ? h('span', { class: 'err' }, formulaErrorText(r.error.error, r.error.detail)) : h('b', null, `= ${fmt(r.value!, 3)} ${groupUnit(ng)}`))
  }
  expr.addEventListener('input', show)
  unit.addEventListener('input', show)
  show()
  const dlg = modal(
    t('gf.title', { name: groupName(g) }),
    [
      h('p', { class: 'muted small' }, t('gf.intro')),
      h('label', { class: 'field wide' }, t('gf.expr'), expr),
      h('label', { class: 'field' }, t('gf.unit'), unit),
      preview,
      h('p', { class: 'muted small' }, t('gf.names', { names: CONTEXT_NAMES.join(', ') }))
    ],
    ok => {
      if (!ok || d.store.readOnly) return
      try {
        const src = expr.value.trim()
        d.store.setGroupFormula(g.id, src ? { expr: src, ...(unit.value.trim() ? { unit: unit.value.trim() } : {}) } : undefined)
      } catch (e) {
        d.status((e as Error).message, 'warn')
      }
    }
  )
  dlg.showModal()
  expr.focus()
}
