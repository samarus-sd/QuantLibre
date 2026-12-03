// How a scale reads: "1:20", "2:1", "not to scale", or metres per unit when no ratio fits.
import type { ScaleRegion } from '../core/model'
import type { ProjectStore } from '../core/project'
import { scaleRatio } from '../core/scaleRegions'
import { fmt, metresPerUnitFromInsUnits } from '../core/units'
import { intlLocale, t } from '../i18n'

export function regionScaleText(store: ProjectStore, r: ScaleRegion): string {
  if (r.notToScale) return t('scaleRegion.notToScale')
  const m = store.regionMetresPerUnit(r)
  if (m === undefined) return t('scaleRegion.noScale')
  const q = scaleRatio(m, store.drawing(r.drawingId)?.insUnits)
  return q ? t('scaleRegion.ratio', { a: q.a, b: q.b }) : t('det.scaleValue', { value: fmt(m, 6) })
}

/**
 * A scale as an exact ratio against the drawing units ("1:100") when it is one, otherwise as metres per unit
 * ("1 unit = 0.100013 m"): where scales are compared, a ratio rounded to look nice would hide the difference.
 */
export function mpuText(metresPerUnit: number, insUnits: number | undefined): string {
  const k = metresPerUnit / metresPerUnitFromInsUnits(insUnits)
  const whole = (v: number) => Number.isFinite(v) && v >= 1 && Math.abs(v - Math.round(v)) <= 1e-9 * v
  if (whole(k)) return t('scaleRegion.ratio', { a: 1, b: Math.round(k) })
  if (whole(1 / k)) return t('scaleRegion.ratio', { a: Math.round(1 / k), b: 1 })
  // by significant digits: 0.00100013 must not read as 0.001 next to 0.001
  return t('det.scaleValue', { value: significant(metresPerUnit) })
}

const sig = new Map<string, Intl.NumberFormat>()
/** A number with 6 significant digits in the UI locale, whatever its size. */
export function significant(v: number): string {
  if (!Number.isFinite(v)) return fmt(v)
  const loc = intlLocale()
  let f = sig.get(loc)
  if (!f) sig.set(loc, (f = new Intl.NumberFormat(loc, { maximumSignificantDigits: 6 })))
  return f.format(v)
}
