// "Templates" window: standard groups and zone lists kept in this browser for all its projects — apply one
// to the project, make one of the project, mark ones for new projects, move them as files.
import type { Project } from '../core/model'
import { type Template, templateFromProject, TemplateError, templatesFromJson, templatesToJson } from '../core/templates'
import { type MessageKey, t } from '../i18n'
import { modal } from './dialogs'
import { download, h, replace, safeFileName } from './dom'
import { icon } from './icons'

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

  const render = () => {
    const rows = list.map(tp =>
      h(
        'tr',
        null,
        h('td', null, h('b', null, tp.name), h('div', { class: 'muted small' }, t('tpl.contents', { g: tp.groups.length, z: tp.zoneCategories.length }))),
        h(
          'td',
          null,
          h(
            'label',
            { class: 'row', dataset: { tip: t('tpl.forNew.tip') } },
            h('input', {
              type: 'checkbox',
              checked: !!tp.forNewProjects,
              onchange: (e: Event) => void save(list.map(x => (x.id === tp.id ? { ...x, forNewProjects: (e.target as HTMLInputElement).checked || undefined } : x)))
            }),
            t('tpl.forNew')
          )
        ),
        h(
          'td',
          { class: 'row' },
          h('button', { type: 'button', class: 'btn small primary', disabled: deps.readOnly(), onclick: () => deps.apply(tp) }, t('tpl.apply')),
          h('button', { type: 'button', class: 'btn small', dataset: { tip: t('tpl.export.tip') }, onclick: () => download(`${safeFileName(tp.name)}.templates.json`, templatesToJson([tp]), 'application/json') }, icon('export', 'ico xs')),
          h('button', { type: 'button', class: 'btn small', dataset: { tip: t('cmd.delete') }, onclick: () => void save(list.filter(x => x.id !== tp.id)) }, icon('trash', 'ico xs'))
        )
      )
    )
    replace(
      box,
      h('p', { class: 'muted small' }, t('tpl.intro')),
      list.length ? h('table', { class: 'tpl-list' }, ...rows) : h('p', { class: 'empty' }, t('tpl.empty')),
      h('h4', null, t('tpl.saveTitle')),
      h('div', { class: 'row wrap' }, name, h('label', { class: 'row' }, withGroups, t('tpl.groups')), h('label', { class: 'row' }, withZones, t('tpl.zones')),
        h('button', {
          type: 'button',
          class: 'btn small',
          onclick: () => {
            if (!withGroups.checked && !withZones.checked) return
            const tp = templateFromProject(deps.project(), name.value || t('tpl.defaultName'), { groups: withGroups.checked, zones: withZones.checked })
            if (!tp.groups.length && !tp.zoneCategories.length) return deps.status(t('tpl.nothing'), 'warn')
            name.value = ''
            void save([...list, tp]).then(() => deps.status(t('tpl.saved', { name: tp.name })))
          }
        }, icon('save', 'ico xs'), t('tpl.save'))),
      h(
        'div',
        { class: 'row' },
        h('button', { type: 'button', class: 'btn small', onclick: () => fileInput.click() }, icon('import', 'ico xs'), t('tpl.importFile')),
        list.length ? h('button', { type: 'button', class: 'btn small', onclick: () => download('quantlibre.templates.json', templatesToJson(list), 'application/json') }, icon('export', 'ico xs'), t('tpl.exportAll')) : null,
        h('button', { type: 'button', class: 'btn small', disabled: deps.readOnly(), onclick: () => deps.importCsv() }, icon('report', 'ico xs'), t('cmd.importGroupsCsv'))
      ),
      fileInput
    )
  }
  render()
  const dlg = modal(t('tpl.title'), [box], () => undefined, t('cmd.close'), false)
  dlg.classList.add('wide')
  dlg.showModal()
}
