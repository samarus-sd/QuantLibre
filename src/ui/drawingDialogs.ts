// Dialogs for adding drawings: short names, duplicates, files found again in a folder.
// Picking a folder uses <input webkitdirectory> — the same in every current browser.
import type { DrawingRef } from '../core/model'
import { drawingTitle } from '../core/names'
import { fmt } from '../core/units'
import { t } from '../i18n'
import { fieldRow, footerNote, infoRow, modal, selectAllBox, valueDialog } from './dialogs'
import { h } from './dom'
import { icon } from './icons'

/** A file offered for adding, after its content hash was computed. */
export interface AddCandidate {
  file: File
  data: ArrayBuffer
  sha: string
  /** `new` — add; `duplicate` — the same file is already in the project; `restore` — the file of a project drawing missing in this browser. */
  status: 'new' | 'duplicate' | 'restore'
  existing?: DrawingRef
  /** Project drawings with the same file name but other content. */
  sameName: DrawingRef[]
}

export interface AddChoice {
  /** Candidates to add with their short names (`restore` ones are always attached); `revisionOf` — a new revision of that drawing. */
  items: { cand: AddCandidate; title: string; revisionOf?: string }[]
  folderId: string | undefined
}

/**
 * "Add drawings": the target folder, one row per file with a short name (default — the file name),
 * duplicates shown but not added. Resolves null when cancelled.
 */
export function addDrawingsDialog(cands: AddCandidate[], folders: { id: string; text: string }[], folderId: string | undefined): Promise<AddChoice | null> {
  return new Promise(resolve => {
    const rows = cands.map(c => {
      const include = h('input', { type: 'checkbox', checked: c.status !== 'duplicate', disabled: c.status !== 'new', 'aria-label': t('dlg.addDrawings.include') }) as HTMLInputElement
      const title = h('input', { type: 'text', value: c.status === 'new' ? c.file.name : c.existing ? drawingTitle(c.existing) : c.file.name, maxlength: '200', disabled: c.status !== 'new', 'aria-label': t('dlg.addDrawings.title') }) as HTMLInputElement
      const note =
        c.status === 'duplicate'
          ? h('div', { class: 'adnote muted' }, t('dlg.addDrawings.dup', { name: drawingTitle(c.existing!) }))
          : c.status === 'restore'
            ? h('div', { class: 'adnote ok' }, icon('check', 'ico xs'), t('dlg.addDrawings.restored', { name: drawingTitle(c.existing!) }))
            : null
      // a file with the name of a project drawing: most often its new issue
      const asRev =
        c.status === 'new' && c.sameName.length
          ? (h(
              'select',
              { class: 'adrev', 'aria-label': t('dlg.addDrawings.asWhat') },
              ...c.sameName.map(d => h('option', { value: d.id }, t('dlg.addDrawings.asRevision', { name: drawingTitle(d) }))),
              h('option', { value: '' }, t('dlg.addDrawings.asSeparate'))
            ) as HTMLSelectElement)
          : null
      const sync = () => {
        title.disabled = c.status !== 'new' || !include.checked || !!asRev?.value
        if (asRev) asRev.disabled = !include.checked
      }
      include.addEventListener('change', sync)
      asRev?.addEventListener('change', sync)
      sync()
      const tr = h(
        'tr',
        { class: c.status === 'new' ? '' : 'off' },
        h('td', null, include),
        h('td', { class: 'adfile', title: c.file.name }, h('div', null, h('span', { class: 'fname' }, c.file.name), h('span', { class: 'muted' }, ` · ${fmt(c.file.size / 1048576, 1)} ${t('unit.mb')}`)), note, asRev),
        h('td', null, title)
      )
      return { c, include, title, tr, asRev }
    })
    const fresh = rows.filter(r => r.c.status === 'new')
    const restored = rows.filter(r => r.c.status === 'restore').length
    const summary = h('span')
    const showSummary = () => {
      const n = fresh.filter(r => r.include.checked).length
      summary.textContent = [fresh.length ? t('dlg.addDrawings.summary', { n, total: fresh.length }) : '', restored ? t('dlg.addDrawings.attach', { n: restored }) : ''].filter(Boolean).join(' · ')
    }
    const all = selectAllBox(
      fresh.map(r => r.include),
      showSummary
    )
    const sel = h('select', null, h('option', { value: '' }, t('folder.rootItem')), ...folders.map(f => h('option', { value: f.id, selected: f.id === folderId }, f.text))) as HTMLSelectElement
    if (!folderId) sel.value = ''
    const body = [
      fresh.length ? fieldRow(t('dlg.addDrawings.folder'), sel) : null,
      h('div', { class: 'adwrap' }, h('table', { class: 'adtable' }, h('thead', null, h('tr', null, h('th', null, all), h('th', null, t('dlg.addDrawings.file')), h('th', null, t('dlg.addDrawings.title')))), h('tbody', null, ...rows.map(r => r.tr)))),
      fresh.length ? h('p', { class: 'pd-note' }, t('dlg.addDrawings.intro')) : null
    ].filter(Boolean) as Node[]
    const dlg = modal(
      t('dlg.addDrawings'),
      body,
      ok => {
        if (!ok) return resolve(null)
        resolve({
          items: rows
            .filter(r => r.c.status === 'restore' || (r.c.status === 'new' && r.include.checked))
            .map(r => ({ cand: r.c, title: r.title.value.trim(), revisionOf: r.asRev?.value || undefined })),
          folderId: sel.value || undefined
        })
      },
      fresh.length ? t('dlg.addDrawings.ok') : t('cmd.ok')
    )
    valueDialog(dlg, 'ad-dialog')
    footerNote(dlg, summary)
    showSummary()
    dlg.showModal()
    fresh.find(r => !r.title.disabled)?.title.select()
  })
}

/** Files with the name of a project drawing but other content: which ones to use as its new version. */
export function otherVersionDialog(list: { drawing: DrawingRef; file: File }[], notFound: string[]): Promise<number[] | null> {
  return new Promise(resolve => {
    const boxes = list.map(x => h('input', { type: 'checkbox', 'aria-label': drawingTitle(x.drawing) }) as HTMLInputElement)
    const body: Node[] = []
    if (list.length)
      body.push(
        h('p', { class: 'pd-note value-lead' }, t('missing.differs')),
        h(
          'div',
          { class: 'adwrap' },
          h(
            'table',
            { class: 'adtable' },
            h('thead', null, h('tr', null, h('th', null, selectAllBox(boxes)), h('th', null, t('missing.col.drawing')), h('th', null, t('missing.col.file')), h('th', { class: 'num' }, t('missing.col.size')))),
            h(
              'tbody',
              null,
              ...list.map((x, i) =>
                h('tr', null, h('td', null, boxes[i]), h('td', null, drawingTitle(x.drawing)), h('td', { class: 'adfile' }, x.file.name), h('td', { class: 'num muted' }, `${fmt(x.file.size / 1048576, 1)} ${t('unit.mb')}`))
              )
            )
          )
        )
      )
    if (notFound.length) body.push(infoRow(t('missing.notFoundLabel'), notFound.join(', ')))
    const dlg = modal(list.length ? t('missing.otherTitle') : t('missing.result'), body, ok => resolve(ok ? boxes.flatMap((b, i) => (b.checked ? [i] : [])) : null), list.length ? t('missing.attach') : t('cmd.ok'), list.length > 0)
    valueDialog(dlg, 'ad-dialog')
    dlg.showModal()
  })
}

/** Let the user pick a folder; all its files (with sub-folders). Null — cancelled. Works in all current browsers. */
export function pickFolderFiles(): Promise<File[] | null> {
  return new Promise(resolve => {
    const input = h('input', { type: 'file', class: 'offscreen' }) as HTMLInputElement
    input.webkitdirectory = true
    input.multiple = true
    document.body.append(input)
    let done = false
    const finish = (v: File[] | null) => {
      if (done) return
      done = true
      input.remove()
      resolve(v)
    }
    input.addEventListener('change', () => finish(input.files ? [...input.files] : null))
    input.addEventListener('cancel', () => finish(null))
    input.click()
  })
}
