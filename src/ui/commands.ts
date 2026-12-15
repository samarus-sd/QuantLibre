// Command registry: every ribbon / menu button is bound to a command with one handler, one
// "enabled" rule, a pressed state for toggles, a shortcut and a rich tooltip. Buttons are refreshed
// together, so a button never looks available when its command cannot run.
import { type MessageKey, t } from '../i18n'
import { h, replace } from './dom'
import { icon, type IconName } from './icons'
import { closeMenu, type MenuEntry, openMenu } from './menu'

export interface Command {
  id: string
  label: MessageKey
  /** Description shown in the tooltip under the label. */
  tip?: MessageKey
  icon: IconName | (() => SVGElement)
  /** Shortcut shown in tooltips and menus ("M", "Ctrl+Z"). */
  keys?: string
  run?: () => unknown
  /** Drop-down: the menu opened under the button. */
  menu?: () => MenuEntry[]
  enabled?: () => boolean
  /** Toggle commands: pressed state. */
  checked?: () => boolean
  /** Why the command is unavailable (tooltip of a disabled button). */
  disabledTip?: () => MessageKey | undefined
  /** The command changes the project: unavailable while the project is only shown here (`Commands.readOnly`). */
  edits?: boolean
  /** Available with no project open (`Commands.noProject`): opening or starting one, the app's own settings. */
  withoutProject?: boolean
}

export type ButtonSize = 'big' | 'small' | 'icon'

export class Commands {
  private map = new Map<string, Command>()
  /** The project is only shown in this tab (edited in another one): commands that change it are off. */
  readOnly: () => boolean = () => false
  /** No project is open (the start screen): only the commands marked `withoutProject` are on. */
  noProject: () => boolean = () => false

  add(...cs: Command[]): void {
    for (const c of cs) this.map.set(c.id, c)
  }

  get(id: string): Command | undefined {
    return this.map.get(id)
  }

  isEnabled(id: string): boolean {
    const c = this.map.get(id)
    return !!c && !(this.noProject() && !c.withoutProject) && !(c.edits && this.readOnly()) && (!c.enabled || c.enabled())
  }

  /** Run a command (shortcut, button, menu). Ignored when disabled. */
  run(id: string, anchor?: HTMLElement): void {
    const c = this.map.get(id)
    if (!c || !this.isEnabled(id)) return
    if (c.menu) {
      if (!anchor) return
      if (anchor.classList.contains('open')) return closeMenu()
      openMenu(anchor, c.menu(), { minWidth: 200 })
      return
    }
    void c.run?.()
  }

  /** Menu entry for a command (context menus, "File" menu). A drop-down command opens its menu at `anchor`. */
  item(id: string, anchor?: HTMLElement): MenuEntry {
    const c = this.map.get(id)
    if (!c) throw new Error(`command ${id}`)
    return {
      label: t(c.label),
      icon: typeof c.icon === 'string' ? c.icon : c.icon(),
      keys: c.keys,
      checked: c.checked ? c.checked() : undefined,
      disabled: !this.isEnabled(id),
      submenu: c.menu ? true : undefined,
      run: () => this.run(id, anchor)
    }
  }

  /** A button bound to a command. */
  button(id: string, size: ButtonSize = 'big', labelKey?: MessageKey): HTMLButtonElement {
    const c = this.map.get(id)
    if (!c) throw new Error(`command ${id}`)
    const ico = typeof c.icon === 'string' ? icon(c.icon, size === 'big' ? 'ico lg' : 'ico sm') : c.icon()
    const b = h(
      'button',
      { type: 'button', class: `cmd ${size}${c.menu ? ' dropdown' : ''}`, dataset: { cmd: id } },
      ico,
      size === 'icon' ? null : h('span', { class: 'cmd-label', dataset: { i18n: labelKey ?? c.label } }, t(labelKey ?? c.label)),
      c.menu && size !== 'icon' ? icon('chevronDown', 'ico caret') : null
    )
    b.addEventListener('click', () => this.run(id, b))
    this.refreshButton(b)
    return b
  }

  /** Split button: the main part runs `mainId`, the arrow opens the menu of `menuId`. */
  split(mainId: string, menuId: string, size: ButtonSize = 'big'): HTMLElement {
    const main = this.button(mainId, size)
    const arrow = h('button', { type: 'button', class: `cmd split-arrow ${size}`, dataset: { cmd: menuId } }, icon('chevronDown', 'ico caret'))
    arrow.addEventListener('click', () => this.run(menuId, arrow))
    this.refreshButton(arrow)
    return h('div', { class: `splitbtn ${size}` }, main, arrow)
  }

  /** Refresh enabled / pressed state and tooltips of all command buttons. */
  refresh(root: ParentNode = document): void {
    root.querySelectorAll<HTMLButtonElement>('button[data-cmd]').forEach(b => this.refreshButton(b))
  }

  private refreshButton(b: HTMLButtonElement): void {
    const c = this.map.get(b.dataset.cmd!)
    if (!c) return
    const on = this.isEnabled(c.id)
    b.disabled = !on
    // icons computed from the state (e.g. the marker of the active group)
    if (typeof c.icon === 'function') {
      const old = b.querySelector('svg:not(.caret)')
      const fresh = c.icon()
      if (old) {
        fresh.setAttribute('class', old.getAttribute('class') ?? '')
        old.replaceWith(fresh)
      }
    }
    if (c.checked) {
      const v = c.checked()
      b.classList.toggle('active', v)
      b.setAttribute('aria-pressed', String(v))
    }
    b.setAttribute('aria-label', t(c.label))
    b.dataset.tipTitle = t(c.label)
    b.dataset.tipKeys = c.keys ?? ''
    const why = !on ? (this.noProject() && !c.withoutProject ? 'why.noProject' : c.edits && this.readOnly() ? 'why.readOnly' : c.disabledTip?.()) : undefined
    b.dataset.tipText = why ? t(why) : c.tip ? t(c.tip) : ''
    b.dataset.tipWarn = why ? '1' : ''
  }
}

// ------------------------------------------------------------------ tooltips
// Rich tooltips for elements with data-tip-title / data-tip-keys / data-tip-text (commands) or a
// plain data-tip; they also work for disabled buttons (pointer events on the parent).

let tipEl: HTMLElement | undefined
let tipTimer: ReturnType<typeof setTimeout> | undefined
let tipFor: Element | undefined

export function installTooltips(): void {
  tipEl = h('div', { class: 'tooltip', role: 'tooltip', hidden: true })
  document.body.append(tipEl)
  const hide = () => {
    if (tipTimer) clearTimeout(tipTimer)
    tipTimer = undefined
    tipFor = undefined
    tipEl!.hidden = true
  }
  document.addEventListener('pointerover', e => {
    const el = (e.target as Element).closest?.('[data-tip-title], [data-tip]')
    if (el === tipFor) return
    hide()
    if (!el || document.querySelector('.menu')) return
    tipFor = el
    tipTimer = setTimeout(() => show(el as HTMLElement), 450)
  })
  document.addEventListener('pointerdown', hide, true)
  document.addEventListener('keydown', hide, true)
  window.addEventListener('blur', hide)
}

function show(el: HTMLElement): void {
  if (!tipEl || !el.isConnected) return
  const d = el.dataset
  const title = d.tipTitle ?? d.tip ?? ''
  if (!title) return
  replace(
    tipEl,
    h('div', { class: 'tip-head' }, h('b', null, title), d.tipKeys ? h('kbd', null, d.tipKeys) : null),
    d.tipText ? h('div', { class: 'tip-text' + (d.tipWarn ? ' warn' : '') }, d.tipText) : null
  )
  tipEl.hidden = false
  const r = el.getBoundingClientRect()
  const w = tipEl.offsetWidth
  const ht = tipEl.offsetHeight
  let x = r.left + r.width / 2 - w / 2
  let y = r.bottom + 6
  x = Math.max(4, Math.min(x, innerWidth - w - 4))
  if (y + ht > innerHeight - 4) y = r.top - ht - 6
  tipEl.style.left = `${x}px`
  tipEl.style.top = `${y}px`
}
