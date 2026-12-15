// Scale control: how far a scale can be trusted (calibrated, checked, entered, or taken from the drawing
// units and never checked), checking a scale against a known distance, and what a scale change does to the
// measured values. Pure functions over the project: no DOM, no engine.
import { type DimensionGroup, isCounted, type MeasureLine, type Project, type ScaleCheck, type ScaleRegion } from './model'
import { quantityOf } from './multiplier'
import { lineMetresPerUnit, regionMetresPerUnit, regionsOf, sheetMetresPerUnit } from './scaleRegions'

/**
 * calibrated — by two points of a known distance; checked — a known distance measured right with it;
 * manual — entered by the user (1:N, metres per unit), not checked; unchecked — from the drawing units
 * (INSUNITS) and never checked; notToScale — a region where nothing is measured.
 */
export type ScaleTrust = 'calibrated' | 'checked' | 'manual' | 'unchecked' | 'notToScale'

/** Largest share a known distance may differ from what the scale measures and still pass the check. */
export const SCALE_CHECK_TOLERANCE = 0.005

/** Two scales are the same (float noise aside). */
export function sameScale(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b))
}

function holds(c: ScaleCheck | undefined, mpu: number | undefined): boolean {
  return !!c && mpu !== undefined && sameScale(c.metresPerUnit, mpu)
}

type ScaleData = Pick<Project, 'scales' | 'drawings'>

export function sheetScaleTrust(p: ScaleData, drawingId: string, layoutId: string): ScaleTrust {
  const s = p.scales.find(x => x.drawingId === drawingId && x.layoutId === layoutId)
  if (s?.source === 'calibration') return 'calibrated'
  if (holds(s?.checked, sheetMetresPerUnit(p, drawingId, layoutId))) return 'checked'
  return s?.source === 'manual' ? 'manual' : 'unchecked'
}

/**
 * A viewport region is as good as the model sheet it follows, unless it was checked itself; one whose scale the
 * file states (a viewport of a PDF page) is unchecked until it is.
 */
export function regionScaleTrust(p: ScaleData, r: ScaleRegion): ScaleTrust {
  if (r.notToScale) return 'notToScale'
  const m = regionMetresPerUnit(p, r)
  if (m === undefined) return 'unchecked'
  if (holds(r.checked, m)) return 'checked'
  if (r.source === 'calibration') return 'calibrated'
  if (r.source === 'viewport') return r.modelLayoutId ? sheetScaleTrust(p, r.drawingId, r.modelLayoutId) : 'unchecked'
  return 'manual'
}

/** The check that holds for the scale now (to show when it was checked), if any. */
export function sheetCheck(p: ScaleData, drawingId: string, layoutId: string): ScaleCheck | undefined {
  const c = p.scales.find(x => x.drawingId === drawingId && x.layoutId === layoutId)?.checked
  return holds(c, sheetMetresPerUnit(p, drawingId, layoutId)) ? c : undefined
}

export function regionCheck(p: ScaleData, r: ScaleRegion): ScaleCheck | undefined {
  return holds(r.checked, regionMetresPerUnit(p, r)) ? r.checked : undefined
}

export interface SheetScaleStatus {
  /** The sheet's own scale. */
  sheet: ScaleTrust
  /** Whether the sheet's own scale matters: no viewport regions, or something is measured by it. */
  sheetUsed: boolean
  regions: { region: ScaleRegion; trust: ScaleTrust }[]
  /** Nothing that matters is unchecked. */
  ok: boolean
  /** Everything that matters is calibrated or checked (entered scales are not). */
  verified: boolean
}

/**
 * Scale state of a sheet with its regions (the mark in the drawings tree). A paper sheet whose viewports are
 * regions is measured through them, so its own scale matters only when something is measured by it.
 */
export function sheetScaleStatus(p: ScaleData & Pick<Project, 'scaleRegions' | 'lines' | 'groups'>, drawingId: string, layoutId: string): SheetScaleStatus {
  const regions = regionsOf(p, drawingId, layoutId).map(region => ({ region, trust: regionScaleTrust(p, region) }))
  const counts = new Set(p.groups.filter(g => g.kind === 'count').map(g => g.id))
  const sheetUsed =
    !regions.some(r => r.region.viewportId) ||
    p.lines.some(l => l.drawingId === drawingId && l.layoutId === layoutId && !l.scaleRegionId && l.method !== 'manual' && !counts.has(l.groupId))
  const sheet = sheetScaleTrust(p, drawingId, layoutId)
  const all = [...(sheetUsed ? [sheet] : []), ...regions.map(r => r.trust)].filter(x => x !== 'notToScale')
  return { sheet, sheetUsed, regions, ok: !all.includes('unchecked'), verified: all.every(x => x === 'calibrated' || x === 'checked') }
}

export interface ScaleCheckResult {
  /** (measured − known) / known */
  deviation: number
  ok: boolean
}

/** A known distance against what the scale measures between the same two points. */
export function scaleCheckResult(measured: number, known: number): ScaleCheckResult {
  const deviation = known > 0 ? (measured - known) / known : Number.POSITIVE_INFINITY
  return { deviation, ok: Math.abs(deviation) <= SCALE_CHECK_TOLERANCE }
}

export interface ValueChange {
  /** The measurement after the change. */
  line: MeasureLine
  group: DimensionGroup
  before: number
  after: number
  mpuBefore: number
  mpuAfter: number
}

/**
 * Measurements whose value differs between two states of a project (a scale change and the state it would
 * give). Measurements added or removed are not listed.
 */
export function valueChanges(before: Project, after: Project): ValueChange[] {
  const old = new Map(before.lines.map(l => [l.id, l]))
  const out: ValueChange[] = []
  for (const l of after.lines) {
    const b = old.get(l.id)
    if (!b || b.value === l.value) continue
    const group = after.groups.find(g => g.id === l.groupId)
    if (!group) continue
    out.push({ line: l, group, before: b.value, after: l.value, mpuBefore: lineMetresPerUnit(before, b), mpuAfter: lineMetresPerUnit(after, l) })
  }
  return out
}

export interface TotalChange {
  group: DimensionGroup
  before: number
  after: number
}

/** Group totals (accepted measurements, as `ProjectStore.total`) before and after, for the groups that change. */
export function totalChanges(before: Project, after: Project, changes: readonly ValueChange[]): TotalChange[] {
  const ids = [...new Set(changes.map(c => c.group.id))]
  const sum = (p: Project, id: string) => {
    const q = quantityOf(p)
    return p.lines.reduce((s, l) => (l.groupId === id && isCounted(l) ? s + q(l) : s), 0)
  }
  return ids.map(id => ({ group: changes.find(c => c.group.id === id)!.group, before: sum(before, id), after: sum(after, id) }))
}
