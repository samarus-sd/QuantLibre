// Check statuses of measurements (Draft → Checked → Approved, or the project's own list). Pure.
import { t } from '../i18n'
import type { LineStatus, MeasureLine, Project } from './model'

/** The standard statuses of a new project. Fixed ids: a project read without a list gets the same ones. */
export function defaultStatuses(): LineStatus[] {
  return [
    { id: 'draft', name: 'Draft', builtin: 'draft', color: '#8a94a6' },
    { id: 'checked', name: 'Checked', builtin: 'checked', color: '#0b6bcb' },
    { id: 'approved', name: 'Approved', builtin: 'approved', color: '#1b9e4b', locks: true }
  ]
}

/** The statuses of a project (the standard ones when it has none). */
export function statusesOf(p: Pick<Project, 'statuses'>): readonly LineStatus[] {
  return p.statuses?.length ? p.statuses : DEFAULTS
}
const DEFAULTS = defaultStatuses()

/** The status of a measurement: its own, or the first one. */
export function statusOf(p: Pick<Project, 'statuses'>, l: Pick<MeasureLine, 'status'>): LineStatus {
  const list = statusesOf(p)
  return (l.status !== undefined && list.find(s => s.id === l.status)) || list[0]
}

/** A standard status keeps its translated name until the user renames it. */
export function statusName(s: LineStatus): string {
  return s.builtin ? t(`lineStatus.${s.builtin}`) : s.name
}

/** Is this measurement frozen by its status (no change, no deletion until the status is changed)? */
export function isLocked(p: Pick<Project, 'statuses'>, l: Pick<MeasureLine, 'status'>): boolean {
  return l.status !== undefined && !!statusOf(p, l).locks
}

/** Whether any measurement has a status other than the first one (the table then shows the column). */
export function usesStatuses(p: Pick<Project, 'statuses' | 'lines'>): boolean {
  const first = statusesOf(p)[0].id
  return p.lines.some(l => l.status !== undefined && l.status !== first)
}
