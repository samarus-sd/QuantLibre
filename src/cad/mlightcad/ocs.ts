// Entities drawn with the extrusion direction −Z (typically mirrored "in 3D"): their coordinates are in the
// object coordinate system (OCS), where X is the negated world X. The DWG converter of mlightcad moves arc
// and circle centres to world coordinates but keeps arc angles in OCS, and ignores the extrusion of
// lightweight polylines entirely (they were drawn mirrored). Normalising such entities in the parse result,
// before conversion, makes the drawing and the measured quantities agree.
// Pure (no engine imports): tested in Node.
import { normAngle } from '../../core/geometry'

interface V {
  x: number
  y: number
  z?: number
}

interface RawEntity {
  type?: string
  extrusionDirection?: V
  vertices?: (V & { bulge?: number })[]
  center?: V
  startAngle?: number
  endAngle?: number
}

/** The extrusion is −Z (the arbitrary-axis rule gives OCS X = −world X, Y = world Y). */
export function isMinusZ(n: V | undefined): boolean {
  return !!n && typeof n.z === 'number' && n.z < 0 && Math.abs(n.x) < 1 / 64 && Math.abs(n.y) < 1 / 64
}

/** Rewrite −Z arcs, circles and 2D polylines into world coordinates with +Z. Returns how many were changed. */
export function normalizeMinusZ(entities: readonly unknown[] | undefined): number {
  let changed = 0
  for (const raw of entities ?? []) {
    const e = raw as RawEntity
    if (!e || !isMinusZ(e.extrusionDirection)) continue
    switch (e.type) {
      case 'LWPOLYLINE':
      case 'POLYLINE2D':
        if (!Array.isArray(e.vertices)) continue
        for (const v of e.vertices) {
          v.x = -v.x
          if (v.bulge) v.bulge = -v.bulge // a mirror reverses the direction of every arc segment
        }
        break
      case 'ARC': {
        if (!e.center || typeof e.startAngle !== 'number' || typeof e.endAngle !== 'number') continue
        // direction t in OCS is π − t in the world; counter-clockwise s→e becomes (π − e)→(π − s)
        const s = e.startAngle
        e.center = { ...e.center, x: -e.center.x }
        e.startAngle = normAngle(Math.PI - e.endAngle)
        e.endAngle = normAngle(Math.PI - s)
        break
      }
      case 'CIRCLE':
        if (!e.center) continue
        e.center = { ...e.center, x: -e.center.x }
        break
      default:
        continue
    }
    e.extrusionDirection = { x: 0, y: 0, z: 1 }
    changed++
  }
  return changed
}

/** All entity lists of a parse result (model space, paper spaces and block definitions). */
export function normalizeModel(model: unknown): number {
  const records = (model as { tables?: { BLOCK_RECORD?: { entries?: { entities?: unknown[] }[] } } })?.tables?.BLOCK_RECORD?.entries
  let n = 0
  for (const r of records ?? []) n += normalizeMinusZ(r?.entities)
  return n
}
