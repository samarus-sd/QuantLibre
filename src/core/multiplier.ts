// Multipliers: the same thing measured once and counted several times (identical floors, a typical
// room). A measurement has its own multiplier; a drawing and each of its sheets may have one too. The
// quantity of a measurement is its measured value times all of them. Pure functions: no DOM, no engine.
import type { DrawingRef, MeasureLine, Project } from './model'
import { evalManual } from './manualInput'

/** The largest multiplier accepted (and the smallest is above zero). */
export const MULTIPLIER_MAX = 10_000

/** A usable multiplier: positive, finite, at most `MULTIPLIER_MAX`. */
export function isMultiplier(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= MULTIPLIER_MAX
}

/** Stored precision of a multiplier (six decimals; 1/3 is kept as 0.333333). */
export function normMultiplier(v: number): number {
  return Math.round(v * 1e6) / 1e6
}

/**
 * What the user typed for a multiplier: a number with a point or a comma, or a product ("2 × 3"; the
 * same little expression language as manual values). Undefined — not a usable multiplier.
 */
export function parseMultiplier(text: string): number | undefined {
  const s = text.trim().replace(/^[×xх*]\s*/i, '')
  if (!s) return undefined
  const r = evalManual(s, 'length')
  if (!r.ok) return undefined
  const v = normMultiplier(r.value)
  return isMultiplier(v) ? v : undefined
}

/** Multiplier of a drawing as a whole and of one of its sheets (1 when there is none). */
export function drawingFactor(d: Pick<DrawingRef, 'multiplier' | 'sheetMultipliers'> | undefined, layoutId?: string): number {
  if (!d) return 1
  return (d.multiplier ?? 1) * (layoutId !== undefined ? (d.sheetMultipliers?.[layoutId] ?? 1) : 1)
}

/**
 * The effective multiplier of measurements of this project: the line's own, times its drawing's, times its
 * sheet's. Made once for many lines (drawings are looked up by id in a map).
 */
export function factorOf(p: Pick<Project, 'drawings'>): (l: Pick<MeasureLine, 'drawingId' | 'layoutId' | 'multiplier'>) => number {
  const byId = new Map(p.drawings.map(d => [d.id, d]))
  return l => (l.multiplier ?? 1) * drawingFactor(byId.get(l.drawingId), l.layoutId)
}

/** The quantity of measurements of this project: the measured value times the effective multiplier. */
export function quantityOf(p: Pick<Project, 'drawings'>): (l: Pick<MeasureLine, 'drawingId' | 'layoutId' | 'multiplier' | 'value'>) => number {
  const f = factorOf(p)
  return l => l.value * f(l)
}
