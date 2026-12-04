// The text and the place of a measurement's label: the same on the drawing (overlay) and on a printed sheet.
import { centroid } from '../core/geometry'
import { type DimensionGroup, isAreaKind, type MeasureLine, type Pt } from '../core/model'
import { groupName } from '../core/names'
import { fmt } from '../core/units'
import { t } from '../i18n'

/** The number of each measurement in its group: 1, 2, … in the order of the project. */
export function lineNumbers(lines: readonly MeasureLine[]): Map<string, number> {
  const numbers = new Map<string, number>()
  const next = new Map<string, number>()
  for (const l of lines) {
    const n = (next.get(l.groupId) ?? 0) + 1
    next.set(l.groupId, n)
    numbers.set(l.id, n)
  }
  return numbers
}

/** "12.5 m²"; a count "#3" (its number), or "4 pcs" when it holds several points; `names` — the group name first. */
export function labelText(l: MeasureLine, g: DimensionGroup, n: number | undefined, names: boolean): string {
  const value =
    g.kind === 'count'
      ? l.points.length > 1
        ? `${l.points.length} ${t('unit.count')}`
        : `#${n ?? ''}`
      : `${fmt(l.value, 2)} ${t(`unit.${g.kind}`)}`
  return names ? `${groupName(g)} · ${value}` : value
}

/** Where the label goes: a count at its (first) point, an area in its middle, a length at its middle point. */
export function labelAnchor(l: MeasureLine, g: DimensionGroup): Pt {
  if (g.kind === 'count') return l.points[0]
  if (isAreaKind(g.kind)) return centroid(l.points)
  return l.points[Math.floor((l.points.length - 1) / 2)]
}
