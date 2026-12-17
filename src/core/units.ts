// Units and rounding. Quantities are stored exact in metres; rounding happens only on display/export.
import { intlLocale, tOr } from '../i18n'
import type { GroupKind } from './model'

/** DWG INSUNITS → metres per unit. */
export const INSUNITS_M: Record<number, number> = {
  0: 0.001, // unitless: assume millimetres (typical for QS drawings), calibrate if wrong
  1: 0.0254,
  2: 0.3048,
  3: 1609.344,
  4: 0.001,
  5: 0.01,
  6: 1,
  7: 1000,
  8: 0.0254e-6,
  9: 0.0254e-3,
  10: 0.9144,
  11: 1e-10, // ångström
  12: 1e-9,
  13: 1e-6,
  14: 0.1,
  15: 10,
  16: 100,
  17: 1e9,
  18: 1.495978707e11, // astronomical unit
  19: 9.4607304725808e15, // light year
  20: 3.0856775814913673e16, // parsec
  21: 1200 / 3937, // US survey foot
  22: 100 / 3937, // US survey inch
  23: 3600 / 3937, // US survey yard
  24: 6336000 / 3937 // US survey mile
}

/** INSUNITS codes this table knows; another code is reported as unknown (millimetres are assumed). */
export function isKnownInsUnits(insUnits: number | undefined): boolean {
  return INSUNITS_M[insUnits ?? 0] !== undefined
}

export function metresPerUnitFromInsUnits(insUnits: number | undefined): number {
  return INSUNITS_M[insUnits ?? 0] ?? 0.001
}

export function insUnitsName(insUnits: number | undefined): string {
  return tOr(`ins.${insUnits ?? 0}`, '?')
}

/**
 * Convert a raw drawing value (units, units², count) to project units by the sheet scale. A volume is its
 * area times `depth` (m): the height of the measurement or of its group.
 */
export function toProjectUnits(kind: GroupKind, raw: number, metresPerUnit: number, depth = 1): number {
  if (kind === 'count') return raw
  if (kind === 'length') return raw * metresPerUnit
  if (kind === 'volume') return raw * metresPerUnit * metresPerUnit * depth
  return raw * metresPerUnit * metresPerUnit
}

/** Round up to the nearest integer; tolerant to float noise (3.0000000001 → 3). */
export function roundUp(v: number): number {
  return Math.ceil(v - 1e-9)
}

/**
 * How quantities are rounded for the "rounded" column (tables, Details, CSV) — a setting of the project:
 * up to a whole number (the default), up to 0.01, or not at all (the column is left out). Exact values
 * are always kept and shown as well.
 */
export type Rounding = 'integer' | 'cent' | 'none'
export const ROUNDINGS: Rounding[] = ['integer', 'cent', 'none']

/** The rounded quantity; undefined when the project does not round. Tolerant to float noise like `roundUp`. */
export function roundQty(v: number, r: Rounding | undefined): number | undefined {
  if (r === 'none') return undefined
  if (r === 'cent') return Math.ceil(Math.round(v * 1e8) / 1e6 - 1e-7) / 100
  return roundUp(v)
}

const nf = new Map<string, Intl.NumberFormat>()
/** Number in the current UI locale (1,234.5 / 1 234,5). */
export function fmt(v: number, digits = 3): string {
  if (!Number.isFinite(v)) return '—'
  const key = `${intlLocale()}|${digits}`
  let f = nf.get(key)
  if (!f) {
    f = new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: digits })
    nf.set(key, f)
  }
  return f.format(v)
}

/** Number with exactly `digits` decimals (12,50), for columns of values to compare. */
export function fmtFixed(v: number, digits: number): string {
  if (!Number.isFinite(v)) return '—'
  const key = `${intlLocale()}|${digits}|fixed`
  let f = nf.get(key)
  if (!f) {
    f = new Intl.NumberFormat(intlLocale(), { minimumFractionDigits: digits, maximumFractionDigits: digits })
    nf.set(key, f)
  }
  return f.format(v)
}

/** Number to edit in a field: the decimal sign of the UI locale, no grouping (1234,5), a plain minus. */
export function fmtInput(v: number, digits = 3): string {
  if (!Number.isFinite(v)) return ''
  const key = `${intlLocale()}|${digits}|input`
  let f = nf.get(key)
  if (!f) {
    f = new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: digits, useGrouping: false })
    nf.set(key, f)
  }
  return f.format(v).replace('−', '-')
}
