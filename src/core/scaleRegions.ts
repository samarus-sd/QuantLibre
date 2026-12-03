// Scale regions: parts of a sheet with their own scale (a detail drawn at another scale, a viewport of a
// paper sheet). A measurement is computed by the region its points lie in, otherwise by the sheet scale.
// Pure functions over the project: no DOM, no engine.
import { boxOf, pointInPolygon, pointSegmentDistance, signedArea } from './geometry'
import type { MeasureLine, Project, Pt, ScaleRegion } from './model'
import { metresPerUnitFromInsUnits, toProjectUnits } from './units'

/**
 * Metres per unit of a sheet: its own scale, otherwise from the drawing's INSUNITS (also when the sheet's
 * record only holds a check of that scale: a new revision with other units then shows as not checked).
 */
export function sheetMetresPerUnit(p: Pick<Project, 'scales' | 'drawings'>, drawingId: string, layoutId: string): number {
  const s = p.scales.find(x => x.drawingId === drawingId && x.layoutId === layoutId)
  return s && s.source !== 'insunits' ? s.metresPerUnit : metresPerUnitFromInsUnits(p.drawings.find(d => d.id === drawingId)?.insUnits)
}

/** Metres per sheet unit inside a region; undefined — not to scale (or no usable scale). */
export function regionMetresPerUnit(p: Pick<Project, 'scales' | 'drawings'>, r: ScaleRegion): number | undefined {
  if (r.notToScale) return undefined
  if (r.source === 'viewport' && r.viewportScale && r.viewportScale > 0 && r.modelLayoutId) return sheetMetresPerUnit(p, r.drawingId, r.modelLayoutId) / r.viewportScale
  return r.metresPerUnit && r.metresPerUnit > 0 ? r.metresPerUnit : undefined
}

export function regionsOf(p: Pick<Project, 'scaleRegions'>, drawingId: string, layoutId: string): ScaleRegion[] {
  return (p.scaleRegions ?? []).filter(r => r.drawingId === drawingId && r.layoutId === layoutId)
}

export function regionArea(r: Pick<ScaleRegion, 'polygon'>): number {
  return Math.abs(signedArea(r.polygon))
}

/** Inside the outline or on it (a point snapped to the frame counts as inside). */
export function inRegion(p: Pt, r: Pick<ScaleRegion, 'polygon'>): boolean {
  const poly = r.polygon
  if (pointInPolygon(p, poly)) return true
  const b = boxOf(poly)
  if (!b) return false
  const eps = Math.max(b.maxX - b.minX, b.maxY - b.minY) * 1e-6
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if (pointSegmentDistance(p, poly[j], poly[i]) <= eps) return true
  return false
}

export interface RegionChoice {
  region?: ScaleRegion
  /** The points are not all in one region: some lie in another region or outside. */
  crossing: boolean
}

/**
 * The region a measurement belongs to. Picked through a viewport — the region of that viewport. Otherwise
 * the region holding most of its points (at least half; of equal ones the smallest); none — the sheet.
 */
export function regionFor(regions: readonly ScaleRegion[], points: readonly Pt[], viewportId?: string): RegionChoice {
  if (!regions.length || !points.length) return { crossing: false }
  if (viewportId) {
    const r = regions.find(x => x.viewportId === viewportId)
    if (r) return { region: r, crossing: false }
  }
  let best: { r: ScaleRegion; n: number; a: number } | undefined
  let anyInside = false
  for (const r of regions) {
    let n = 0
    for (const q of points) if (inRegion(q, r)) n++
    if (!n) continue
    anyInside = true
    const a = regionArea(r)
    if (!best || n > best.n || (n === best.n && a < best.a)) best = { r, n, a }
  }
  if (best && best.n * 2 >= points.length) return { region: best.r, crossing: best.n < points.length }
  return { crossing: anyInside }
}

/** The scale a measurement is computed by: its region's when it has one with a scale, else the sheet's. */
export function lineMetresPerUnit(p: Pick<Project, 'scales' | 'drawings' | 'scaleRegions'>, l: Pick<MeasureLine, 'drawingId' | 'layoutId' | 'scaleRegionId'>): number {
  const r = l.scaleRegionId ? p.scaleRegions?.find(x => x.id === l.scaleRegionId) : undefined
  const m = r ? regionMetresPerUnit(p, r) : undefined
  return m ?? sheetMetresPerUnit(p, l.drawingId, l.layoutId)
}

/**
 * Region and value of measurements again (on a draft), after a scale, a region, the points or a height changed.
 * Manual values and counts do not depend on a scale. Returns how many values changed.
 *
 * A measurement that falls in a region that is not to scale (a region around it deleted, a project from a
 * file) keeps that region as its own: it is computed by the sheet scale, but `linesNotToScale` finds it
 * and the interface shows it as wrong — it is never quietly taken as right.
 */
export function rescaleLines(p: Project, which: (l: MeasureLine) => boolean): number {
  let changed = 0
  for (const l of p.lines) {
    if (!which(l) || l.method === 'manual') continue
    const g = p.groups.find(x => x.id === l.groupId)
    if (!g) continue
    if (g.kind === 'count') {
      if (l.scaleRegionId) delete l.scaleRegionId
      continue
    }
    const { region } = regionFor(regionsOf(p, l.drawingId, l.layoutId), l.points, l.objects?.[0]?.viewport)
    const rm = region ? regionMetresPerUnit(p, region) : undefined
    if (region && (rm !== undefined || region.notToScale)) {
      if (l.scaleRegionId !== region.id) l.scaleRegionId = region.id
    } else if (l.scaleRegionId) delete l.scaleRegionId
    // a volume: its area times its depth (its own height, else the group's)
    const depth = g.kind === 'volume' ? (l.height ?? g.height ?? 1) : 1
    const v = toProjectUnits(g.kind, l.rawValue, rm ?? sheetMetresPerUnit(p, l.drawingId, l.layoutId), depth)
    if (v !== l.value) {
      l.value = v
      changed++
    }
  }
  return changed
}

/**
 * Lengths and areas lying in a region that is not to scale: their value cannot be right. Found by where
 * they are (as `regionFor` decides), not by `scaleRegionId`, so a project from a file is checked as well.
 */
export function linesNotToScale(p: Pick<Project, 'lines' | 'scaleRegions' | 'groups'>): MeasureLine[] {
  const regions = p.scaleRegions ?? []
  const sheets = new Set(regions.filter(r => r.notToScale).map(r => `${r.drawingId}|${r.layoutId}`))
  if (!sheets.size) return []
  const counts = new Set(p.groups.filter(g => g.kind === 'count').map(g => g.id))
  return p.lines.filter(l => {
    if (l.method === 'manual' || counts.has(l.groupId) || !sheets.has(`${l.drawingId}|${l.layoutId}`)) return false
    const own = regions.filter(r => r.drawingId === l.drawingId && r.layoutId === l.layoutId)
    return !!regionFor(own, l.points, l.objects?.[0]?.viewport).region?.notToScale
  })
}

/**
 * A scale as "1:N" against the drawing units (INSUNITS): 0.02 m per unit of a millimetre drawing is 1:20,
 * 0.0005 is 2:1. Undefined when the ratio is not a readable number.
 */
export function scaleRatio(metresPerUnit: number, insUnits: number | undefined): { a: number; b: number } | undefined {
  const base = metresPerUnitFromInsUnits(insUnits)
  const k = metresPerUnit / base
  if (!Number.isFinite(k) || k <= 0) return undefined
  const nice = (v: number) => (Math.abs(v - Math.round(v)) < 1e-6 * Math.max(1, v) ? Math.round(v) : Number(v.toPrecision(4)))
  return k >= 1 ? { a: 1, b: nice(k) } : { a: nice(1 / k), b: 1 }
}
