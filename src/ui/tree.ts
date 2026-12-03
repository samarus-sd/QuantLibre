// Tree view for the drawings and the measurement groups: folders with expand / collapse,
// selection, drag & drop into folders, context menu and keyboard (arrows, Enter, F2, Delete).
import type { TreeNode } from '../core/tree'
import { h, replace } from './dom'
import { icon } from './icons'

export interface TreeRow {
  /** Unique key in the tree ("f:<id>" folder, "i:<id>" item, "s:<id>" sub-row). */
  key: string
  depth: number
  label: string
  icon: Node
  /** Right-aligned content: totals, sizes, badges, swatches. */
  extra?: (Node | null)[]
  expandable?: boolean
  expanded?: boolean
  selected?: boolean
  className?: string
  title?: string
  /** Can be dragged into a folder. */
  draggable?: boolean
  /** Accepts dropped rows (folders). */
  dropTarget?: boolean
  onClick?: (e: MouseEvent) => void
  onDblClick?: () => void
  onMenu?: (e: MouseEvent) => void
  onToggle?: () => void
  onRename?: () => void
  onDelete?: () => void
}

export interface TreeOptions {
  /** MIME-like type for drag & drop: rows move only within the same tree. */
  dragType: string
  /** Dropped rows (keys) onto a folder (key) or onto the empty area (undefined — the root). */
  onDrop: (keys: string[], target: string | undefined) => void
  /** Context menu on the empty area. */
  onBackgroundMenu?: (e: MouseEvent) => void
  /** Something else that can be dropped on rows (e.g. measurements onto a group). */
  extraDrop?: { type: string; accepts: (row: TreeRow) => boolean; onDrop: (data: string, row: TreeRow) => void }
  empty?: Node
}

/** Flatten tree nodes into rows; collapsed folders hide their children. */
export function flattenTree<T>(
  nodes: TreeNode<T>[],
  isCollapsed: (folderId: string) => boolean,
  row: (node: TreeNode<T>, depth: number) => TreeRow | TreeRow[] | null,
  depth = 0,
  out: TreeRow[] = []
): TreeRow[] {
  for (const n of nodes) {
    const r = row(n, depth)
    if (!r) continue
    const rows = Array.isArray(r) ? r : [r]
    out.push(...rows)
    if (n.folder && !isCollapsed(n.folder.id)) flattenTree(n.children, isCollapsed, row, depth + 1, out)
  }
  return out
}

export function renderTree(container: HTMLElement, rows: TreeRow[], opts: TreeOptions): void {
  container.setAttribute('role', 'tree')
  if (!container.dataset.treeWired) {
    container.dataset.treeWired = '1'
    wireContainer(container, opts)
  }
  // options change with every render (closures over the current state)
  ;(container as unknown as { __treeOpts: TreeOptions }).__treeOpts = opts
  if (!rows.length) {
    replace(container, opts.empty ?? null)
    return
  }
  replace(container, ...rows.map(r => rowEl(r, opts)))
  // reachable with Tab even when nothing is selected
  if (!container.querySelector('.trow[tabindex="0"]')) container.querySelector<HTMLElement>('.trow')?.setAttribute('tabindex', '0')
}

function rowEl(r: TreeRow, opts: TreeOptions): HTMLElement {
  const twisty = r.expandable
    ? h('span', { class: 'twisty', onclick: (e: MouseEvent) => { e.stopPropagation(); r.onToggle?.() } }, icon(r.expanded ? 'chevronDown' : 'chevronRight', 'ico xs'))
    : h('span', { class: 'twisty' })
  const el = h(
    'div',
    {
      class: 'trow' + (r.selected ? ' selected' : '') + (r.className ? ` ${r.className}` : ''),
      role: 'treeitem',
      tabindex: r.selected ? '0' : '-1',
      title: r.title ?? '',
      draggable: r.draggable ? 'true' : 'false',
      style: { paddingLeft: `${6 + r.depth * 16}px` },
      dataset: { key: r.key },
      onclick: (e: MouseEvent) => r.onClick?.(e),
      ondblclick: (e: MouseEvent) => {
        if ((e.target as Element).closest('.twisty')) return
        if (r.onDblClick) r.onDblClick()
        else r.onToggle?.()
      },
      oncontextmenu: (e: MouseEvent) => {
        if (!r.onMenu) return
        e.preventDefault()
        e.stopPropagation()
        r.onMenu(e)
      }
    },
    twisty,
    r.icon,
    h('span', { class: 'tname' }, r.label),
    ...(r.extra ?? [])
  )
  if (r.expandable) el.setAttribute('aria-expanded', String(!!r.expanded))
  if (r.selected) el.setAttribute('aria-selected', 'true')
  ;(el as unknown as { __row: TreeRow }).__row = r
  if (r.draggable)
    el.addEventListener('dragstart', e => {
      e.dataTransfer?.setData(opts.dragType, r.key)
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
      el.classList.add('dragging')
    })
  el.addEventListener('dragend', () => el.classList.remove('dragging'))
  return el
}

function wireContainer(c: HTMLElement, initial: TreeOptions): void {
  const opts = () => (c as unknown as { __treeOpts?: TreeOptions }).__treeOpts ?? initial
  const rowOf = (t: EventTarget | null) => (t as Element | null)?.closest?.('.trow') as (HTMLElement & { __row?: TreeRow }) | null
  const clear = () => c.querySelectorAll('.dropinto').forEach(x => x.classList.remove('dropinto'))
  c.addEventListener('dragover', e => {
    const extra = opts().extraDrop
    if (extra && e.dataTransfer?.types.includes(extra.type)) {
      clear()
      const row = rowOf(e.target)
      if (!row?.__row || !extra.accepts(row.__row)) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'move'
      row.classList.add('dropinto')
      return
    }
    if (!e.dataTransfer?.types.includes(opts().dragType)) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'move'
    clear()
    const row = rowOf(e.target)
    if (row?.__row?.dropTarget) row.classList.add('dropinto')
    else c.classList.add('dropinto')
  })
  c.addEventListener('dragleave', e => {
    if (!c.contains(e.relatedTarget as Node)) {
      clear()
      c.classList.remove('dropinto')
    }
  })
  c.addEventListener('drop', e => {
    const extra = opts().extraDrop
    if (extra && e.dataTransfer?.types.includes(extra.type)) {
      clear()
      const row = rowOf(e.target)
      if (!row?.__row || !extra.accepts(row.__row)) return
      e.preventDefault()
      e.stopPropagation()
      extra.onDrop(e.dataTransfer.getData(extra.type), row.__row)
      return
    }
    const key = e.dataTransfer?.getData(opts().dragType)
    clear()
    c.classList.remove('dropinto')
    if (!key) return
    e.preventDefault()
    e.stopPropagation()
    const row = rowOf(e.target)
    const target = row?.__row?.dropTarget ? row.__row.key : row ? (row.__row ? parentKeyOf(c, row) : undefined) : undefined
    if (target === key) return
    opts().onDrop([key], target)
  })
  c.addEventListener('contextmenu', e => {
    if (rowOf(e.target)) return
    const fn = opts().onBackgroundMenu
    if (!fn) return
    e.preventDefault()
    fn(e)
  })
  c.addEventListener('keydown', e => {
    const row = rowOf(document.activeElement)
    const rows = [...c.querySelectorAll<HTMLElement & { __row?: TreeRow }>('.trow')]
    const i = row ? rows.indexOf(row) : -1
    const r = row?.__row
    // roving focus: arrows only move it (a click would select, re-render and, for a drawing, open it)
    const go = (j: number) => {
      const t = rows[Math.max(0, Math.min(rows.length - 1, j))]
      if (!t) return
      for (const x of rows) x.tabIndex = -1
      t.tabIndex = 0
      t.focus()
      t.scrollIntoView({ block: 'nearest' })
    }
    // the row re-rendered by a click is a new element: keep the focus on it
    const refocus = (key: string | undefined) => {
      if (!key) return
      const again = () => c.querySelector<HTMLElement>(`.trow[data-key="${CSS.escape(key)}"]`)?.focus()
      again()
      requestAnimationFrame(again)
    }
    switch (e.key) {
      case 'ArrowDown':
        go(i + 1)
        break
      case 'ArrowUp':
        go(i - 1)
        break
      case 'ArrowRight':
        if (r?.expandable && !r.expanded) r.onToggle?.()
        else go(i + 1)
        break
      case 'ArrowLeft':
        if (r?.expandable && r.expanded) r.onToggle?.()
        else if (row) {
          const p = parentRowOf(c, row)
          if (p) go(rows.indexOf(p))
        }
        break
      case ' ':
        r?.onClick?.(new MouseEvent('click', { ctrlKey: e.ctrlKey, shiftKey: e.shiftKey }))
        refocus(r?.key)
        break
      case 'Enter':
        if (r?.onDblClick) r.onDblClick()
        else r?.onClick?.(new MouseEvent('click'))
        refocus(r?.key)
        break
      case 'Home':
        go(0)
        break
      case 'End':
        go(rows.length - 1)
        break
      case 'F2':
        r?.onRename?.()
        break
      case 'Delete':
        r?.onDelete?.()
        break
      case 'ContextMenu': {
        if (!row || !r?.onMenu) return
        const b = row.getBoundingClientRect()
        r.onMenu(new MouseEvent('contextmenu', { clientX: b.left + 24, clientY: b.bottom }))
        break
      }
      default:
        return
    }
    e.preventDefault()
    e.stopPropagation()
  })
}

/** Nearest folder row above a row with a smaller indent: the folder that holds it. */
function parentRowOf(c: HTMLElement, row: HTMLElement): (HTMLElement & { __row?: TreeRow }) | undefined {
  const rows = [...c.querySelectorAll<HTMLElement & { __row?: TreeRow }>('.trow')]
  const d = (row as unknown as { __row?: TreeRow }).__row?.depth ?? 0
  for (let j = rows.indexOf(row) - 1; j >= 0; j--) if ((rows[j].__row?.depth ?? 0) < d) return rows[j]
  return undefined
}

/** Dropping on an item row: into the folder that holds the item. */
function parentKeyOf(c: HTMLElement, row: HTMLElement): string | undefined {
  const p = parentRowOf(c, row)
  return p?.__row?.dropTarget ? p.__row.key : undefined
}
