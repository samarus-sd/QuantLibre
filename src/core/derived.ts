// Derived quantities of measurements: what a height or a width of a group (or of one measurement) makes
// of its measured value — the area of walls from their length, a volume from an area, a length from a
// count — and the perimeter of an area. They are computed, never stored: a change of the height, the
// scale or the points changes them by itself. Pure functions: no DOM, no engine.
import type { DimensionGroup, GroupKind, MeasureLine, Project, Pt } from './model'
import { polygonArea } from './geometry'
import { isAreaKind, isCounted } from './model'
import { cutShape, type Shape, shapeArea, shapePerimeter } from './polygons'
import { lineMetresPerUnit } from './scaleRegions'
import { factorOf } from './multiplier'
import { matchesZones, type ZoneFilter } from './project'

/**
 * perimeter — of an area or of the base of a volume (holes included), m; wallArea — length × height, m²;
 * planArea — length × width, m²; volume — area × height, or length × width × height, m³; heightLength —
 * count × height, m; baseArea — the area of a volume measurement (its volume ÷ its depth), m².
 */
export type DerivedKind = 'perimeter' | 'wallArea' | 'planArea' | 'volume' | 'heightLength' | 'baseArea'
export const DERIVED_KINDS: DerivedKind[] = ['perimeter', 'baseArea', 'wallArea', 'planArea', 'heightLength', 'volume']
/** The unit of a derived quantity, as the unit of a group kind. */
export const DERIVED_UNIT: Record<DerivedKind, GroupKind> = { perimeter: 'length', wallArea: 'area', planArea: 'area', volume: 'volume', heightLength: 'length', baseArea: 'area' }

type Dims = Pick<MeasureLine, 'height' | 'width'>

/** The height of a measurement: its own, else its group's; undefined — none. */
export function lineHeight(g: Pick<DimensionGroup, 'height'> | undefined, l: Dims): number | undefined {
  return l.height ?? g?.height
}

export function lineWidth(g: Pick<DimensionGroup, 'width'> | undefined, l: Dims): number | undefined {
  return l.width ?? g?.width
}

/** The depth a volume measurement is computed with (its height, else its group's; 1 m when neither is set). */
export function lineDepth(g: Pick<DimensionGroup, 'height' | 'kind'> | undefined, l: Dims): number {
  return g?.kind === 'volume' ? (lineHeight(g, l) ?? 1) : 1
}

const shapes = new WeakMap<object, Shape[]>()

/**
 * An area measurement as it is on the sheet: its outline less its cut-outs (one shape, or several when
 * a cut-out reaches over it). Cached per line object (the project is immutable).
 */
export function lineShapes(l: Pick<MeasureLine, 'points' | 'cutouts'>): Shape[] {
  if (!l.cutouts?.length) return l.points.length >= 3 ? [{ outer: l.points, holes: [] }] : []
  const known = shapes.get(l)
  if (known) return known
  let s: Shape[]
  try {
    s = cutShape(l.points, l.cutouts)
  } catch {
    s = [{ outer: l.points, holes: [] }]
  }
  shapes.set(l, s)
  return s
}

/** The perimeter of an area measurement in drawing units: all the edges of what is left after the cut-outs. */
export function linePerimeterRaw(l: Pick<MeasureLine, 'points' | 'cutouts'>): number {
  return lineShapes(l).reduce((a, s) => a + shapePerimeter(s), 0)
}

/** The area left after the cut-outs, drawing units² (on the outline's points; arcs are already polylines). */
export function netAreaRaw(l: Pick<MeasureLine, 'points' | 'cutouts'>): number {
  return lineShapes(l).reduce((a, s) => a + shapeArea(s), 0)
}

/**
 * What cut-outs take from an outline, drawing units² (the outline's polygon less the one piece left), or why
 * they cannot be kept: they take all of it, or leave it in pieces. Used when a cut-out is edited and for the
 * value shown while it is dragged, so both agree.
 */
export function cutoutsTake(outline: readonly Pt[], cuts: readonly (readonly Pt[])[]): { taken: number } | { refused: 'empty' | 'split' } {
  if (!cuts.length) return { taken: 0 }
  const area = polygonArea(outline)
  const pieces = cutShape(outline, cuts).filter(s => shapeArea(s) > area * 1e-9)
  if (!pieces.length) return { refused: 'empty' }
  if (pieces.length > 1) return { refused: 'split' }
  return { taken: Math.max(0, area - shapeArea(pieces[0])) }
}

/**
 * The derived quantities of a measurement, per its measured value (multipliers not applied). Only what
 * its group kind and its height / width give: a length with neither has none.
 */
export function derivedOf(p: Pick<Project, 'scales' | 'drawings' | 'scaleRegions'>, l: MeasureLine, g: DimensionGroup | undefined): Partial<Record<DerivedKind, number>> {
  const out: Partial<Record<DerivedKind, number>> = {}
  if (!g) return out
  const h = lineHeight(g, l)
  const w = lineWidth(g, l)
  if (isAreaKind(g.kind)) {
    if (l.method !== 'manual' && l.points.length >= 3) out.perimeter = linePerimeterRaw(l) * lineMetresPerUnit(p, l)
    if (g.kind === 'area' && h !== undefined) out.volume = l.value * h
    if (g.kind === 'volume') out.baseArea = l.value / lineDepth(g, l)
  } else if (g.kind === 'length') {
    if (h !== undefined) out.wallArea = l.value * h
    if (w !== undefined) out.planArea = l.value * w
    if (h !== undefined && w !== undefined) out.volume = l.value * w * h
  } else if (g.kind === 'count' && h !== undefined) out.heightLength = l.value * h
  return out
}

/**
 * Totals of the derived quantities of groups (the quantities: multipliers applied), of the measurements that
 * count (accepted) and pass the zone filter. Only the kinds some measurement has.
 */
export function derivedTotals(p: Project, groupIds: readonly string[], zoneFilter: ZoneFilter = {}, lines?: readonly MeasureLine[]): Partial<Record<DerivedKind, number>> {
  const ids = new Set(groupIds)
  const f = factorOf(p)
  const out: Partial<Record<DerivedKind, number>> = {}
  for (const l of lines ?? p.lines) {
    if (!ids.has(l.groupId) || !isCounted(l) || !matchesZones(l, zoneFilter)) continue
    const d = derivedOf(p, l, p.groups.find(g => g.id === l.groupId))
    const k = f(l)
    for (const [key, v] of Object.entries(d) as [DerivedKind, number][]) out[key] = (out[key] ?? 0) + v * k
  }
  return out
}

/** Does this group give derived quantities (a perimeter, or a height / width set)? */
export function groupHasDerived(g: DimensionGroup): boolean {
  return isAreaKind(g.kind) || g.height !== undefined || g.width !== undefined
}

/** A usable height or width: positive, finite, at most `max` (m). */
export function isDim(v: unknown, max = 10_000): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max
}

/** Stored precision of a height or width (micrometres). */
export function normDim(v: number): number {
  return Math.round(v * 1e6) / 1e6
}
