// Ribbon that fits its own width, not the window's: when the groups of the open tab do not fit, the
// labels of small buttons go first (group by group, from the right), then groups fold into one
// drop-down button each (from the right), and only then the labels of big buttons. A folded group's
// menu holds the same commands in the same order, so nothing becomes unreachable.
import { type MessageKey, t } from '../i18n'
import type { Commands } from './commands'
import { h } from './dom'
import { icon } from './icons'
import { closeMenu, type MenuEntry, openMenu } from './menu'

/** A group's buttons and the drop-down that replaces them when the tab is too narrow. */
export function ribbonGroup(cmds: Commands, title: MessageKey, buttons: Node[]): HTMLElement {
  const btns = h('div', { class: 'rbtns' }, ...buttons)
  const fold = h(
    'button',
    { type: 'button', class: 'cmd big dropdown rfold', 'aria-haspopup': 'menu', dataset: { i18nTip: title } },
    h('span', { class: 'rfold-ico' }),
    h('span', { class: 'cmd-label', dataset: { i18n: title } }, t(title)),
    icon('chevronDown', 'ico caret')
  )
  fold.addEventListener('click', () => {
    if (fold.classList.contains('open')) return closeMenu()
    openMenu(fold, foldedMenu(cmds, btns, fold), { minWidth: 220 })
  })
  return h('div', { class: 'rgroup', role: 'group' }, btns, fold, h('span', { class: 'rcap', dataset: { i18n: title } }, t(title)))
}

/** The commands of a folded group: its buttons in order, a separator around each stack. */
function foldedMenu(cmds: Commands, btns: HTMLElement, anchor: HTMLElement): MenuEntry[] {
  const out: MenuEntry[] = []
  const seen = new Set<string>()
  for (const block of Array.from(btns.children)) {
    const buttons = block.matches('button[data-cmd]') ? [block as HTMLElement] : Array.from(block.querySelectorAll<HTMLElement>('button[data-cmd]'))
    const ids = buttons.map(b => b.dataset.cmd!).filter(id => !seen.has(id) && cmds.get(id))
    if (!ids.length) continue
    const many = ids.length > 1
    if (many && out.length && out[out.length - 1] !== 'sep') out.push('sep')
    for (const id of ids) {
      seen.add(id)
      out.push(cmds.item(id, anchor))
    }
    if (many) out.push('sep')
  }
  if (out[out.length - 1] === 'sep') out.pop()
  return out
}

/** Fit the open tab of the ribbon to its width. */
export function fitRibbon(ribbon: HTMLElement): void {
  const panel = ribbon.querySelector<HTMLElement>('.panel:not([hidden])')
  if (!panel || !panel.clientWidth) return
  const groups = Array.from(panel.querySelectorAll<HTMLElement>(':scope > .rgroup'))
  panel.classList.remove('no-big-labels')
  for (const g of groups) g.classList.remove('compact', 'folded')
  const fits = () => panel.scrollWidth <= panel.clientWidth
  for (let i = groups.length - 1; i >= 0 && !fits(); i--) groups[i].classList.add('compact')
  for (let i = groups.length - 1; i >= 0 && !fits(); i--) fold(groups[i])
  if (!fits()) panel.classList.add('no-big-labels')
}

function fold(g: HTMLElement): void {
  // the drop-down shows the icon of the group's first command, copied when the group folds (a command
  // whose icon follows the state would keep the old one until the next fit)
  const slot = g.querySelector('.rfold-ico')
  const first = g.querySelector('.rbtns button[data-cmd] svg:not(.caret)')
  if (slot && first) {
    const ico = first.cloneNode(true) as SVGElement
    ico.setAttribute('class', 'ico lg')
    slot.replaceChildren(ico)
  }
  g.classList.add('folded')
}

/** The visible button of a command on the open tab, or the drop-down of its folded group: an anchor for a
 *  window opened by the command and the element the focus returns to. Undefined — not on the open tab. */
export function ribbonButton(cmd: string): HTMLElement | undefined {
  const b = document.querySelector<HTMLElement>(`#ribbon .panel:not([hidden]) button[data-cmd="${cmd}"]`)
  if (!b) return undefined
  if (b.offsetParent) return b
  const fold = b.closest('.rgroup.folded')?.querySelector<HTMLElement>('.rfold')
  return fold?.offsetParent ? fold : undefined
}

/** Refit when the ribbon's width changes (window, zoom, the ribbon shown again). Returns the refit function. */
export function installRibbonFit(ribbon: HTMLElement): () => void {
  const fit = () => fitRibbon(ribbon)
  let width = -1
  let frame = 0
  // deferred to the next frame: refitting changes the ribbon's height, which must not re-enter the observer
  new ResizeObserver(() => {
    if (ribbon.clientWidth === width) return
    width = ribbon.clientWidth
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(fit)
  }).observe(ribbon)
  void document.fonts?.ready.then(fit)
  return fit
}
