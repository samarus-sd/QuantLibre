// "Templates" window: standard groups and zone lists kept in this browser for all its projects — apply one
// to the project, make one of the project, mark ones for new projects, move them as files.
import type { Project } from '../core/model'
import { type Template, templateFromProject, TemplateError, templatesFromJson, templatesToJson } from '../core/templates'
import { type MessageKey, t } from '../i18n'
import { confirmDlg, modal } from './dialogs'
import { download, h, replace, safeFileName } from './dom'
import { icon } from './icons'
import { closeMenu, openMenu } from './menu'

export interface TemplateDeps {
  load(): Promise<Template[]>
  save(list: Template[]): Promise<void>
  project(): Project
  readOnly(): boolean
  /** Apply a template to the project (the app reports what was added). */
  apply(tpl: Template): void
  /** Groups from a CSV file (the app's own command). */
  importCsv(): void
  status(msg: string, kind?: 'info' | 'warn' | 'error'): void
}

export async function templatesDialog(deps: TemplateDeps): Promise<void> {
  let list = await deps.load()
  const box = h('div', { class: 'tpl' })
  const save = async (next: Template[]) => {
    list = next
    await deps.save(list)
    render()
  }
  const name = h('input', { type: 'text', maxlength: '200', placeholder: t('tpl.namePh'), autocomplete: 'off' })
  const withGroups = h('input', { type: 'checkbox', checked: true })
  const withZones = h('input', { type: 'checkbox', checked: true })
  const fileInput = h('input', { type: 'file', accept: '.json', class: 'offscreen' })
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0]
    fileInput.value = ''
    if (!f) return
    try {
      if (f.size > 20 * 1048576) throw new TemplateError('tpl.err.notTemplates')
      const got = templatesFromJson(await f.text())
      // the same id again replaces the template; a new one is added
      const ids = new Set(got.map(x => x.id))
      await save([...list.filter(x => !ids.has(x.id)), ...got])
      deps.status(t('tpl.imported', { n: got.length }))
    } catch (e) {
      deps.status(e instanceof TemplateError ? t(e.message as MessageKey) : (e as Error).message, 'warn')
    }
  })

  const section = (title: string, ...children: (Node | null)[]) => h('section', { class: 'pd-sec' }, h('h4', null, title), ...children)
  const field = (label: string, control: Node) => h('div', { class: 'pd-field' }, h('span', { class: 'pd-label' }, label), control)
  const setForNew = (tp: Template, on: boolean) => void save(list.map(x => (x.id === tp.id ? { ...x, forNewProjects: on || undefined } : x)))
  const remove = async (tp: Template) => {
    if (!(await confirmDlg(t('tpl.delete'), t('tpl.delete.text', { name: tp.name }), t('cmd.delete'), { danger: true, note: t('tpl.delete.note') }))) return
    void save(list.filter(x => x.id !== tp.id))
  }
  const exportAll = h('button', { type: 'button', class: 'btn', onclick: () => download('quantlibre.templates.json', templatesToJson(list), 'application/json') }, icon('export', 'ico xs'), t('tpl.exportAll'))

  const render = () => {
    exportAll.hidden = !list.length
    const row = (tp: Template) => {
      const more = h('button', { type: 'button', class: 'btn pd-icon-btn', 'aria-label': t('tpl.more'), dataset: { tip: t('tpl.more') } }, icon('more', 'ico sm'))
      more.addEventListener('click', () =>
        openMenu(
          more,
          [
            { label: t('tpl.forNew'), checked: !!tp.forNewProjects, run: () => setForNew(tp, !tp.forNewProjects) },
            'sep',
            { label: t('tpl.export'), icon: 'export', run: () => download(`${safeFileName(tp.name)}.templates.json`, templatesToJson([tp]), 'application/json') },
            { label: t('tpl.delete'), icon: 'trash', danger: true, run: () => void remove(tp) }
          ],
          { parent: dlg }
        )
      )
      return h(
        'div',
        { class: 'projrow' },
        h(
          'div',
          { class: 'proj-info' },
          h('div', { class: 'proj-name' }, h('b', null, tp.name)),
          h('div', { class: 'muted' }, t('tpl.contents', { g: tp.groups.length, z: tp.zoneCategories.length }), tp.forNewProjects ? ` · ${t('tpl.forNew.mark')}` : '')
        ),
        h('div', { class: 'proj-actions' }, h('button', { type: 'button', class: 'btn', disabled: deps.readOnly(), onclick: () => deps.apply(tp) }, t('tpl.apply')), more)
      )
    }
    const create = h(
      'button',
      {
        type: 'button',
        class: 'btn',
        onclick: () => {
          if (!withGroups.checked && !withZones.checked) return deps.status(t('tpl.nothingChosen'), 'warn')
          const tp = templateFromProject(deps.project(), name.value || t('tpl.defaultName'), { groups: withGroups.checked, zones: withZones.checked })
          if (!tp.groups.length && !tp.zoneCategories.length) return deps.status(t('tpl.nothing'), 'warn')
          name.value = ''
          void save([...list, tp]).then(() => deps.status(t('tpl.saved', { name: tp.name })))
        }
      },
      icon('save', 'ico xs'),
      t('tpl.save')
    )
    replace(
      box,
      h(
        'div',
        { class: 'pd-wide' },
        h('p', { class: 'pd-note rel-intro' }, t('tpl.intro')),
        section(t('tpl.list'), list.length ? h('div', { class: 'projlist' }, ...list.map(row)) : h('p', { class: 'pd-note' }, t('tpl.empty'))),
        section(
          t('tpl.saveTitle'),
          field(t('tpl.name'), name),
          field(t('tpl.include'), h('div', { class: 'pd-inline tpl-include' }, h('label', { class: 'pd-check' }, withGroups, h('span', null, t('tpl.groups'))), h('label', { class: 'pd-check' }, withZones, h('span', null, t('tpl.zones'))))),
          h('div', { class: 'pd-field' }, h('span'), h('div', null, create))
        )
      ),
      fileInput
    )
  }
  render()
  const dlg = modal(t('tpl.title'), [box], () => closeMenu(), t('cmd.close'), false)
  dlg.classList.add('print-dialog', 'report-dialog')
  dlg.querySelector('.dlg-buttons')?.prepend(
    h(
      'span',
      { class: 'tpl-foot' },
      h('button', { type: 'button', class: 'btn', onclick: () => fileInput.click() }, icon('import', 'ico xs'), t('tpl.importFile')),
      h('button', { type: 'button', class: 'btn', disabled: deps.readOnly(), onclick: () => deps.importCsv() }, icon('report', 'ico xs'), t('cmd.importGroupsCsv')),
      exportAll
    )
  )
  dlg.showModal()
}
