// Copy and paste of measurements: a copy holds the measurements with what is needed to paste them into
// another sheet or another project — their group described by name, kind, look and folder path.
// Pure: no DOM, no engine.
import { boxOf } from './geometry'
import type { CountMarker, GroupKind, MeasureLine, Project, Pt } from './model'
import { groupName } from './names'
import { folderPath } from './tree'

export interface ClipGroup {
  id: string
  name: string
  kind: GroupKind
  color: string
  marker?: CountMarker
  height?: number
  width?: number
  /** Folder names from the root of the groups tree. */
  folder: string[]
}

export interface ClipLine {
  groupId: string
  method: MeasureLine['method']
  points: Pt[]
  rawValue: number
  cutouts?: Pt[][]
  cutArea?: number
  manual?: MeasureLine['manual']
  note?: string
  multiplier?: number
  height?: number
  width?: number
  /** Left out of the totals: the copy is too. */
  excluded?: true
  /** Drawing units of the sheet it was copied from (metres per unit), to tell when a paste changes the size. */
  mpu: number
}

export interface Clip {
  projectId: string
  /** Where it was copied from (the same sheet keeps the zones of the measurements). */
  drawingId: string
  layoutId: string
  /** The base point: a paste puts it where the user clicks. */
  base: Pt
  groups: ClipGroup[]
  lines: ClipLine[]
}

/** The most measurements one copy holds. */
export const CLIP_MAX = 5000

/**
 * A copy of measurements of one sheet (the first one's; others are left out). `base` — the base point;
 * default — the lower left corner of what is copied. `mpuOf` — the scale each one is computed by.
 */
export function makeClip(p: Project, ids: readonly string[], mpuOf: (l: MeasureLine) => number, base?: Pt): Clip | null {
  const set = new Set(ids)
  const all = p.lines.filter(l => set.has(l.id))
  if (!all.length) return null
  const first = all[0]
  const lines = all.filter(l => l.drawingId === first.drawingId && l.layoutId === first.layoutId).slice(0, CLIP_MAX)
  const box = boxOf(lines.flatMap(l => l.points))
  const groupIds = [...new Set(lines.map(l => l.groupId))]
  const groups: ClipGroup[] = groupIds.flatMap(id => {
    const g = p.groups.find(x => x.id === id)
    if (!g) return []
    return [{ id: g.id, name: groupName(g), kind: g.kind, color: g.color, marker: g.marker, height: g.height, width: g.width, folder: g.parentId ? folderPath(p.groupFolders, g.parentId).map(f => f.name) : [] }]
  })
  return {
    projectId: p.id,
    drawingId: first.drawingId,
    layoutId: first.layoutId,
    base: base ?? (box ? { x: box.minX, y: box.minY } : { x: 0, y: 0 }),
    groups,
    lines: lines.map(l => ({
      groupId: l.groupId,
      method: l.method,
      points: l.points.map(q => ({ x: q.x, y: q.y })),
      rawValue: l.rawValue,
      ...(l.cutouts?.length ? { cutouts: l.cutouts.map(c => c.map(q => ({ x: q.x, y: q.y }))), cutArea: l.cutArea ?? 0 } : {}),
      ...(l.manual ? { manual: { ...l.manual } } : {}),
      ...(l.note ? { note: l.note } : {}),
      ...(l.multiplier !== undefined ? { multiplier: l.multiplier } : {}),
      ...(l.height !== undefined ? { height: l.height } : {}),
      ...(l.width !== undefined ? { width: l.width } : {}),
      ...(l.excluded ? { excluded: true as const } : {}),
      mpu: mpuOf(l)
    }))
  }
}

/** The points of a copy moved so that its base point lands on `at` (for the preview and the paste). */
export function moveClip(c: Clip, at: Pt): ClipLine[] {
  const dx = at.x - c.base.x
  const dy = at.y - c.base.y
  const mv = (q: Pt) => ({ x: q.x + dx, y: q.y + dy })
  return c.lines.map(l => ({ ...l, points: l.points.map(mv), ...(l.cutouts ? { cutouts: l.cutouts.map(r => r.map(mv)) } : {}) }))
}
