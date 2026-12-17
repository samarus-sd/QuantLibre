// "Fonts" dialog: which fonts the drawing uses, where each comes from, which are missing and what
// they are drawn with; adding font files kept in this browser; the replacement table (import, export);
// the font source. Text via i18n.
import type { CadEngine, CadFont, CadFontChoice } from '../cad/engine'
import { FONT_FILE_RE, FONT_TABLE_MAX_BYTES, FONT_TABLE_MAX_LINES, type FontSettings, fontNameOfFile, parseFontTable, writeFontTable } from '../app/fonts'
import { t } from '../i18n'
import { fieldRow, modal, valueDialog } from './dialogs'
import { pickFolderFiles } from './drawingDialogs'
import { download, h, replace } from './dom'
import { icon } from './icons'

export interface FontsDialogHost {
  engine: CadEngine
  settings(): FontSettings
  /** Save and apply new settings. */
  update(s: FontSettings): void
  status(msg: string, kind?: 'info' | 'warn' | 'error'): void
  /** Subscribe to font changes while the dialog is open; returns unsubscribe. */
  onFontsChanged(fn: () => void): () => void
  /** Source the page was started with (a change applies after reload). */
  startedSource: FontSettings['source']
}

export function fontsDialog(host: FontsDialogHost, drawingTitle: string | undefined): void {
  const table = h('div', { class: 'fonts-wrap' })
  const mapBox = h('div', { class: 'fonts-mapbox' })
  const defaults = h('div', { class: 'fonts-defaults' })
  const sourceBox = h('div', { class: 'fonts-source' })
  let catalog: CadFontChoice[] = []

  const choiceSelect = (value: string, auto: string | undefined, onChange: (v: string) => void, kind?: 'shx' | 'ttf') => {
    const sel = h(
      'select',
      { class: 'fonts-select' },
      auto !== undefined ? h('option', { value: '' }, t('fonts.auto', { name: auto || t('fonts.engineFallback') })) : null,
      ...catalog
        .filter(c => !kind || !c.kind || c.kind === kind)
        .map(c => h('option', { value: c.name, selected: c.name === value }, c.source === 'browser' ? t('fonts.choiceBrowser', { name: c.name }) : c.name))
    )
    if (!value) sel.value = ''
    sel.addEventListener('change', () => onChange(sel.value))
    return sel
  }

  const addFiles = async (files: File[], alias?: string) => {
    const fonts = files.filter(f => FONT_FILE_RE.test(f.name))
    if (!fonts.length) return host.status(t('fonts.noFontFiles'), 'warn')
    const res = await host.engine.addFonts!(fonts, alias ? [alias] : undefined)
    const ok = res.filter(r => r.ok).length
    host.status(ok === res.length ? t('fonts.added', { n: ok }) : t('fonts.addedSome', { n: ok, failed: res.filter(r => !r.ok).map(r => r.file).join(', ') }), ok === res.length ? 'info' : 'warn')
    catalog = (await host.engine.fontCatalog?.()) ?? catalog
    render()
  }
  const pickFiles = (multiple: boolean, alias?: string) => {
    const inp = h('input', { type: 'file', accept: '.shx,.ttf,.otf,.woff', multiple, class: 'offscreen' })
    document.body.append(inp)
    inp.addEventListener('change', () => {
      const files = [...(inp.files ?? [])]
      inp.remove()
      if (files.length) void addFiles(files, alias)
    })
    inp.click()
  }
  /** A folder with font files (e.g. the Fonts folder of a CAD system): only the fonts the drawing misses are taken. */
  const fromFolder = async () => {
    const all = await pickFolderFiles()
    if (!all) return
    const missing = new Set((host.engine.fonts?.() ?? []).filter(f => f.status === 'missing').map(f => f.name))
    const take = all.filter(f => FONT_FILE_RE.test(f.name) && missing.has(fontNameOfFile(f.name)))
    if (!take.length) return host.status(t('fonts.folderNone'), 'warn')
    await addFiles(take)
  }

  /** Replacements from a file (a colleague's table, a CAD system's acad.fmp): added to the table, a file entry wins. */
  const importTable = () => {
    const inp = h('input', { type: 'file', accept: '.fmp,.txt', class: 'offscreen' })
    document.body.append(inp)
    inp.addEventListener('change', async () => {
      const file = inp.files?.[0]
      inp.remove()
      if (!file) return
      if (file.size > FONT_TABLE_MAX_BYTES) return host.status(t('fonts.tableTooBig', { name: file.name }), 'warn')
      let text: string
      try {
        text = await file.text()
      } catch {
        return host.status(t('fonts.tableUnreadable', { name: file.name }), 'warn')
      }
      const { map, skipped, overflow } = parseFontTable(text)
      const n = Object.keys(map).length
      const notes = [
        skipped ? t('fonts.tableSkipped', { n: skipped }) : '',
        overflow ? t('fonts.tableOverflow', { n: overflow, max: FONT_TABLE_MAX_LINES }) : ''
      ].filter(Boolean)
      if (!n) return host.status([t('fonts.tableImportNone', { name: file.name }), ...notes].join('; '), 'warn')
      const s = host.settings()
      host.update({ ...s, map: { ...s.map, ...map } })
      host.status([t('fonts.tableImported', { n }), ...notes].join('; '), notes.length ? 'warn' : 'info')
      render()
    })
    inp.click()
  }
  const exportTable = () => download('quantlibre-fonts.fmp', writeFontTable(host.settings().map), 'text/plain;charset=utf-8')
  const removeEntry = (name: string) => {
    const s = host.settings()
    const map = { ...s.map }
    delete map[name]
    host.update({ ...s, map })
    render()
  }

  const statusText = (f: CadFont) =>
    f.status === 'missing'
      ? t('fonts.missing', { name: f.replacement ?? t('fonts.engineFallback') })
      : f.status === 'waiting'
        ? t('fonts.waiting')
        : f.source === 'browser'
          ? t('fonts.loadedBrowser')
          : t('fonts.loadedRepo')

  function render(): void {
    const s = host.settings()
    const fonts = host.engine.fonts?.() ?? []
    const missing = fonts.filter(f => f.status === 'missing')
    replace(
      table,
      fonts.length
        ? h(
            'table',
            { class: 'fonts-table' },
            h('thead', null, h('tr', null, h('th', null, t('fonts.col.font')), h('th', null, t('fonts.col.kind')), h('th', { class: 'num' }, t('fonts.col.uses')), h('th', null, t('fonts.col.status')), h('th', null, t('fonts.col.drawnWith')), h('th'))),
            h(
              'tbody',
              null,
              ...fonts.map(f =>
                h(
                  'tr',
                  { class: f.status },
                  h('td', { class: 'fname' }, f.name),
                  h('td', { class: 'muted' }, f.kind === 'shx' ? 'SHX' : f.kind === 'ttf' ? 'TrueType' : '—'),
                  h('td', { class: 'num muted' }, f.uses ?? ''),
                  h('td', null, f.status === 'missing' ? icon('info', 'ico xs warn-ico') : f.status === 'loaded' ? icon('check', 'ico xs ok-ico') : null, statusText(f)),
                  h(
                    'td',
                    null,
                    f.status === 'missing'
                      ? choiceSelect(s.map[f.name] ?? '', f.replacement ?? '', v => {
                          const map = { ...s.map }
                          if (v) map[f.name] = v
                          else delete map[f.name]
                          host.update({ ...s, map })
                          render()
                        }, f.kind)
                      : h('span', { class: 'muted' }, f.name)
                  ),
                  h('td', null, f.status === 'missing' ? h('button', { type: 'button', class: 'btn small', onclick: () => pickFiles(false, f.name) }, t('fonts.loadFile')) : null)
                )
              )
            )
          )
        : h('p', { class: 'muted' }, t('fonts.none')),
      missing.length ? h('p', { class: 'fonts-note warn' }, t('fonts.missingNote', { n: missing.length })) : null
    )
    const entries = Object.entries(s.map).sort(([a], [b]) => a.localeCompare(b))
    const available = new Set(catalog.map(c => c.name))
    replace(
      mapBox,
      h('p', { class: 'pd-note fonts-lead' }, t('fonts.tableNote')),
      entries.length
        ? h(
            'div',
            { class: 'fonts-wrap fonts-mapwrap' },
            h(
              'table',
              { class: 'fonts-table' },
              h('thead', null, h('tr', null, h('th', null, t('fonts.col.font')), h('th', null, t('fonts.col.replacement')), h('th'))),
              h(
                'tbody',
                null,
                ...entries.map(([from, to]) =>
                  h(
                    'tr',
                    null,
                    h('td', { class: 'fname' }, from),
                    h('td', null, to, catalog.length && !available.has(to) ? h('span', { class: 'warn' }, ` — ${t('fonts.tableUnavailable')}`) : null),
                    h(
                      'td',
                      { class: 'num' },
                      h('button', { type: 'button', class: 'iconbtn', 'aria-label': t('fonts.tableRemove', { name: from }), dataset: { tip: t('fonts.tableRemove', { name: from }) }, onclick: () => removeEntry(from) }, icon('close', 'ico xs'))
                    )
                  )
                )
              )
            )
          )
        : h('p', { class: 'pd-note' }, t('fonts.tableEmpty'))
    )
    replace(
      defaults,
      fieldRow(t('fonts.defaultTtf'), choiceSelect(s.defaultTtf, undefined, v => host.update({ ...s, defaultTtf: v }), 'ttf')),
      fieldRow(t('fonts.defaultShx'), choiceSelect(s.defaultShx, undefined, v => host.update({ ...s, defaultShx: v }), 'shx')),
      h(
        'div',
        { class: 'pd-field' },
        h('span', { class: 'pd-label' }, t('fonts.tableLabel')),
        h(
          'span',
          { class: 'row fonts-actions' },
          h('button', { type: 'button', class: 'btn small', onclick: importTable }, icon('import', 'ico xs'), t('fonts.tableImport')),
          h('button', { type: 'button', class: 'btn small', disabled: !entries.length, onclick: exportTable }, icon('export', 'ico xs'), t('fonts.tableExport')),
          h('span', { class: 'muted small' }, t('fonts.tableHint'))
        )
      )
    )
    const radio = (value: FontSettings['source'], label: string, note: string) => {
      const r = h('input', { type: 'radio', name: 'fontsource', value, checked: s.source === value })
      r.addEventListener('change', () => host.update({ ...s, source: value }))
      return h('label', { class: 'pd-check described' }, r, h('span', null, h('span', { class: 'pd-check-label' }, label), h('span', { class: 'pd-check-note' }, note)))
    }
    replace(
      sourceBox,
      radio('repository', t('fonts.source.repo'), t('fonts.source.repoNote')),
      radio('browser', t('fonts.source.browser'), t('fonts.source.browserNote')),
      s.source !== host.startedSource
        ? h('div', { class: 'row' }, h('span', { class: 'warn' }, t('fonts.reloadNeeded')), h('button', { type: 'button', class: 'btn small', onclick: () => location.reload() }, t('fonts.reload')))
        : null
    )
  }

  const section = (title: string, ...children: (Node | null)[]) => h('section', { class: 'pd-sec' }, h('h4', null, title), ...children)
  const body = [
    section(
      t('fonts.sec.drawing'),
      table,
      h(
        'div',
        { class: 'row fonts-actions' },
        h('button', { type: 'button', class: 'btn small', onclick: () => pickFiles(true) }, icon('plus', 'ico xs'), t('fonts.addFiles')),
        h('button', { type: 'button', class: 'btn small', onclick: () => void fromFolder() }, icon('folderOpen', 'ico xs'), t('fonts.fromFolder'))
      ),
      h('p', { class: 'pd-note' }, t('fonts.license'))
    ),
    section(t('fonts.table'), mapBox, defaults),
    section(t('fonts.source'), sourceBox)
  ]
  const off = host.onFontsChanged(() => render())
  const dlg = modal(drawingTitle ? t('fonts.titleOf', { name: drawingTitle }) : t('fonts.title'), body, () => off(), t('cmd.close'), false)
  valueDialog(dlg, 'fonts-dialog')
  void host.engine.fontCatalog?.().then(c => {
    catalog = c
    render()
  })
  render()
  dlg.showModal()
}
