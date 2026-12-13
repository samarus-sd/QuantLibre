import type { ZoneFilter } from '../core/project'
// UI session state: what is open and selected. Not part of the project file.
import type { GroupKind, Pt } from '../core/model'
import type { Box } from '../core/geometry'
import type { Overlap } from '../core/overlaps'
import type { PickedObject } from '../cad/engine'
import type { DrawingDigest, RevisionDiff } from '../core/revisions'

/** Result of comparing the last two revisions of a drawing (kept for highlighting, not saved). */
export interface RevisionView {
  drawingId: string
  label: string
  prev: DrawingDigest
  next: DrawingDigest
  diff: RevisionDiff
}

/** How the measure and cut-out tools take a figure: point by point, a rectangle by two corners, or an object. */
export type MeasureMode = 'points' | 'rect' | 'object'

/**
 * Which drawings the measurements table shows: the drawing or the sheet on screen (follows it), or a chosen
 * drawing and optionally one of its sheets. Absent — all.
 */
export type SheetFilter = { kind: 'drawing' } | { kind: 'sheet' } | { kind: 'fixed'; drawingId: string; layoutId?: string }

export interface Preview {
  /** Points of the measurement in progress (layout coords). */
  points: Pt[]
  cursor?: Pt
  closed?: boolean
  color?: string
  /** Object under the cursor for object / count tools. */
  hover?: PickedObject
  hoverLabel?: string
  /** Extra outlines to flash (e.g. all instances found by count-same). */
  flash?: Pt[][]
  /** Object snap under the cursor: the point and its kind (marker shape). */
  snap?: { p: Pt; kind: string }
  /** What the figure in progress measures (its live value) and, for a volume, its depth (m). */
  kind?: GroupKind
  depth?: number
  /** The figure cuts out of areas (drawn as a cut, its value is what it takes away). */
  cut?: boolean
  /** Ortho / polar guide from the last point (drawn dashed). */
  guide?: { from: Pt; to: Pt }
  /** The last length taken with the ruler and the sheet it was taken on (shown there until the next one or until
   *  the tool stops). */
  ruler?: { drawingId: string; layoutId: string; points: Pt[] }
  /** Measurements about to be pasted, following the cursor. */
  ghost?: { points: Pt[]; closed: boolean; count?: boolean }[]
}

/** A part of a sheet chosen to work in: measuring and highlighting stay inside it. */
export interface WorkArea {
  drawingId: string
  layoutId: string
  box: Box
}

export interface SessionState {
  drawingId?: string
  layoutId?: string
  activeGroupId?: string
  /** Folder selected in the groups tree: its groups are highlighted, new groups go into it. */
  activeGroupFolderId?: string
  /** Several groups / folders selected in the groups tree: their groups (table and highlight). */
  multiGroupIds?: string[]
  /** Folder selected in the drawings tree: new drawings go into it. */
  drawingFolderId?: string
  selectedLineIds: string[]
  mode: MeasureMode
  tool: string
  /** Zone filter for totals: categoryId → zoneId. */
  zoneFilter: ZoneFilter
  /** Points of a measurement being dragged on the drawing (not saved yet); `cutout` — of that cut-out of it. */
  editPoints?: { lineId: string; points: Pt[]; cutout?: number }
  /** The scale region whose frame is edited on the drawing; `points` — while a corner is dragged (not saved yet). */
  editRegion?: { id: string; points?: Pt[] }
  preview: Preview
  cursor?: Pt
  busy?: string
  /** Nesting level for picking blocks: 0 = innermost block under the cursor, 1 = its parent, ... */
  blockUp: number
  /** Object snap while picking points (F3). */
  snapOn: boolean
  revisionView?: RevisionView
  /** Highlight the changes of the last revision on the drawing. */
  showChanges?: boolean
  /** An older revision is shown (read only): its id. */
  viewingRevisionId?: string
  /** Measurements table: all, or only those needing review. */
  lineFilter?: 'all' | 'review'
  /** Measurements table: only the measurements of these check statuses (absent or empty — all). */
  statusFilter?: string[]
  /** Overlay of the previous revision on the drawing, in colour (the drawing id it was made for). */
  overlayRevision?: string
  /** Measurements table and zone totals: only the measurements of these drawings / sheets. */
  sheetFilter?: SheetFilter
  /** Ortho (F8): the next point is straight across or along from the last one. */
  ortho?: boolean
  /** Polar (F10): the direction from the last point goes in steps of `polarStep` degrees. */
  polar?: boolean
  polarStep?: number
  /** Working area of a sheet (this session). */
  workArea?: WorkArea
  /** Monochrome drawing (measurements keep their colours). */
  monochrome?: boolean
  /** "All such blocks": only references in the same state (the same anonymous block) of a dynamic block. */
  countExact?: boolean
  /** Overlapping areas found by "Check overlaps": highlighted on their sheets. */
  overlaps?: Overlap[]
}

type L = (s: SessionState) => void

export class Session {
  state: SessionState = { selectedLineIds: [], mode: 'points', tool: 'idle', zoneFilter: {}, preview: { points: [] }, blockUp: 0, snapOn: true }
  private listeners = new Set<L>()

  set(patch: Partial<SessionState>): void {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach(fn => fn(this.state))
  }

  setPreview(patch: Partial<Preview>): void {
    this.set({ preview: { ...this.state.preview, ...patch } })
  }

  clearPreview(): void {
    this.set({ preview: { points: [] } })
  }

  subscribe(fn: L): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
}
