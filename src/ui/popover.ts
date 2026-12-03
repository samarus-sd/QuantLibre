// A small non-modal window beside an element: closes on Esc, a click outside, or window resize.
// One at a time; opening another closes the previous one. No innerHTML.
import { h } from './dom'

export interface Popover {
  el: HTMLElement
  close: () => void
  /** The button that opened it: pressing it again closes the popover instead of opening it anew. */
  trigger?: HTMLElement
}

let current: Popover | undefined

export function closePopover(): void {
  current?.close()
}

/**
 * Open `content` next to `anchor`: to its right when `side` is 'right' (beside a side panel), otherwise below it.
 * The popover is kept inside the window. `onClose` runs once, however it was closed.
 * The button that opened it (`trigger`, by default the focused button) toggles it: a second press closes it
 * and the returned popover is already closed.
 */
export function openPopover(anchor: HTMLElement | DOMRect, content: Node, opts: { side?: 'right' | 'below'; label?: string; trigger?: HTMLElement; onClose?: () => void } = {}): Popover {
  const returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
  const trigger = opts.trigger ?? (returnTo?.matches('button') ? returnTo : undefined)
  if (current && trigger && current.trigger === trigger) {
    const was = current
    was.close()
    return was
  }
  closePopover()
  const el = h('div', { class: 'popover', role: 'dialog', 'aria-label': opts.label ?? '' }, content)
  document.body.append(el)
  const r = anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : anchor
  // placed again when the content grows (e.g. more fields appear), so it stays inside the window
  const place = () => {
    const w = el.offsetWidth
    const ht = el.offsetHeight
    let x = opts.side === 'right' ? r.right + 6 : r.left
    let y = opts.side === 'right' ? r.top - 8 : r.bottom + 4
    if (x + w > innerWidth - 8) x = Math.max(8, opts.side === 'right' ? r.left - w - 6 : innerWidth - w - 8)
    if (y + ht > innerHeight - 8) y = Math.max(8, innerHeight - ht - 8)
    el.style.left = `${x}px`
    el.style.top = `${y}px`
  }
  place()
  const resized = new ResizeObserver(place)
  resized.observe(el)

  const onKey = (ev: KeyboardEvent) => {
    if (ev.key !== 'Escape') return
    // an open menu inside handles its own Esc first
    if (document.querySelector('.menu')) return
    ev.preventDefault()
    ev.stopPropagation()
    close()
  }
  const onDown = (ev: PointerEvent) => {
    const target = ev.target as Node
    // a press on the trigger is left to its click, which closes the popover (toggle)
    if (el.contains(target) || trigger?.contains(target) || document.querySelector('.menu')?.contains(target) || target instanceof HTMLDialogElement || (target as Element).closest?.('dialog')) return
    close()
  }
  let closed = false
  function close() {
    if (closed) return
    closed = true
    resized.disconnect()
    el.remove()
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('pointerdown', onDown, true)
    window.removeEventListener('resize', close)
    if (current === pop) current = undefined
    opts.onClose?.()
    const lost = !document.activeElement || document.activeElement === document.body
    if (lost && returnTo?.isConnected) returnTo.focus({ preventScroll: true })
  }
  window.addEventListener('keydown', onKey, true)
  // the click that opened the popover must not close it
  setTimeout(() => window.addEventListener('pointerdown', onDown, true))
  window.addEventListener('resize', close)
  const pop: Popover = { el, close, trigger }
  current = pop
  return pop
}
