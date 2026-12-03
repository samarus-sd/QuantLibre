// Resizable panels: drag handles that set CSS variables on the shell. Sizes are a per-viewer
// convenience kept in localStorage (may be unavailable: then they last for the session only).
import { h } from './dom'

const KEY = 'quantlibre.layout'

export interface LayoutSizes {
  left: number
  bottom: number
  details: number
  /** Share of the left column taken by the drawings tree (0..1). */
  split: number
  hideLeft?: boolean
  hideBottom?: boolean
  hideDetails?: boolean
  ribbonMin?: boolean
}

export const DEFAULT_LAYOUT: LayoutSizes = { left: 300, bottom: 260, details: 300, split: 0.45 }
const LIMITS = { left: [200, 640], bottom: [120, 640], details: [220, 560], split: [0.15, 0.85] } as const

export function loadLayout(): LayoutSizes {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<LayoutSizes> | null
    const out: LayoutSizes = { ...DEFAULT_LAYOUT }
    if (raw && typeof raw === 'object') {
      for (const k of ['left', 'bottom', 'details', 'split'] as const) if (typeof raw[k] === 'number' && Number.isFinite(raw[k])) out[k] = clamp(k, raw[k]!)
      for (const k of ['hideLeft', 'hideBottom', 'hideDetails', 'ribbonMin'] as const) if (raw[k] === true) out[k] = true
    }
    return out
  } catch {
    return { ...DEFAULT_LAYOUT }
  }
}

export function saveLayout(l: LayoutSizes): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(l))
  } catch {
    /* session only */
  }
}

function clamp(k: keyof typeof LIMITS, v: number): number {
  const [a, b] = LIMITS[k]
  return Math.min(b, Math.max(a, v))
}

/** Apply sizes and visibility to the shell element. */
export function applyLayout(shell: HTMLElement, l: LayoutSizes): void {
  shell.style.setProperty('--left-w', `${l.hideLeft ? 0 : l.left}px`)
  shell.style.setProperty('--bottom-h', `${l.hideBottom ? 0 : l.bottom}px`)
  shell.style.setProperty('--details-w', `${l.details}px`)
  shell.style.setProperty('--split', String(l.split))
  shell.classList.toggle('no-left', !!l.hideLeft)
  shell.classList.toggle('no-bottom', !!l.hideBottom)
  shell.classList.toggle('no-details', !!l.hideDetails)
  shell.classList.toggle('ribbon-min', !!l.ribbonMin)
}

/**
 * A drag handle. `axis` x — vertical bar resizing a width; y — horizontal bar resizing a height.
 * `get` / `set` read and write the size in pixels (or share for `split`); `invert` — dragging
 * towards the positive axis makes the panel smaller (bottom and right panels).
 */
export function splitter(o: {
  axis: 'x' | 'y'
  label: string
  get: () => number
  set: (v: number) => void
  done: () => void
  reset: () => void
  /** Pixel size of the full range for share-based handles. */
  range?: () => number
  invert?: boolean
  step?: number
}): HTMLElement {
  const el = h('div', { class: `splitter ${o.axis}`, role: 'separator', tabindex: '0', 'aria-orientation': o.axis === 'x' ? 'vertical' : 'horizontal', 'aria-label': o.label, title: o.label })
  el.addEventListener('pointerdown', e => {
    if (e.button !== 0) return
    e.preventDefault()
    el.setPointerCapture(e.pointerId)
    el.classList.add('dragging')
    document.body.classList.add(o.axis === 'x' ? 'resizing-x' : 'resizing-y')
    const start = o.axis === 'x' ? e.clientX : e.clientY
    const v0 = o.get()
    const move = (ev: PointerEvent) => {
      let d = (o.axis === 'x' ? ev.clientX : ev.clientY) - start
      if (o.invert) d = -d
      o.set(o.range ? v0 + d / Math.max(1, o.range()) : v0 + d)
    }
    const up = () => {
      el.classList.remove('dragging')
      document.body.classList.remove('resizing-x', 'resizing-y')
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      o.done()
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  })
  el.addEventListener('dblclick', () => {
    o.reset()
    o.done()
  })
  el.addEventListener('keydown', e => {
    const step = (o.step ?? (o.range ? 0.02 : 16)) * (e.shiftKey ? 4 : 1)
    const back = o.axis === 'x' ? 'ArrowLeft' : 'ArrowUp'
    const fwd = o.axis === 'x' ? 'ArrowRight' : 'ArrowDown'
    if (e.key !== back && e.key !== fwd) return
    e.preventDefault()
    let d = e.key === fwd ? step : -step
    if (o.invert) d = -d
    o.set(o.get() + d)
    o.done()
  })
  return el
}

export { clamp as clampLayout }
