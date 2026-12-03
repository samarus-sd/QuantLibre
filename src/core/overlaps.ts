// Areas of one group that overlap: the same floor measured twice is counted twice. Found by the
// shapes of the measurements on their sheet (cut-outs taken into account). Pure: no DOM, no engine.
import { boxOf, type Box } from './geometry'
import { isAreaKind, type MeasureLine, type Project } from './model'
import { lineShapes } from './derived'
import { overlapOfShapes, type Shape, shapeArea } from './polygons'
import { lineMetresPerUnit } from './scaleRegions'

export interface Overlap {
  groupId: string
  /** The two measurements (the earlier one first, in the order of the project). */
  a: string
  b: string
  /** The area they share, m² (by the scale of the first one). */
  area: number
  /** Where they overlap, in sheet coordinates. */
  shapes: Shape[]
}

/** An overlap smaller than this part of the smaller of the two areas is a shared edge, not a double count. */
const REL_MIN = 1e-6

/**
 * Overlapping areas within each group (of `groupIds`, or of every area and volume group), on the same sheet.
 * `onlyWith` — only overlaps that involve one of these measurements (a new one). Manual values have no
 * outline and are left out.
 */
export function findOverlaps(p: Pick<Project, 'lines' | 'groups' | 'scales' | 'drawings' | 'scaleRegions'>, opts: { groupIds?: readonly string[]; onlyWith?: readonly string[] } = {}): Overlap[] {
  const groups = new Set(p.groups.filter(g => isAreaKind(g.kind) && (!opts.groupIds || opts.groupIds.includes(g.id))).map(g => g.id))
  const only = opts.onlyWith ? new Set(opts.onlyWith) : undefined
  // by group and sheet
  const bySheet = new Map<string, { l: MeasureLine; box: Box; order: number }[]>()
  p.lines.forEach((l, order) => {
    if (!groups.has(l.groupId) || l.method === 'manual' || l.points.length < 3) return
    const box = boxOf(l.points)
    if (!box) return
    const key = `${l.groupId}|${l.drawingId}|${l.layoutId}`
    let list = bySheet.get(key)
    if (!list) bySheet.set(key, (list = []))
    list.push({ l, box, order })
  })
  const out: Overlap[] = []
  for (const list of bySheet.values()) {
    if (list.length < 2) continue
    if (only && !list.some(x => only.has(x.l.id))) continue
    // sweep along x: only boxes that overlap in x are compared
    list.sort((u, v) => u.box.minX - v.box.minX)
    for (let i = 0; i < list.length; i++) {
      const u = list[i]
      for (let j = i + 1; j < list.length && list[j].box.minX <= u.box.maxX; j++) {
        const v = list[j]
        if (only && !only.has(u.l.id) && !only.has(v.l.id)) continue
        if (v.box.minY > u.box.maxY || u.box.minY > v.box.maxY) continue
        let shapes: Shape[]
        try {
          shapes = overlapOfShapes(lineShapes(u.l), lineShapes(v.l))
        } catch {
          continue
        }
        const raw = shapes.reduce((s, x) => s + shapeArea(x), 0)
        const smaller = Math.min(areaOf(u.l), areaOf(v.l))
        if (!(raw > smaller * REL_MIN)) continue
        const [first, second] = u.order < v.order ? [u.l, v.l] : [v.l, u.l]
        const mpu = lineMetresPerUnit(p, first)
        out.push({ groupId: first.groupId, a: first.id, b: second.id, area: raw * mpu * mpu, shapes })
      }
    }
  }
  return out
}

function areaOf(l: MeasureLine): number {
  return lineShapes(l).reduce((s, x) => s + shapeArea(x), 0)
}
