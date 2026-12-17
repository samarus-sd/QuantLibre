// Popup menus: ribbon drop-downs and context menus. Keyboard: arrows, Enter, Esc. No innerHTML.
import { h } from './dom'
import { icon, type IconName } from './icons'

export interface MenuItem {
  label: string
  icon?: IconName | SVGElement
  /** Shortcut shown on the right ("Ctrl+Z"). */
  keys?: string
  checked?: boolean
  disabled?: boolean
  danger?: boolean
  /** The item opens another menu (an arrow on the right). */
  submenu?: boolean
  run: () => void
}
export type MenuEntry = MenuItem | 'sep' | { header: string }

let current: { el: HTMLElement; close: () => void } | undefined

export function closeMenu(): void {
  current?.close()
}

/** Open a menu under an anchor element or at a point (context menu). */
export function openMenu(
  at: HTMLElement | { x: number; y: number },
  entries: MenuEntry[],
  /** `parent`: where the menu goes (a modal dialog, whose outside is inert); the page by default. */
  opts: { onClose?: () => void; minWidth?: number; parent?: HTMLElement } = {}
): void {
  closeMenu()
  const returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
  const items: HTMLButtonElement[] = []
  const el = h('div', { class: 'menu', role: 'menu' })
  if (opts.minWidth) el.style.minWidth = `${opts.minWidth}px`
  for (const e of entries) {
    if (e === 'sep') {
      el.append(h('div', { class: 'menu-sep', role: 'separator' }))
      continue
    }
    if ('header' in e) {
      el.append(h('div', { class: 'menu-head' }, e.header))
      continue
    }
    const ico = e.icon ? (typeof e.icon === 'string' ? icon(e.icon, 'ico sm') : e.icon) : h('span', { class: 'ico sm' })
    const b = h(
      'button',
      {
        type: 'button',
        class: 'menu-item' + (e.danger ? ' danger' : ''),
        role: e.checked === undefined ? 'menuitem' : 'menuitemcheckbox',
        disabled: !!e.disabled,
        onclick: () => {
          close()
          e.run()
        }
      },
      h('span', { class: 'menu-check' }, e.checked ? '✓' : ''),
      ico,
      h('span', { class: 'menu-label' }, e.label),
      e.keys ? h('span', { class: 'menu-keys' }, e.keys) : null,
      e.submenu ? icon('chevronRight', 'ico xs menu-sub') : null
    )
    if (e.checked !== undefined) b.setAttribute('aria-checked', String(e.checked))
    items.push(b)
    el.append(b)
  }
  ;(opts.parent ?? document.body).append(el)

  // position: below the anchor or at the point, kept inside the window
  const r = at instanceof HTMLElement ? at.getBoundingClientRect() : { left: at.x, bottom: at.y, top: at.y, right: at.x }
  const mw = el.offsetWidth
  const mh = el.offsetHeight
  let x = r.left
  let y = r.bottom + (at instanceof HTMLElement ? 2 : 0)
  if (x + mw > innerWidth - 4) x = Math.max(4, innerWidth - mw - 4)
  if (y + mh > innerHeight - 4) y = Math.max(4, (at instanceof HTMLElement ? r.top - mh - 2 : innerHeight - mh - 4))
  el.style.left = `${x}px`
  el.style.top = `${y}px`
  if (at instanceof HTMLElement) at.classList.add('open')

  const enabled = () => items.filter(b => !b.disabled)
  const onKey = (ev: KeyboardEvent) => {
    const list = enabled()
    const i = list.indexOf(document.activeElement as HTMLButtonElement)
    if (ev.key === 'Escape') {
      ev.preventDefault()
      ev.stopPropagation()
      close()
      if (at instanceof HTMLElement) at.focus()
    } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault()
      ev.stopPropagation()
      const n = list.length
      if (n) list[(i + (ev.key === 'ArrowDown' ? 1 : -1) + n) % n].focus()
    } else if (ev.key === 'Tab') close()
  }
  const onDown = (ev: PointerEvent) => {
    if (!el.contains(ev.target as Node) && !(at instanceof HTMLElement && at.contains(ev.target as Node))) close()
  }
  let closed = false
  function close() {
    if (closed) return
    closed = true
    el.remove()
    if (at instanceof HTMLElement) at.classList.remove('open')
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('pointerdown', onDown, true)
    window.removeEventListener('blur', close)
    window.removeEventListener('resize', close)
    if (current?.el === el) current = undefined
    opts.onClose?.()
    // keyboard users continue where they were; a command that moved the focus elsewhere keeps it there
    const lost = !document.activeElement || document.activeElement === document.body || el.contains(document.activeElement)
    if (lost && returnTo?.isConnected) returnTo.focus({ preventScroll: true })
  }
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('pointerdown', onDown, true)
  window.addEventListener('blur', close)
  window.addEventListener('resize', close)
  current = { el, close }
  enabled()[0]?.focus({ preventScroll: true })
}
