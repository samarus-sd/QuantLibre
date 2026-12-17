// Project store: the single owner of the domain state.
// Every change goes through `apply(label, mutate)`: it is recorded for undo/redo and in the history.
// The state is immutable with structural sharing (Immer): a change copies only what it touches, and
// an undo step keeps just the entities it added, removed or changed (core/undoDiff) — not a copy of
// the project, also when the history is saved with the project.
import { produce } from 'immer'
import { applyChanges, type Change, diffState } from './undoDiff'
import { newId, nowIso } from './ids'
import {
  type BoqLink,
  type BoqTemplate,
  type CountMarker,
  type DimensionGroup,
  type GroupFormula,
  type Variable,
  type WorkbookRow,
  type DrawingRef,
  type Folder,
  type FolderTree,
  GROUP_COLORS,
  type GroupKind,
  type GroupTotal,
  isAreaKind,
  isCounted,
  isPending,
  type LineStatus,
  MAX_LINE_STATUSES,
  type LineOrigin,
  type MeasureLine,
  type Release,
  type Revision,
  type SavedView,
  type Project,
  type Pt,
  type ScaleCheck,
  type ScaleRegion,
  SCHEMA_VERSION,
  type SheetScale,
  type ZoneCategory
} from './model'
import { type Box, polygonArea, polylineLength, sameOutline } from './geometry'
import { cutShape, overlapsWithArea, type Shape, shapeArea, unionShapes } from './polygons'
import { cutoutsTake, isDim, lineShapes, netAreaRaw, normDim } from './derived'
import { type Clip, moveClip } from './clipboard'
import type { Template, TemplateGroup } from './templates'
import { readPrintTemplate, STANDARD_TEMPLATE_ID } from './printTemplate'
import type { PrintTemplate } from './model'
import { toProjectUnits } from './units'
import { t } from '../i18n'
import { drawingTitle, groupName, scaleRegionName } from './names'
import { lineMetresPerUnit, linesNotToScale, type RegionChoice, regionFor, regionMetresPerUnit, regionsOf, rescaleLines, sheetMetresPerUnit } from './scaleRegions'
import { renumberPath } from './revisions'
import { defaultStatuses, isLocked, statusesOf, statusName, statusOf } from './lineStatus'
import { evalManual, normalizeManual } from './manualInput'
import { factorOf, isMultiplier, normMultiplier, quantityOf } from './multiplier'
import type { Rounding } from './units'
import { ensureFolderPath, MAX_FOLDER_DEPTH, splitFolderPath, subtreeIds, wouldCycle } from './tree'
import { childrenOf, cleanDescription, firstLine, MAX_ROW_DEPTH, MAX_ROWS, normalizeRows, rowDepth, rowsFromGroups, rowSubtree } from './workbook'
import { checkSyntax, FORMULA_MAX, type FormulaError, isVariableName } from './formula'

/** New project; without a name it gets the default name, shown in the UI language. */
export function emptyProject(name?: string): Project {
  const now = nowIso()
  return {
    schema: SCHEMA_VERSION,
    id: newId(),
    name: name ?? t('project.defaultName'),
    autoName: name === undefined ? true : undefined,
    createdAt: now,
    updatedAt: now,
    drawings: [],
    drawingFolders: [],
    scales: [],
    scaleRegions: [],
    groups: [],
    groupFolders: [],
    lines: [],
    zoneCategories: [
      { id: newId(), name: t('zone.floor'), builtin: 'floor', zones: [] },
      { id: newId(), name: t('zone.room'), builtin: 'room', zones: [] }
    ],
    currentZones: {},
    statuses: defaultStatuses(),
    history: []
  }
}

type Listener = (p: Project) => void

/** A change the store refuses; its message says why (the app shows it instead of an error). */
export class RefusedError extends Error {}
/** A change refused because the project is open for editing in another tab (this one only shows it). */
export class ReadOnlyError extends RefusedError {}
/** A change refused because it would change or delete measurements whose status locks them. */
export class LockedError extends RefusedError {}

/** Longest author name kept with a measurement. */
export const AUTHOR_MAX = 100

const MAX_UNDO = 200
/** Notes are cut to this length (the limit a project file is read with). */
const MAX_NOTE = 500

/** Why measurements cannot be merged (see `ProjectStore.mergeAreas`). */
export type MergeRefusal = 'few' | 'kind' | 'group' | 'sheet' | 'review' | 'props' | 'regions' | 'apart' | 'failed'
const MAX_HISTORY = 2000
/** Parts of the project that are not undone: the action log and the change time. */
const NOT_UNDONE = new Set(['history', 'updatedAt', 'rev'])

/** One undoable step: what it changed in the project (applied forwards to redo, backwards to undo). */
export interface UndoStep {
  /** Stable id: the step is saved as its own record. */
  id: string
  label: string
  changes: Change[]
}

/**
 * Undo / redo history saved next to the project. It is valid only for the exact project state it was
 * saved with (`rev`); otherwise it is dropped.
 */
export interface UndoLog {
  projectId: string
  /** `Project.rev` the history was saved with. */
  rev: number
  undo: UndoStep[]
  redo: UndoStep[]
}

export class ProjectStore {
  private _p: Project
  private undoStack: UndoStep[] = []
  private redoStack: UndoStep[] = []
  private listeners = new Set<Listener>()
  /** Inside batch(): changes are collected into one undo step. */
  private batching = false
  /**
   * The project is edited in another tab: this one only shows it. Recorded changes, batches, undo and redo
   * are refused (`ReadOnlyError`); unrecorded view state (the current zone) still changes in memory.
   */
  readOnly = false
  /** Name of the person working here (browser setting): kept with the measurements they make and change. */
  author = ''

  constructor(p: Project = emptyProject()) {
    this._p = p
  }

  get project(): Readonly<Project> {
    return this._p
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit(): void {
    for (const fn of this.listeners) fn(this._p)
  }

  /**
   * Replace the whole project (open / import). The undo history is restored when `log` belongs to
   * exactly this project state, otherwise it starts empty.
   */
  load(p: Project, log?: UndoLog): void {
    this._p = p
    const valid = !!log && log.projectId === p.id && log.rev === (p.rev ?? 0) && Array.isArray(log.undo) && Array.isArray(log.redo) && [...log.undo, ...log.redo].every(e => Array.isArray(e?.changes))
    // steps saved before they had ids get one (the next save writes them as records)
    const withId = (e: UndoStep) => (e.id ? e : { ...e, id: newId() })
    this.undoStack = valid ? log!.undo.slice(-MAX_UNDO).map(withId) : []
    this.redoStack = valid ? log!.redo.slice(-MAX_UNDO).map(withId) : []
    this.emit()
  }

  /** The undo / redo history to save with the project. */
  undoLog(): UndoLog {
    return { projectId: this._p.id, rev: this._p.rev ?? 0, undo: [...this.undoStack], redo: [...this.redoStack] }
  }

  /**
   * Apply a change. `mutate` works on a draft; on exception nothing changes. A recorded change gets an
   * undo step (its patches) and a line in the project history; a change that alters nothing is ignored.
   */
  apply(label: string, mutate: (draft: Project) => void, record = true): void {
    if (record && this.readOnly) throw new ReadOnlyError(t('err.readOnly'))
    const next = this.stampLines(this._p, produce(this._p, (d: Project) => void mutate(d)))
    refuseLocked(this._p, next)
    if (this.batching) {
      this._p = next
      return
    }
    const changes = diffState(this._p, next, NOT_UNDONE)
    if (!changes.length) return
    this._p = this.stamp(next, record ? label : undefined)
    if (record) {
      this.undoStack.push({ id: newId(), label, changes })
      if (this.undoStack.length > MAX_UNDO) this.undoStack.shift()
      this.redoStack = []
    }
    this.emit()
  }

  /**
   * Several commands as one undoable step with one line in the history (bulk delete, bulk move).
   * On exception the project is left as it was.
   */
  batch(label: string, fn: () => void): void {
    if (this.batching) return fn()
    if (this.readOnly) throw new ReadOnlyError(t('err.readOnly'))
    const start = this._p
    this.batching = true
    try {
      fn()
    } catch (e) {
      this._p = start
      throw e
    } finally {
      this.batching = false
    }
    const changes = diffState(start, this._p, NOT_UNDONE)
    if (!changes.length) return
    this._p = this.stamp(this._p, label)
    this.undoStack.push({ id: newId(), label, changes })
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift()
    this.redoStack = []
    this.emit()
  }

  /**
   * What commands would make of the project, without changing it: no undo step, no history, no listeners.
   * Throws what the commands throw. Used to show what a change will do before asking the user.
   */
  simulate(run: () => void): Project {
    const start = this._p
    const wasBatching = this.batching
    this.batching = true
    try {
      run()
      return this._p
    } finally {
      this._p = start
      this.batching = wasBatching
    }
  }

  /**
   * Measurements a change made or edited carry who and when: a new one its author (the createdAt it has), an
   * edited one `updatedAt` / `updatedBy` (`editedByUser`: what the user changes on a measurement, not what
   * follows by itself — a value recalculated by a scale, a new revision, renumbered objects). Part of the
   * change, so undo brings back the earlier marks.
   */
  private stampLines(prev: Project, next: Project): Project {
    if (prev.lines === next.lines) return next
    const before = new Map(prev.lines.map(l => [l.id, l]))
    const who = this.author.trim().slice(0, AUTHOR_MAX)
    const touched: number[] = []
    next.lines.forEach((l, i) => {
      const old = before.get(l.id)
      if (old ? old !== l && editedByUser(old, l, { before: prev, after: next }) : !!who && !l.author) touched.push(i)
    })
    if (!touched.length) return next
    const now = nowIso()
    return produce(next, d => {
      for (const i of touched) {
        const l = d.lines[i]
        if (!before.has(l.id)) {
          l.author = who
          continue
        }
        l.updatedAt = now
        if (who) l.updatedBy = who
        else delete l.updatedBy
      }
    })
  }

  /** New change time and, for recorded actions, a line in the project history (both outside undo). */
  private stamp(p: Project, action?: string): Project {
    return produce(p, d => {
      d.updatedAt = nowIso()
      d.rev = (d.rev ?? 0) + 1
      if (!action) return
      d.history.push({ at: d.updatedAt, action: clip(action, 500) })
      if (d.history.length > MAX_HISTORY) d.history.splice(0, d.history.length - MAX_HISTORY)
    })
  }

  get canUndo(): boolean {
    return !this.readOnly && this.undoStack.length > 0
  }
  get canRedo(): boolean {
    return !this.readOnly && this.redoStack.length > 0
  }
  get undoLabel(): string | undefined {
    return this.undoStack.at(-1)?.label
  }
  /** Labels of the steps that can be undone, the latest first (for the undo history menu). */
  undoLabels(max = 25): string[] {
    return this.undoStack.slice(-max).reverse().map(e => e.label)
  }
  redoLabels(max = 25): string[] {
    return this.redoStack.slice(-max).reverse().map(e => e.label)
  }
  /** Undo / redo several steps at once (history menu). Returns the number of steps done. */
  undoSteps(n: number): number {
    let i = 0
    while (i < n && this.undo() !== undefined) i++
    return i
  }
  redoSteps(n: number): number {
    let i = 0
    while (i < n && this.redo() !== undefined) i++
    return i
  }

  get redoLabel(): string | undefined {
    return this.redoStack.at(-1)?.label
  }

  undo(): string | undefined {
    if (this.readOnly) return undefined
    const e = this.undoStack.pop()
    if (!e) return
    if (!this.patch(e.changes, 'undo', t('hist.undo', { label: e.label }))) return
    this.redoStack.push(e)
    this.emit()
    return e.label
  }

  redo(): string | undefined {
    if (this.readOnly) return undefined
    const e = this.redoStack.pop()
    if (!e) return
    if (!this.patch(e.changes, 'redo', t('hist.redo', { label: e.label }))) return
    this.undoStack.push(e)
    this.emit()
    return e.label
  }

  /** Apply an undo / redo step. A history that no longer fits the project (should not happen) is dropped. */
  private patch(changes: Change[], dir: 'undo' | 'redo', action: string): boolean {
    try {
      this._p = this.stamp(applyChanges(this._p, changes, dir), action)
      return true
    } catch (e) {
      console.error('undo history does not fit the project; cleared', e)
      this.undoStack = []
      this.redoStack = []
      this.emit()
      return false
    }
  }

  // ------------------------------------------------------------------ queries

  group(id: string | undefined): DimensionGroup | undefined {
    return id ? this._p.groups.find(g => g.id === id) : undefined
  }

  drawing(id: string | undefined): DrawingRef | undefined {
    return id ? this._p.drawings.find(d => d.id === id) : undefined
  }

  linesOf(groupId: string): MeasureLine[] {
    return this._p.lines.filter(l => l.groupId === groupId)
  }

  scaleOf(drawingId: string, layoutId: string): SheetScale | undefined {
    return this._p.scales.find(s => s.drawingId === drawingId && s.layoutId === layoutId)
  }

  /**
   * Group total with an optional zone filter: the quantities of its measurements (measured value times the
   * multipliers of the measurement, its drawing and sheet). Measurements not accepted after a revision do not count.
   */
  total(groupId: string, zoneFilter: ZoneFilter = {}): number {
    const q = quantityOf(this._p)
    let s = 0
    for (const l of this._p.lines) {
      if (l.groupId !== groupId || !isCounted(l)) continue
      if (!matchesZones(l, zoneFilter)) continue
      s += q(l)
    }
    return s
  }

  /** Measurements of a group not accepted after a revision: how many and their quantity (not in the total). */
  pending(groupId: string, zoneFilter: ZoneFilter = {}): { n: number; value: number } {
    const q = quantityOf(this._p)
    let n = 0
    let value = 0
    for (const l of this._p.lines) {
      if (l.groupId !== groupId || !isPending(l) || !matchesZones(l, zoneFilter)) continue
      n++
      value += q(l)
    }
    return { n, value }
  }

  /** Manual measurements of a group that count in its total (accepted): how many and their quantity. */
  manualTotal(groupId: string, zoneFilter: ZoneFilter = {}): { n: number; value: number } {
    const q = quantityOf(this._p)
    let n = 0
    let value = 0
    for (const l of this._p.lines) {
      if (l.groupId !== groupId || l.method !== 'manual' || !isCounted(l) || !matchesZones(l, zoneFilter)) continue
      n++
      value += q(l)
    }
    return { n, value }
  }

  /** The effective multiplier of a measurement: its own × its drawing's × its sheet's. */
  factor(l: Pick<MeasureLine, 'drawingId' | 'layoutId' | 'multiplier'>): number {
    return factorOf(this._p)(l)
  }

  /** The quantity of a measurement: its measured value × its effective multiplier. */
  quantity(l: Pick<MeasureLine, 'drawingId' | 'layoutId' | 'multiplier' | 'value'>): number {
    return quantityOf(this._p)(l)
  }

  /**
   * A line of a group already holding this object path (duplicate protection for measuring by click). With
   * `outline` — the object is measured a part at a time (a hatch in parts, pieces cut by a clip): only a line
   * whose points are this outline is the same part.
   */
  findLineWithObject(groupId: string, path: string[], outline?: readonly Pt[]): MeasureLine | undefined {
    const key = path.join('/')
    return this._p.lines.find(
      l => l.groupId === groupId && l.objects?.some(o => o.path.join('/') === key) && (!outline || sameOutline(l.points, outline))
    )
  }

  // ------------------------------------------------------------------ commands

  addDrawing(d: Omit<DrawingRef, 'id' | 'addedAt'>): DrawingRef {
    return this.addDrawings([d])[0]
  }

  /**
   * Add drawings in one undoable step. A file already in the project (same content, or the same
   * path in the project folder) is not added again: the existing drawing is returned instead.
   * `subfolder` — put the new drawings into this sub-folder of `folderId` (created if needed).
   */
  addDrawings(items: Omit<DrawingRef, 'id' | 'addedAt'>[], opts: { folderId?: string; subfolder?: string } = {}): DrawingRef[] {
    const out: DrawingRef[] = []
    const fresh: DrawingRef[] = []
    for (const d of items) {
      const existing =
        (d.relPath ? this._p.drawings.find(x => x.relPath === d.relPath) : this.drawingByFileId(d.fileId)) ??
        fresh.find(x => (d.relPath ? x.relPath === d.relPath : !!d.fileId && x.fileId === d.fileId))
      if (existing) {
        out.push(existing)
        continue
      }
      const rec: DrawingRef = { ...d, id: newId(), addedAt: nowIso() }
      fresh.push(rec)
      out.push(rec)
    }
    if (!fresh.length) return out
    const base = opts.folderId && this.folder('drawing', opts.folderId) ? opts.folderId : undefined
    const label = fresh.length === 1 ? t('hist.addDrawing', { name: drawingTitle(fresh[0]) }) : t('hist.addDrawings', { n: fresh.length })
    this.apply(label, p => {
      const folderId = opts.subfolder ? ensureFolderPath(p.drawingFolders, [opts.subfolder], newFolder, base) : base
      for (const rec of fresh) {
        if (rec.folderId === undefined && folderId) rec.folderId = folderId
        p.drawings.push(rec)
      }
    })
    return out
  }

  removeDrawing(id: string): void {
    const d = this.drawing(id)
    if (!d) return
    this.apply(t('hist.removeDrawing', { name: drawingTitle(d) }), p => {
      p.drawings = p.drawings.filter(x => x.id !== id)
      p.lines = p.lines.filter(l => l.drawingId !== id)
      p.scales = p.scales.filter(s => s.drawingId !== id)
      if (p.scaleRegions?.some(r => r.drawingId === id)) p.scaleRegions = p.scaleRegions.filter(r => r.drawingId !== id)
      if (p.views?.some(v => v.drawingId === id)) p.views = p.views.filter(v => v.drawingId !== id)
    })
  }

  /** A drawing with this content (SHA-256) — the same file is never added twice. */
  drawingByFileId(fileId: string): DrawingRef | undefined {
    return fileId ? this._p.drawings.find(d => d.fileId === fileId) : undefined
  }

  /** Drawings with this file name (case-insensitive). */
  drawingsByName(name: string): DrawingRef[] {
    const key = name.toLowerCase()
    return this._p.drawings.filter(d => d.name.toLowerCase() === key)
  }

  /** Short name of a drawing; empty or equal to the file name — no short name. */
  setDrawingTitle(id: string, title: string): void {
    const d = this.drawing(id)
    if (!d) return
    const v = title.trim().slice(0, 200)
    const next = v && v !== d.name ? v : undefined
    if (next === d.title) return
    this.apply(t('hist.drawingTitle', { name: next ?? d.name }), p => {
      const x = p.drawings.find(y => y.id === id)
      if (!x) return
      if (next) x.title = next
      else delete x.title
    })
  }

  /**
   * The file of a drawing was found again (project brought from another computer): use the copy
   * stored in this browser. Only the same content (or a drawing that never had one); returns false for
   * another content — that is a new revision of the drawing (`addRevision`).
   */
  attachCopy(id: string, fileId: string, size: number): boolean {
    const d = this.drawing(id)
    // only the same content: another content is a new revision (addRevision), never a silent swap
    if (!d || (d.fileId && d.fileId !== fileId)) return false
    this.apply(t('hist.attachFile', { name: drawingTitle(d) }), p => {
      const x = p.drawings.find(y => y.id === id)
      if (!x) return
      Object.assign(x, { fileId, size })
      delete x.relPath
      delete x.lastModified
    })
    return true
  }

  // ------------------------------------------------------------------ revisions
  /** Revisions of a drawing, oldest first; a drawing never revised has one (its file). */
  revisionsOf(d: DrawingRef): Revision[] {
    return d.revisions?.length ? d.revisions : [{ id: `${d.id}:A`, label: 'A', fileId: d.fileId, name: d.name, size: d.size, insUnits: d.insUnits, addedAt: d.addedAt }]
  }

  currentRevision(d: DrawingRef): Revision {
    const list = this.revisionsOf(d)
    return list.find(r => r.id === d.currentRevisionId) ?? list[list.length - 1]
  }

  /**
   * A new revision becomes current. Measurements of the drawing move to it: their sheet ids are mapped
   * (sheets matched by name), and every one of them must be accepted again — `pending` when the changes
   * did not touch it, `check` / `invalid` from the comparison. Until then it does not count in the totals.
   * What the measurement was is kept in `origin` (restore, view of the previous revision). One undoable step.
   */
  addRevision(
    drawingId: string,
    file: { fileId: string; name: string; size: number },
    opts: {
      label: string
      note?: string
      summary?: Revision['summary']
      /** Sheet ids of the previous revision → ids in the new one (sheets matched by name). */
      sheetMap?: Record<string, string>
      reviews?: { lineId: string; status: 'ok' | 'check' | 'invalid'; reason?: MeasureLine['reviewReason'] }[]
      /** Objects that got new handles in the new revision: previous path key → new one. */
      renumbered?: Record<string, string>
      /**
       * A new revision of an external reference: measurements of the drawings that show it, touched by its
       * changes. They are flagged (`reviewReason: 'xref'`); the others stay as they are.
       */
      xrefReviews?: { lineId: string; status: 'ok' | 'check' | 'invalid' }[]
    }
  ): Revision | undefined {
    const d = this.drawing(drawingId)
    if (!d) return undefined
    const before = this.drawingTotals(drawingId)
    const rev: Revision = {
      id: newId(),
      label: opts.label.trim().slice(0, 40) || '?',
      fileId: file.fileId,
      name: file.name,
      size: file.size,
      addedAt: nowIso(),
      note: opts.note?.trim().slice(0, 500) || undefined,
      summary: opts.summary,
      before
    }
    const first = this.revisionsOf(d)
    const reviews = new Map((opts.reviews ?? []).map(r => [r.lineId, r]))
    const xrefReviews = new Map((opts.xrefReviews ?? []).map(r => [r.lineId, r.status]))
    const firstStatus = statusesOf(this._p)[0].id
    this.apply(t('hist.newRevision', { name: drawingTitle(d), label: rev.label }), p => {
      const x = p.drawings.find(y => y.id === drawingId)
      if (!x) return
      x.revisions = [...first.map(r => ({ ...r })), rev]
      x.currentRevisionId = rev.id
      Object.assign(x, { fileId: rev.fileId, name: rev.name, size: rev.size })
      delete x.insUnits
      delete x.relPath
      delete x.lastModified
      const map = opts.sheetMap ?? {}
      for (const l of p.lines) {
        if (l.drawingId !== drawingId) {
          const xr = xrefReviews.get(l.id)
          // the reference changed under it: to be checked again, and its check status starts over
          if (!xr || xr === 'ok' || l.review === 'invalid') continue
          l.review = xr
          l.reviewReason = 'xref'
          if (l.status !== undefined && l.status !== firstStatus) delete l.status
          continue
        }
        const r = reviews.get(l.id)
        const origin: LineOrigin = {
          revisionId: l.revisionId ?? first[first.length - 1].id,
          layoutId: l.layoutId,
          layoutName: l.layoutName,
          points: l.points.map(q => ({ ...q })),
          rawValue: l.rawValue,
          value: l.value,
          objects: l.objects?.map(o => ({ ...o, path: [...o.path] }))
        }
        if (l.manual) origin.manual = { ...l.manual }
        if (l.cutouts?.length) {
          origin.cutouts = l.cutouts.map(c => c.map(q => ({ ...q })))
          origin.cutArea = l.cutArea ?? 0
        }
        l.revisionId = rev.id
        if (map[l.layoutId]) l.layoutId = map[l.layoutId]
        if (opts.renumbered && l.objects)
          for (const o of l.objects) {
            const path = renumberPath(o.path, opts.renumbered)
            if (path.join('/') !== o.path.join('/')) o.path = path
          }
        l.review = r && r.status !== 'ok' ? r.status : 'pending'
        if (r?.reason && r.status !== 'ok') l.reviewReason = r.reason
        else delete l.reviewReason
        // a measurement the changes touched is checked again from the start: its approval was for the old drawing
        if (l.review !== 'pending' && l.status !== undefined) delete l.status
        origin.review = l.review
        if (l.reviewReason) origin.reviewReason = l.reviewReason
        l.origin = origin
      }
      // sheet scales, scale regions and saved views follow their sheets
      for (const sc of p.scales) if (sc.drawingId === drawingId && map[sc.layoutId]) sc.layoutId = map[sc.layoutId]
      for (const r of p.scaleRegions ?? []) {
        if (r.drawingId !== drawingId) continue
        if (map[r.layoutId]) r.layoutId = map[r.layoutId]
        if (r.modelLayoutId && map[r.modelLayoutId]) r.modelLayoutId = map[r.modelLayoutId]
      }
      if (x.viewportSheets) x.viewportSheets = x.viewportSheets.map(id => map[id] ?? id)
      if (x.sheetMultipliers) x.sheetMultipliers = Object.fromEntries(Object.entries(x.sheetMultipliers).map(([id, m]) => [map[id] ?? id, m]))
      for (const v of p.views ?? []) if (v.drawingId === drawingId && map[v.layoutId]) v.layoutId = map[v.layoutId]
    })
    return rev
  }

  /** The measurements were checked: accepted, they count in the totals again. */
  acceptLines(ids: string[]): number {
    const set = new Set(ids)
    const n = this._p.lines.filter(l => set.has(l.id) && l.review).length
    if (!n) return 0
    this.apply(t('hist.acceptLines', { n }), p => {
      for (const l of p.lines)
        if (set.has(l.id)) {
          delete l.review
          delete l.reviewReason
        }
    })
    return n
  }

  /** Measurements not touched by the changes (`pending`), of one drawing or all: accept them. */
  acceptUntouched(drawingId?: string): number {
    return this.acceptLines(this._p.lines.filter(l => l.review === 'pending' && (!drawingId || l.drawingId === drawingId)).map(l => l.id))
  }

  /** Measurements whose object or sheet is gone (`invalid`), of one drawing or all. */
  invalidLines(drawingId?: string): MeasureLine[] {
    return this._p.lines.filter(l => l.review === 'invalid' && (!drawingId || l.drawingId === drawingId))
  }

  /**
   * Back to the state right after the revision: the measurement as it was before (its points, value and
   * objects) and not accepted. Returns the number restored.
   */
  restoreLines(ids: string[]): number {
    const set = new Set(ids)
    const n = this._p.lines.filter(l => set.has(l.id) && l.origin).length
    if (!n) return 0
    this.apply(t('hist.restoreLines', { n }), p => {
      for (const l of p.lines) {
        const o = l.origin
        if (!set.has(l.id) || !o) continue
        l.points = o.points.map(q => ({ ...q }))
        l.rawValue = o.rawValue
        l.value = o.value
        if (o.objects) l.objects = o.objects.map(x => ({ ...x, path: [...x.path] }))
        if (o.manual) l.manual = { ...o.manual }
        if (o.cutouts?.length) {
          l.cutouts = o.cutouts.map(c => c.map(q => ({ ...q })))
          l.cutArea = o.cutArea ?? 0
        } else {
          delete l.cutouts
          delete l.cutArea
        }
        l.review = o.review ?? 'pending'
        if (o.reviewReason) l.reviewReason = o.reviewReason
        else delete l.reviewReason
      }
      rescaleLines(p, l => set.has(l.id))
    })
    return n
  }

  // ------------------------------------------------------------------ releases
  /** A release of the project: label, note and the group totals now (accepted and not yet accepted). */
  addRelease(label: string, note?: string): Release {
    const rec: Release = {
      id: newId(),
      label: label.trim().slice(0, 60) || '?',
      note: note?.trim().slice(0, 500) || undefined,
      createdAt: nowIso(),
      totals: this.groupTotals()
    }
    this.apply(t('hist.release', { label: rec.label }), p => {
      ;(p.releases ??= []).push(rec)
    })
    return rec
  }

  /** The total of every group now, of all measurements or of those `pick` keeps (accepted and not yet accepted). */
  groupTotals(pick?: (l: MeasureLine) => boolean): GroupTotal[] {
    const q = quantityOf(this._p)
    const sums = new Map<string, { value: number; pending: number; n: number }>()
    for (const l of this._p.lines) {
      if (pick && !pick(l)) continue
      const e = sums.get(l.groupId) ?? { value: 0, pending: 0, n: 0 }
      if (isPending(l)) e.pending += q(l)
      else if (isCounted(l)) e.value += q(l)
      e.n++
      sums.set(l.groupId, e)
    }
    // all groups for the whole project; only the groups measured, for a part of it
    return this._p.groups
      .filter(g => !pick || sums.has(g.id))
      .map(g => ({ groupId: g.id, name: groupName(g), kind: g.kind, value: sums.get(g.id)?.value ?? 0, pending: sums.get(g.id)?.pending ?? 0 }))
  }

  /** The group totals of one drawing's measurements now. */
  drawingTotals(drawingId: string): GroupTotal[] {
    return this.groupTotals(l => l.drawingId === drawingId)
  }

  // ------------------------------------------------------------------ check statuses
  /** Give measurements a check status; returns how many changed. One undo step. */
  setLineStatus(ids: readonly string[], statusId: string): number {
    const list = statusesOf(this._p)
    const st = list.find(s => s.id === statusId)
    if (!st) return 0
    const value = st.id === list[0].id ? undefined : st.id
    const set = new Set(ids)
    const n = this._p.lines.filter(l => set.has(l.id) && l.status !== value).length
    if (!n) return 0
    this.apply(t('hist.lineStatus', { n, status: statusName(st) }), p => {
      if (!p.statuses?.length) p.statuses = defaultStatuses()
      for (const l of p.lines)
        if (set.has(l.id)) {
          if (value === undefined) delete l.status
          else l.status = value
        }
    })
    return n
  }

  /**
   * Leave measurements out of the totals, or count them again: they stay, are shown and exported, only their
   * quantity is not added up. Returns how many changed. One undo step; refused on measurements a status locks.
   */
  setExcluded(ids: readonly string[], excluded: boolean): number {
    const set = new Set(ids)
    const n = this._p.lines.filter(l => set.has(l.id) && !!l.excluded !== excluded).length
    if (!n) return 0
    this.apply(t(excluded ? 'hist.exclude' : 'hist.include', { n }), p => {
      for (const l of p.lines) {
        if (!set.has(l.id) || !!l.excluded === excluded) continue
        if (excluded) l.excluded = true
        else delete l.excluded
      }
    })
    return n
  }

  /**
   * Replace the list of check statuses (names, colours, locks, order). Measurements of a status that is no longer
   * in the list get the first one. The first status cannot lock (every new measurement has it). One undo step.
   */
  setStatuses(next: readonly LineStatus[]): boolean {
    const seen = new Set<string>()
    const list: LineStatus[] = []
    for (const s of next.slice(0, MAX_LINE_STATUSES)) {
      const name = s.name.trim().slice(0, 60)
      if (!name || seen.has(s.id) || !/^#[0-9a-fA-F]{6}$/.test(s.color)) continue
      seen.add(s.id)
      const rec: LineStatus = { id: s.id, name, color: s.color }
      if (s.builtin) rec.builtin = s.builtin
      if (s.locks && list.length) rec.locks = true
      list.push(rec)
    }
    if (!list.length) return false
    const firstId = list[0].id
    // measurements without a stored status have the first one: when another status becomes first, they keep theirs
    const oldFirst = statusesOf(this._p)[0].id
    const keepOld = oldFirst !== firstId && seen.has(oldFirst) ? oldFirst : undefined
    const before = this._p
    // a dropped status gives its measurements the first one (a deliberate change of the list, so allowed for locked ones)
    this.apply(t('hist.statuses'), p => {
      p.statuses = list
      for (const l of p.lines) {
        if (l.status === undefined && keepOld) l.status = keepOld
        if (l.status !== undefined && (l.status === firstId || !seen.has(l.status))) delete l.status
      }
    })
    return this._p !== before
  }

  removeRelease(id: string): void {
    const r = this._p.releases?.find(x => x.id === id)
    if (!r) return
    this.apply(t('hist.removeRelease', { label: r.label }), p => {
      p.releases = (p.releases ?? []).filter(x => x.id !== id)
    })
  }

  /** Find a project DWG / DXF file by name without extension (how xrefs refer to files); PDFs and pictures are not. */
  drawingByBaseName(name: string): DrawingRef | undefined {
    const key = name.toLowerCase()
    return this._p.drawings.find(d => /\.(dwg|dxf)$/i.test(d.name) && d.name.replace(/\.(dwg|dxf)$/i, '').toLowerCase() === key)
  }

  setDrawingUnits(id: string, insUnits: number): void {
    const d = this.drawing(id)
    if (!d || d.insUnits === insUnits) return
    this.apply('INSUNITS', p => {
      const x = p.drawings.find(v => v.id === id)
      if (x) x.insUnits = insUnits
    }, false)
  }

  /** Colour the next new group gets by default. */
  nextGroupColor(): string {
    return GROUP_COLORS[this._p.groups.length % GROUP_COLORS.length]
  }

  /** A new group in one undo step; `style` sets its colour and (count) marker at once. */
  addGroup(kind: GroupKind, name?: string, parentId?: string, style: { color?: string; marker?: CountMarker; height?: number; width?: number } = {}): DimensionGroup {
    const n = this._p.groups.length
    const g: DimensionGroup = {
      id: newId(),
      name: name !== undefined ? clip(name, 200) : t('group.defaultName', { kind: t(`kind.${kind}`), n: n + 1 }),
      autoName: name === undefined ? { n: n + 1 } : undefined,
      kind,
      color: style.color ?? GROUP_COLORS[n % GROUP_COLORS.length],
      parentId: parentId && this._p.groupFolders.some(f => f.id === parentId) ? parentId : undefined,
      createdAt: nowIso()
    }
    if (kind === 'count' && style.marker) g.marker = { ...style.marker }
    const height = checkDim(style.height)
    const width = kind === 'length' ? checkDim(style.width) : undefined
    // a volume is an area times a depth: a volume group always has one (1 m unless given)
    if (height !== undefined || kind === 'volume') g.height = height ?? 1
    if (width !== undefined) g.width = width
    this.apply(t('hist.newGroup', { name: groupName(g) }), p => void p.groups.push(g))
    return g
  }

  setGroupMarker(id: string, marker: CountMarker): void {
    this.apply(t('hist.groupProps'), p => {
      const g = p.groups.find(x => x.id === id)
      if (g) g.marker = { ...marker }
    })
  }

  // ------------------------------------------------------------------ folders (drawings and groups trees)

  folders(tree: FolderTree): readonly Folder[] {
    return tree === 'drawing' ? this._p.drawingFolders : this._p.groupFolders
  }

  folder(tree: FolderTree, id: string | undefined): Folder | undefined {
    return id ? this.folders(tree).find(f => f.id === id) : undefined
  }

  /**
   * New folder. "A\B" creates the sub-folder B in A; existing folders of the same
   * name on the path are reused. Returns the deepest folder.
   */
  addFolder(tree: FolderTree, name: string, parentId?: string): Folder {
    const parts = splitFolderPath(name)
    if (!parts.length) throw new Error(t('err.folderName'))
    const list = (p: Project) => (tree === 'drawing' ? p.drawingFolders : p.groupFolders)
    const parent = parentId && this.folder(tree, parentId) ? parentId : undefined
    let last: string | undefined
    this.apply(t('hist.newFolder', { name: parts.join(' \\ ') }), p => {
      last = ensureFolderPath(list(p), parts, newFolder, parent)
    })
    return this.folder(tree, last)!
  }

  renameFolder(tree: FolderTree, id: string, name: string): void {
    const v = name.trim()
    if (!v) throw new Error(t('err.folderName'))
    this.apply(t('hist.renameFolder', { name: v }), p => {
      const f = (tree === 'drawing' ? p.drawingFolders : p.groupFolders).find(x => x.id === id)
      if (f) f.name = v.slice(0, 200)
    })
  }

  /** Delete a folder; its sub-folders, drawings or groups move to its parent (nothing is lost). */
  removeFolder(tree: FolderTree, id: string): void {
    const f = this.folder(tree, id)
    if (!f) return
    this.apply(t('hist.removeFolder', { name: f.name }), p => {
      const up = f.parentId
      if (tree === 'drawing') {
        p.drawingFolders = p.drawingFolders.filter(x => x.id !== id)
        for (const x of p.drawingFolders) if (x.parentId === id) x.parentId = up
        for (const d of p.drawings) if (d.folderId === id) d.folderId = up
      } else {
        p.groupFolders = p.groupFolders.filter(x => x.id !== id)
        for (const x of p.groupFolders) if (x.parentId === id) x.parentId = up
        for (const g of p.groups) if (g.parentId === id) g.parentId = up
      }
    })
  }

  /**
   * Move folders and items (drawings / groups) into `target` (undefined — the root).
   * A folder is never moved into itself or its own sub-folder. Returns the number moved.
   */
  moveToFolder(tree: FolderTree, refs: { folder?: string; item?: string }[], target: string | undefined): number {
    if (target && !this.folder(tree, target)) return 0
    const folders = this.folders(tree)
    const okFolders = refs
      .map(r => r.folder)
      .filter((id): id is string => !!id && folders.some(f => f.id === id) && !wouldCycle(folders, id, target))
      .filter(id => this.folder(tree, id)!.parentId !== target)
    if (target && depthOf(folders, target) + Math.max(0, ...okFolders.map(id => heightOf(folders, id))) >= MAX_FOLDER_DEPTH) return 0
    const items = new Set(refs.map(r => r.item).filter((id): id is string => !!id))
    let n = okFolders.length
    if (tree === 'drawing') n += this._p.drawings.filter(d => items.has(d.id) && d.folderId !== target).length
    else n += this._p.groups.filter(g => items.has(g.id) && g.parentId !== target).length
    if (!n) return 0
    this.apply(t('hist.move', { n }), p => {
      const fs = tree === 'drawing' ? p.drawingFolders : p.groupFolders
      for (const f of fs) if (okFolders.includes(f.id)) f.parentId = target
      if (tree === 'drawing') {
        for (const d of p.drawings) if (items.has(d.id)) d.folderId = target
      } else for (const g of p.groups) if (items.has(g.id)) g.parentId = target
    })
    return n
  }

  /** Groups inside a folder and all its sub-folders. */
  groupsInFolder(id: string): DimensionGroup[] {
    const ids = subtreeIds(this._p.groupFolders, id)
    return this._p.groups.filter(g => g.parentId && ids.has(g.parentId))
  }

  /**
   * Name, colour, (count) marker, height and width of a group in one undo step; unchanged fields make no step.
   * A height or width of `null` removes it (not for a volume group: its height is its depth). A new height
   * of a volume group computes its measurements again.
   */
  updateGroup(id: string, patch: Partial<Pick<DimensionGroup, 'name' | 'color' | 'marker'>> & { height?: number | null; width?: number | null }): void {
    const cur = this.group(id)
    if (!cur) return
    const name = patch.name !== undefined && patch.name !== groupName(cur) ? clip(patch.name, 200) : undefined
    const color = patch.color !== undefined && patch.color !== cur.color ? patch.color : undefined
    const m = cur.marker
    const marker = patch.marker && cur.kind === 'count' && (patch.marker.shape !== m?.shape || patch.marker.size !== m?.size) ? { ...patch.marker } : undefined
    if (patch.height === null && cur.kind === 'volume') throw new Error(t('err.volumeHeight'))
    const height = patch.height === undefined ? undefined : patch.height === null ? null : checkDim(patch.height)
    const width = patch.width === undefined || cur.kind !== 'length' ? undefined : patch.width === null ? null : checkDim(patch.width)
    const heightChanged = height !== undefined && (height ?? undefined) !== cur.height
    const widthChanged = width !== undefined && (width ?? undefined) !== cur.width
    if (name === undefined && color === undefined && !marker && !heightChanged && !widthChanged) return
    this.apply(t('hist.groupProps'), p => {
      const g = p.groups.find(x => x.id === id)
      if (!g) return
      if (name !== undefined) {
        g.name = name
        delete g.autoName // the user named it
      }
      if (color !== undefined) g.color = color
      if (marker) g.marker = marker
      if (heightChanged) {
        if (height === null) delete g.height
        else g.height = height!
      }
      if (widthChanged) {
        if (width === null) delete g.width
        else g.width = width!
      }
      if (heightChanged && g.kind === 'volume') rescaleLines(p, l => l.groupId === id)
    })
  }

  /**
   * The own height and / or width of measurements (`null` — none: the group's applies). One undo step; the
   * volumes among them are computed again. Returns how many changed. Throws on a value that is not usable.
   */
  setLineDims(ids: readonly string[], patch: { height?: number | null; width?: number | null }): number {
    const height = patch.height === undefined ? undefined : patch.height === null ? null : checkDim(patch.height)
    const width = patch.width === undefined ? undefined : patch.width === null ? null : checkDim(patch.width)
    const set = new Set(ids)
    // only lengths have a width: in a mixed selection the others keep none
    const hasWidth = (l: MeasureLine) => this.group(l.groupId)?.kind === 'length'
    const changing = this._p.lines.filter(
      l => set.has(l.id) && ((height !== undefined && (height ?? undefined) !== l.height) || (width !== undefined && hasWidth(l) && (width ?? undefined) !== l.width))
    )
    if (!changing.length) return 0
    const ok = new Set(changing.map(l => l.id))
    const widthOf = new Set(changing.filter(hasWidth).map(l => l.id))
    this.apply(t('hist.lineDims', { n: changing.length }), p => {
      for (const l of p.lines) {
        if (!ok.has(l.id)) continue
        if (height === null) delete l.height
        else if (height !== undefined) l.height = height
        if (!widthOf.has(l.id)) continue
        if (width === null) delete l.width
        else if (width !== undefined) l.width = width
      }
      rescaleLines(p, l => ok.has(l.id))
    })
    return changing.length
  }

  // ------------------------------------------------------------------ cut-outs
  /**
   * Cut a polygon out of areas (and volumes): every measurement of `ids` it overlaps loses that part — a hole,
   * or a notch over its edge. An area the cut leaves in several pieces becomes one measurement per piece (the
   * largest keeps the measurement, the others are new ones with its group, zones, note, multiplier and
   * height); one cut away entirely is deleted. One undo step.
   */
  cutAreas(ids: readonly string[], cut: readonly Pt[]): { changed: number; split: number; removed: number; ids: string[] } {
    const none = { changed: 0, split: 0, removed: 0, ids: [] as string[] }
    if (cut.length < 3 || !(polygonArea(cut) > 0)) return none
    const set = new Set(ids)
    const plans: { l: MeasureLine; pieces: Shape[] }[] = []
    for (const l of this._p.lines) {
      if (!set.has(l.id) || l.method === 'manual' || l.points.length < 3) continue
      if (!isAreaKind(this.group(l.groupId)?.kind)) continue
      if (!overlapsWithArea(l.points, cut)) continue
      const before = netAreaRaw(l)
      const pieces = cutShape(l.points, [...(l.cutouts ?? []), cut]).filter(s => shapeArea(s) > before * 1e-9)
      const after = pieces.reduce((a, x) => a + shapeArea(x), 0)
      // the cut lies within an earlier cut-out: it takes nothing away
      if (before - after <= Math.max(before, 1e-12) * 1e-9) continue
      plans.push({ l, pieces })
    }
    if (!plans.length) return none
    let split = 0
    let removed = 0
    const outIds: string[] = []
    const now = nowIso()
    const touched = new Set(plans.map(x => x.l.id))
    this.apply(t('hist.cutout', { n: plans.length }), p => {
      for (const { l, pieces } of plans) {
        const i = p.lines.findIndex(x => x.id === l.id)
        if (i < 0) continue
        const x = p.lines[i]
        if (!pieces.length) {
          p.lines.splice(i, 1)
          removed++
          continue
        }
        outIds.push(x.id)
        if (x.review) {
          x.review = 'pending'
          delete x.reviewReason
        }
        if (pieces.length === 1) {
          // the outline stays: the cut is kept as a cut-out of it (the exact outline area is rawValue + cutArea)
          const gross = x.rawValue + (x.cutArea ?? 0)
          const taken = Math.max(0, polygonArea(x.points) - shapeArea(pieces[0]))
          x.cutouts = [...(x.cutouts ?? []), cut.map(q => ({ x: q.x, y: q.y }))]
          x.cutArea = taken
          x.rawValue = Math.max(0, gross - taken)
          continue
        }
        // several pieces: the largest is this measurement, the others new ones next to it
        const sorted = [...pieces].sort((a, b) => shapeArea(b) - shapeArea(a))
        const asPiece = (m: MeasureLine, s: Shape) => {
          m.points = s.outer.map(q => ({ x: q.x, y: q.y }))
          if (s.holes.length) {
            m.cutouts = s.holes.map(hole => hole.map(q => ({ x: q.x, y: q.y })))
            m.cutArea = s.holes.reduce((a, hole) => a + polygonArea(hole), 0)
          } else {
            delete m.cutouts
            delete m.cutArea
          }
          m.rawValue = shapeArea(s)
          if (m.method === 'object') m.method = 'points'
          delete m.objects
        }
        const base = JSON.parse(JSON.stringify(x)) as MeasureLine
        asPiece(x, sorted[0])
        sorted.slice(1).forEach((s, k) => {
          const n: MeasureLine = { ...base, id: newId(), createdAt: now }
          delete n.origin
          delete n.author
          delete n.updatedAt
          delete n.updatedBy
          asPiece(n, s)
          p.lines.splice(i + 1 + k, 0, n)
          touched.add(n.id)
          outIds.push(n.id)
          split++
        })
      }
      rescaleLines(p, l => touched.has(l.id))
    })
    return { changed: plans.length - removed, split, removed, ids: outIds }
  }

  // ------------------------------------------------------------------ copy and paste
  /**
   * Paste copied measurements on a sheet with their base point at `at`. Each goes into its group: the same
   * group in the same project, else a group of the same name and kind, else a new one (with its folders and
   * look). They are measured again by the scale where they land; one landing in a part of the sheet that is
   * not to scale is left out (counted in `skipped`). What was taken from an object becomes "by points" (the
   * object is not there); a count of all such blocks, a count by points. The zones of new measurements apply
   * (on the sheet it was copied from, they keep their own). One undo step.
   */
  pasteClip(clip: Clip, sheet: { drawingId: string; layoutId: string; layoutName: string }, at: Pt): { ids: string[]; skipped: number; groups: number } {
    if (!this.drawing(sheet.drawingId)) throw new Error(t('err.drawingNotFound'))
    const moved = moveClip(clip, at)
    const out = { ids: [] as string[], skipped: 0, groups: 0 }
    const sameProject = clip.projectId === this._p.id
    this.batch(t('hist.paste', { n: moved.length }), () => {
      const groupFor = new Map<string, string>()
      for (const cg of clip.groups) {
        const own = sameProject ? this.group(cg.id) : undefined
        const match = own && own.kind === cg.kind ? own : this._p.groups.find(g => g.kind === cg.kind && groupName(g) === cg.name)
        if (match) {
          groupFor.set(cg.id, match.id)
          continue
        }
        let parent: string | undefined
        if (cg.folder.length) this.apply(t('hist.newFolder', { name: cg.folder.join(' \\ ') }), p => void (parent = ensureFolderPath(p.groupFolders, cg.folder, newFolder)))
        const g = this.addGroup(cg.kind, cg.name, parent, { color: cg.color, marker: cg.marker, height: cg.height, width: cg.width })
        groupFor.set(cg.id, g.id)
        out.groups++
      }
      for (const l of moved) {
        const groupId = groupFor.get(l.groupId)
        const g = this.group(groupId)
        if (!g || !groupId) {
          out.skipped++
          continue
        }
        const method = l.method === 'object' ? 'points' : l.method === 'count-same' ? 'count' : l.method
        if (g.kind !== 'count' && method !== 'manual' && this.scaleFor(sheet.drawingId, sheet.layoutId, l.points).notToScale) {
          out.skipped++
          continue
        }
        const line = this.addLine({
          groupId,
          ...sheet,
          method,
          points: l.points,
          rawValue: method === 'count' ? l.points.length : l.rawValue,
          ...(l.cutouts ? { cutouts: l.cutouts, cutArea: l.cutArea ?? 0 } : {}),
          ...(l.manual ? { manual: { ...l.manual } } : {}),
          ...(l.note ? { note: l.note } : {}),
          ...(l.multiplier !== undefined ? { multiplier: l.multiplier } : {}),
          ...(l.height !== undefined ? { height: l.height } : {}),
          ...(l.width !== undefined ? { width: l.width } : {}),
          ...(l.excluded ? { excluded: true } : {})
        })
        out.ids.push(line.id)
      }
    })
    return out
  }

  /**
   * A copy of a group: its name with "(copy)", kind, colour, marker, height and width, in the same folder;
   * `withLines` — with copies of its measurements (new ids; review state and history are not copied). One undo step.
   */
  duplicateGroup(id: string, withLines: boolean): DimensionGroup | undefined {
    const src = this.group(id)
    if (!src) return undefined
    let copy: DimensionGroup | undefined
    const lines = withLines ? this.linesOf(id) : []
    this.batch(t('hist.duplicateGroup', { name: groupName(src) }), () => {
      copy = this.addGroup(src.kind, clip(t('group.copyName', { name: groupName(src) }), 200), src.parentId, { color: src.color, marker: src.marker, height: src.height, width: src.width })
      if (!lines.length) return
      const now = nowIso()
      const gid = copy.id
      this.apply(t('hist.duplicateGroup', { name: groupName(src) }), p => {
        for (const l of lines) {
          const n = JSON.parse(JSON.stringify(l)) as MeasureLine
          n.id = newId()
          n.groupId = gid
          n.createdAt = now
          delete n.origin
          delete n.review
          delete n.reviewReason
          // a copy is new work: nobody checked or approved it (an approved copy would be frozen at once)
          delete n.status
          delete n.author
          delete n.updatedAt
          delete n.updatedBy
          p.lines.push(n)
        }
      })
    })
    return copy
  }

  // ------------------------------------------------------------------ templates
  /**
   * Add what a template has and the project has not: zone categories (by name) and their zones, groups (by
   * folder path, name and kind) with their folders. Nothing is changed or removed. One undo step.
   */
  /**
   * Which groups of a template would be added: those the project has not got yet (same kind, name and
   * folder path, case ignored); a group listed twice (two templates at once, a repeated CSV row) once.
   */
  newTemplateGroups(groups: Template['groups']): Set<number> {
    const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
    const seen = new Set<string>()
    const res = new Set<number>()
    groups.forEach((tg, i) => {
      const path = tg.folder.map(s => s.trim()).filter(Boolean)
      const key = JSON.stringify([tg.kind, tg.name.trim().toLowerCase(), path.map(s => s.toLowerCase())])
      if (seen.has(key)) return
      seen.add(key)
      if (!this._p.groups.some(g => g.kind === tg.kind && same(groupName(g), tg.name) && samePath(this._p, g.parentId, path))) res.add(i)
    })
    return res
  }

  applyTemplate(tpl: Pick<Template, 'name' | 'groups' | 'zoneCategories'>): { groups: number; categories: number; zones: number } {
    const res = { groups: 0, categories: 0, zones: 0 }
    const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
    const fresh = this.newTemplateGroups(tpl.groups)
    const groupsToAdd = tpl.groups.filter((_, i) => fresh.has(i))
    this.batch(t('hist.template', { name: tpl.name }), () => {
      for (const tc of tpl.zoneCategories) {
        let cat = this._p.zoneCategories.find(c => same(zoneCatName(c), tc.name))
        if (!cat) {
          cat = this.addZoneCategory(tc.name)
          res.categories++
        }
        const cid = cat.id
        const missing = tc.zones.filter(z => !cat!.zones.some(x => same(x.name, z)))
        if (missing.length || (tc.required && !cat.required))
          this.apply(t('hist.template', { name: tpl.name }), p => {
            const c = p.zoneCategories.find(x => x.id === cid)
            if (!c) return
            for (const z of missing) c.zones.push({ id: newId(), name: clip(z.trim(), 100) })
            if (tc.required) c.required = true
          })
        res.zones += missing.length
      }
      for (const tg of groupsToAdd) {
        let parent: string | undefined
        if (tg.folder.length) this.apply(t('hist.template', { name: tpl.name }), p => void (parent = ensureFolderPath(p.groupFolders, tg.folder, newFolder)))
        this.addGroup(tg.kind, tg.name, parent, groupStyle(tg))
        res.groups++
      }
    })
    return res
  }

  /** Take the cut-outs of measurements back: their whole outline counts again. One undo step; returns how many. */
  removeCutouts(ids: readonly string[]): number {
    const set = new Set(ids)
    const lines = this._p.lines.filter(l => set.has(l.id) && l.cutouts?.length)
    if (!lines.length) return 0
    const ok = new Set(lines.map(l => l.id))
    this.apply(t('hist.removeCutouts', { n: lines.length }), p => {
      for (const l of p.lines) {
        if (!ok.has(l.id)) continue
        l.rawValue += l.cutArea ?? 0
        delete l.cutouts
        delete l.cutArea
      }
      rescaleLines(p, l => ok.has(l.id))
    })
    return lines.length
  }

  /**
   * New points of one cut-out of an area (dragged on the drawing), or `null` — that cut-out taken back. The
   * outline stays as it is (also one taken from an object); the value is the outline less the cut-outs again.
   * Refused when the cut-outs would take the whole area (`empty`) or leave it in pieces (`split`: a cut
   * across an area is made with the Cut-out tool, which makes one measurement per piece). One undo step.
   */
  editLineCutout(id: string, index: number, points: Pt[] | null): { line: MeasureLine } | { refused: 'empty' | 'split' | 'nothing' | 'degenerate' | 'bad' } {
    const l = this._p.lines.find(x => x.id === id)
    const g = l && this.group(l.groupId)
    if (!l || !g || !isAreaKind(g.kind) || l.method === 'manual' || !l.cutouts?.[index]) return { refused: 'bad' }
    if (points && (points.length < 3 || !(polygonArea(points) > 0))) return { refused: 'degenerate' }
    const old = l.cutouts[index]
    if (points && points.length === old.length && points.every((q, i) => q.x === old[i].x && q.y === old[i].y)) return { line: l }
    const cuts = l.cutouts.map(c => c.map(q => ({ x: q.x, y: q.y })))
    if (points) cuts[index] = points.map(q => ({ x: q.x, y: q.y }))
    else cuts.splice(index, 1)
    const gross = l.rawValue + (l.cutArea ?? 0)
    const res = cutoutsTake(l.points, cuts)
    if ('refused' in res) return res
    const taken = res.taken
    // a cut-out moved off the area (or into another cut-out) takes nothing: it would only mark the area as cut
    if (points) {
      const rest = cutoutsTake(l.points, cuts.filter((_, k) => k !== index))
      if ('taken' in rest && taken - rest.taken <= polygonArea(l.points) * 1e-9) return { refused: 'nothing' }
    }
    this.apply(t(points ? 'hist.editCutout' : 'hist.removeCutouts', { name: groupName(g), n: 1 }), p => {
      const x = p.lines.find(y => y.id === id)
      if (!x) return
      if (cuts.length) {
        x.cutouts = cuts
        x.cutArea = taken
      } else {
        delete x.cutouts
        delete x.cutArea
      }
      x.rawValue = Math.max(0, gross - taken)
      if (x.review) {
        x.review = 'pending'
        delete x.reviewReason
      }
      rescaleLines(p, y => y.id === id)
    })
    return { line: this._p.lines.find(x => x.id === id)! }
  }

  /**
   * Merge area measurements (or volumes) into one: their union, an overlap counted once. They must be of one
   * group on one sheet, taken on the drawing (not manual), accepted (none waiting for review), with the same
   * multiplier, height, zones and scale region, and touch or overlap so that the union is one piece. The
   * first of them (in project order) becomes the union, by points (holes are kept as its cut-outs), without
   * the state before a revision (`origin`); the others are deleted. One undo step.
   */
  mergeAreas(ids: readonly string[]): { id: string; n: number } | { refused: MergeRefusal } {
    const set = new Set(ids)
    const lines = this._p.lines.filter(l => set.has(l.id))
    if (lines.length < 2) return { refused: 'few' }
    if (lines.some(l => l.method === 'manual' || l.points.length < 3 || !isAreaKind(this.group(l.groupId)?.kind))) return { refused: 'kind' }
    const [first] = lines
    if (lines.some(l => l.groupId !== first.groupId)) return { refused: 'group' }
    if (lines.some(l => l.drawingId !== first.drawingId || l.layoutId !== first.layoutId)) return { refused: 'sheet' }
    if (lines.some(l => l.review)) return { refused: 'review' }
    const zonesKey = (l: MeasureLine) => JSON.stringify(Object.entries(l.zones ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    const same = (l: MeasureLine) => (l.multiplier ?? 1) === (first.multiplier ?? 1) && l.height === first.height && !!l.excluded === !!first.excluded && zonesKey(l) === zonesKey(first)
    if (!lines.every(same)) return { refused: 'props' }
    if (lines.some(l => l.scaleRegionId !== first.scaleRegionId)) return { refused: 'regions' }
    let pieces: Shape[]
    try {
      pieces = unionShapes(lines.map(l => lineShapes(l)))
    } catch {
      return { refused: 'failed' }
    }
    // slivers left by points that nearly (not exactly) meet do not make another piece
    const total = pieces.reduce((a, s) => a + shapeArea(s), 0)
    pieces = pieces.filter(s => shapeArea(s) > total * 1e-9)
    if (pieces.length !== 1) return { refused: pieces.length ? 'apart' : 'failed' }
    const s = pieces[0]
    const drop = new Set(lines.slice(1).map(l => l.id))
    const notes = [...new Set(lines.map(l => l.note?.trim()).filter((x): x is string => !!x))]
    this.apply(t('hist.mergeAreas', { n: lines.length }), p => {
      const x = p.lines.find(l => l.id === first.id)
      if (!x) return
      x.points = s.outer.map(q => ({ x: q.x, y: q.y }))
      if (s.holes.length) {
        x.cutouts = s.holes.map(hole => hole.map(q => ({ x: q.x, y: q.y })))
        x.cutArea = s.holes.reduce((a, hole) => a + polygonArea(hole), 0)
      } else {
        delete x.cutouts
        delete x.cutArea
      }
      x.rawValue = shapeArea(s)
      x.method = 'points'
      delete x.objects
      // what the first area was before a revision is not what the union was: "restore" would bring back the
      // first one alone and lose the others, so the union has no earlier state (undo takes the merge back)
      delete x.origin
      if (notes.length) x.note = notes.join(' · ').slice(0, MAX_NOTE)
      p.lines = p.lines.filter(l => !drop.has(l.id))
      rescaleLines(p, l => l.id === first.id)
    })
    return { id: first.id, n: lines.length }
  }

  /** Delete a group with its measurements; workbook rows and cost plan rows that took its quantity lose it. */
  removeGroup(id: string): void {
    const g = this.group(id)
    if (!g) return
    this.apply(t('hist.removeGroup', { name: groupName(g) }), p => {
      p.groups = p.groups.filter(x => x.id !== id)
      p.lines = p.lines.filter(l => l.groupId !== id)
      for (const r of p.workbook ?? []) {
        if (!r.groupIds?.includes(id)) continue
        r.groupIds = r.groupIds.filter(x => x !== id)
        if (!r.groupIds.length) delete r.groupIds
      }
      for (const b of p.boqs ?? []) if (b.links.some(k => k.groupId === id)) b.links = b.links.filter(k => k.groupId !== id)
    })
  }

  /** Workbook rows that take the quantity of a group (to warn before it is deleted). */
  rowsOfGroup(id: string): WorkbookRow[] {
    return (this._p.workbook ?? []).filter(r => r.groupIds?.includes(id))
  }

  /** Add a line. `rawValue` is in drawing units; the value is computed by the sheet scale. */
  addLine(
    line: Omit<MeasureLine, 'id' | 'createdAt' | 'value' | 'zones'> & { zones?: Record<string, string> },
    label?: string
  ): MeasureLine {
    const g = this.group(line.groupId)
    if (!g) throw new Error(t('err.groupNotFound'))
    // the drawing may have been removed while the measurement was taken
    if (!line.drawingId || !this.drawing(line.drawingId) || !line.layoutId) throw new Error(t('err.drawingNotFound'))
    const sc = g.kind === 'count' || line.method === 'manual' ? undefined : this.scaleFor(line.drawingId, line.layoutId, line.points, line.objects?.[0]?.viewport)
    if (sc?.notToScale) throw new Error(t('err.notToScale', { name: scaleRegionName(sc.region!) }))
    const rec: MeasureLine = {
      ...line,
      id: newId(),
      createdAt: nowIso(),
      zones: { ...(line.zones ?? this._p.currentZones), ...this.lockedZones(line.drawingId) },
      value: line.method === 'manual' ? line.rawValue : toProjectUnits(g.kind, line.rawValue, sc?.mpu ?? 1, g.kind === 'volume' ? (line.height ?? g.height ?? 1) : 1)
    }
    if (sc?.region) rec.scaleRegionId = sc.region.id
    else delete rec.scaleRegionId
    delete rec.takenScale
    if (sc) rec.takenScale = { metresPerUnit: sc.mpu, at: rec.createdAt, ...(sc.region ? { regionId: sc.region.id } : {}) }
    this.apply(label ?? t('hist.measure', { name: groupName(g) }), p => void p.lines.push(rec))
    return rec
  }

  /**
   * A manual measurement: a value or dimensions typed by the user (`core/manualInput.ts`), on a sheet,
   * optionally placed at a point of it. Its value does not depend on any scale. Throws a readable error
   * for an input that gives no value.
   */
  addManualLine(groupId: string, sheet: { drawingId: string; layoutId: string; layoutName: string }, input: string, at?: Pt, note?: string): MeasureLine {
    const g = this.group(groupId)
    if (!g) throw new Error(t('err.groupNotFound'))
    const r = evalManual(input, g.kind)
    if (!r.ok) throw new Error(t(`manual.err.${r.error}`))
    const text = note?.trim() ? clip(note.trim(), 500) : undefined
    return this.addLine(
      { groupId, ...sheet, method: 'manual', points: at ? [{ x: at.x, y: at.y }] : [], rawValue: r.value, manual: { input: normalizeManual(input) }, ...(text ? { note: text } : {}) },
      t('hist.manual', { name: groupName(g) })
    )
  }

  /**
   * New input of a manual measurement (and its note, when given). Like edited points, one flagged after a
   * revision becomes "not accepted": fixed, it waits for Accept. Returns false when nothing changed.
   */
  editManualLine(id: string, input: string, note?: string): boolean {
    const l = this._p.lines.find(x => x.id === id)
    const g = l && this.group(l.groupId)
    if (!l || !g || l.method !== 'manual') return false
    const r = evalManual(input, g.kind)
    if (!r.ok) throw new Error(t(`manual.err.${r.error}`))
    const text = normalizeManual(input)
    const nextNote = note === undefined ? l.note : clip(note.trim(), 500) || undefined
    if (text === l.manual?.input && r.value === l.value && (nextNote ?? '') === (l.note ?? '')) return false
    this.apply(t('hist.editManual', { name: groupName(g) }), p => {
      const x = p.lines.find(y => y.id === id)
      if (!x) return
      x.manual = { input: text }
      x.value = r.value
      x.rawValue = r.value
      if (nextNote) x.note = nextNote
      else delete x.note
      if (x.review) {
        x.review = 'pending'
        delete x.reviewReason
      }
    })
    return true
  }

  /**
   * New points of a measurement (dragged on the drawing). The value is computed again from them; a
   * measurement taken from an object becomes one by points (it no longer follows that object), and one
   * flagged after a revision becomes "not accepted": fixed, it waits for Accept. Count: points only move.
   */
  editLinePoints(id: string, points: Pt[]): MeasureLine | undefined {
    const l = this._p.lines.find(x => x.id === id)
    const g = l && this.group(l.groupId)
    if (!l || !g || l.method === 'manual' || !points.length) return undefined
    if (g.kind === 'count' && points.length !== l.points.length) return undefined
    if (isAreaKind(g.kind) && points.length < 3) return undefined
    if (g.kind === 'length' && points.length < 2) return undefined
    // dragged back to where it was: nothing to do (no undo step, the scale it was taken with stays)
    if (points.length === l.points.length && points.every((q, i) => q.x === l.points[i].x && q.y === l.points[i].y)) return l
    // an area keeps its cut-outs: what they take away from the new outline
    let cutArea: number | undefined
    let raw = isAreaKind(g.kind) ? polygonArea(points) : g.kind === 'length' ? polylineLength(points) : l.rawValue
    if (isAreaKind(g.kind) && l.cutouts?.length) {
      const net = netAreaRaw({ points, cutouts: l.cutouts })
      if (!(net > 0)) return undefined
      cutArea = Math.max(0, raw - net)
      raw = net
    }
    // moved into a part of the sheet that is not to scale: refused
    if (g.kind !== 'count' && this.scaleFor(l.drawingId, l.layoutId, points).notToScale) return undefined
    this.apply(t('hist.editPoints', { name: groupName(g) }), p => {
      const x = p.lines.find(y => y.id === id)
      if (!x) return
      x.points = points.map(q => ({ x: q.x, y: q.y }))
      x.rawValue = raw
      if (cutArea !== undefined) x.cutArea = cutArea
      if (x.method === 'object') x.method = 'points'
      delete x.objects
      if (x.review) {
        x.review = 'pending'
        delete x.reviewReason
      }
      rescaleLines(p, y => y.id === id)
      // measured again: the scale it is taken with is the one of now
      if (g.kind !== 'count') x.takenScale = { metresPerUnit: lineMetresPerUnit(p, x), at: nowIso(), ...(x.scaleRegionId ? { regionId: x.scaleRegionId } : {}) }
    })
    return this._p.lines.find(x => x.id === id)
  }

  /**
   * Move measurements to another group of the same kind (area, length or count). Lines of another
   * kind are left where they are. Returns the number moved.
   */
  moveLines(ids: string[], groupId: string): number {
    const g = this.group(groupId)
    if (!g) return 0
    const set = new Set(ids)
    const moving = this._p.lines.filter(l => set.has(l.id) && l.groupId !== groupId && this.group(l.groupId)?.kind === g.kind)
    if (!moving.length) return 0
    const ok = new Set(moving.map(l => l.id))
    this.apply(t('hist.moveLines', { n: moving.length, name: groupName(g) }), p => {
      for (const l of p.lines) if (ok.has(l.id)) l.groupId = groupId
    })
    return moving.length
  }

  // ------------------------------------------------------------------ saved views
  addView(v: Omit<SavedView, 'id' | 'createdAt'>): SavedView {
    const rec: SavedView = { ...v, id: newId(), createdAt: nowIso() }
    this.apply(t('hist.saveView', { name: v.name }), p => {
      ;(p.views ??= []).push(rec)
    })
    return rec
  }

  renameView(id: string, name: string): void {
    const v = name.trim().slice(0, 200)
    if (!v) return
    this.apply(t('hist.renameView', { name: v }), p => {
      const x = p.views?.find(y => y.id === id)
      if (x) x.name = v
    })
  }

  removeView(id: string): void {
    const x = this._p.views?.find(y => y.id === id)
    if (!x) return
    this.apply(t('hist.removeView', { name: x.name }), p => {
      p.views = (p.views ?? []).filter(y => y.id !== id)
    })
  }

  removeLines(ids: string[]): void {
    if (!ids.length) return
    const set = new Set(ids)
    this.apply(ids.length === 1 ? t('hist.removeLine') : t('hist.removeLines', { n: ids.length }), p => {
      p.lines = p.lines.filter(l => !set.has(l.id))
    })
  }

  /**
   * Set the zone of one category on measurements. Measurements of a drawing that locks this category to
   * another zone are left as they are. Returns how many changed and how many were locked.
   */
  setLineZones(ids: string[], categoryId: string, zoneId: string | undefined): { changed: number; locked: number } {
    const set = new Set(ids)
    let locked = 0
    const ok = new Set<string>()
    for (const l of this._p.lines) {
      if (!set.has(l.id)) continue
      const lock = this.lockedZones(l.drawingId)[categoryId]
      if (lock !== undefined && lock !== zoneId) locked++
      else if (l.zones[categoryId] !== zoneId) ok.add(l.id)
    }
    if (ok.size)
      this.apply(t('hist.zone'), p => {
        for (const l of p.lines) {
          if (!ok.has(l.id)) continue
          if (zoneId) l.zones[categoryId] = zoneId
          else delete l.zones[categoryId]
        }
      })
    return { changed: ok.size, locked }
  }

  /**
   * The multiplier of measurements (undefined or 1 — none). One undo step; returns how many changed.
   * Throws on a value that is not a usable multiplier.
   */
  setLineMultiplier(ids: string[], m: number | undefined): number {
    const v = checkMultiplier(m)
    const set = new Set(ids)
    const changing = this._p.lines.filter(l => set.has(l.id) && (l.multiplier ?? 1) !== (v ?? 1)).map(l => l.id)
    if (!changing.length) return 0
    const ok = new Set(changing)
    this.apply(t('hist.lineMultiplier', { n: changing.length, m: v ?? 1 }), p => {
      for (const l of p.lines) {
        if (!ok.has(l.id)) continue
        if (v === undefined) delete l.multiplier
        else l.multiplier = v
      }
    })
    return changing.length
  }

  /**
   * The multiplier of a drawing as a whole, or of one of its sheets (`layoutId`): every measurement on it
   * counts that many times more. Undefined or 1 — none. One undo step; returns false when nothing changed.
   */
  setDrawingMultiplier(drawingId: string, m: number | undefined, layoutId?: string): boolean {
    const d = this.drawing(drawingId)
    if (!d) return false
    const v = checkMultiplier(m)
    const cur = layoutId === undefined ? d.multiplier : d.sheetMultipliers?.[layoutId]
    if ((cur ?? 1) === (v ?? 1)) return false
    this.apply(t(layoutId === undefined ? 'hist.drawingMultiplier' : 'hist.sheetMultiplier', { name: drawingTitle(d), m: v ?? 1 }), p => {
      const x = p.drawings.find(y => y.id === drawingId)
      if (!x) return
      if (layoutId === undefined) {
        if (v === undefined) delete x.multiplier
        else x.multiplier = v
        return
      }
      const sheets = { ...(x.sheetMultipliers ?? {}) }
      if (v === undefined) delete sheets[layoutId]
      else sheets[layoutId] = v
      if (Object.keys(sheets).length) x.sheetMultipliers = sheets
      else delete x.sheetMultipliers
    })
    return true
  }

  /** How the "rounded" column rounds (a project setting, undoable). */
  setRounding(r: Rounding): void {
    if ((this._p.rounding ?? 'integer') === r) return
    this.apply(t('hist.rounding'), p => {
      if (r === 'integer') delete p.rounding
      else p.rounding = r
    })
  }

  setLineNote(id: string, note: string): void {
    this.apply(t('hist.note'), p => {
      const l = p.lines.find(x => x.id === id)
      if (l) l.note = clip(note, 500)
    })
  }

  /** Metres per unit of a sheet as a whole (outside its scale regions). */
  metresPerUnit(drawingId: string, layoutId: string): number {
    return sheetMetresPerUnit(this._p, drawingId, layoutId)
  }

  /**
   * Set the sheet scale and recompute the measurements of the drawing (exact values from raw): those of
   * the sheet, and those in viewports showing it. Returns how many values changed.
   */
  setScale(drawingId: string, layoutId: string, metresPerUnit: number, source: SheetScale['source']): number {
    if (!(metresPerUnit > 0) || !Number.isFinite(metresPerUnit)) throw new Error(t('err.badScale'))
    let changed = 0
    this.apply(t('hist.scale'), p => {
      const s = p.scales.find(x => x.drawingId === drawingId && x.layoutId === layoutId)
      if (s) Object.assign(s, { metresPerUnit, source })
      else p.scales.push({ drawingId, layoutId, metresPerUnit, source })
      changed = rescaleLines(p, l => l.drawingId === drawingId)
    })
    return changed
  }

  /**
   * A known distance measured with the scale of a region (`regionId`) or of the sheet came out right
   * ("Check scale"): the scale is marked checked while it stays the same. One undo step.
   */
  markScaleChecked(at: { drawingId: string; layoutId: string; regionId?: string }, known: number, measured: number): void {
    if (!(known > 0) || !Number.isFinite(known) || !(measured > 0) || !Number.isFinite(measured)) throw new Error(t('err.badScale'))
    const r = this.scaleRegion(at.regionId)
    if (at.regionId && !r) return
    const mpu = r ? regionMetresPerUnit(this._p, r) : this.metresPerUnit(at.drawingId, at.layoutId)
    if (mpu === undefined) throw new Error(t('err.notToScale', { name: scaleRegionName(r!) }))
    const checked: ScaleCheck = { at: nowIso(), metresPerUnit: mpu, known, measured }
    this.apply(r ? t('hist.regionChecked', { name: scaleRegionName(r) }) : t('hist.sheetChecked'), p => {
      if (r) {
        const x = p.scaleRegions?.find(y => y.id === r.id)
        if (x) x.checked = checked
        return
      }
      const s = p.scales.find(x => x.drawingId === at.drawingId && x.layoutId === at.layoutId)
      // a sheet scale from the drawing units gets a record that only holds the check
      if (s) s.checked = checked
      else p.scales.push({ drawingId: at.drawingId, layoutId: at.layoutId, metresPerUnit: mpu, source: 'insunits', checked })
    })
  }

  // ------------------------------------------------------------------ scale regions
  scaleRegionsOf(drawingId: string, layoutId: string): ScaleRegion[] {
    return regionsOf(this._p, drawingId, layoutId)
  }

  scaleRegion(id: string | undefined): ScaleRegion | undefined {
    return id ? this._p.scaleRegions?.find(r => r.id === id) : undefined
  }

  /** The scale a saved measurement is computed by: its region's, or the sheet's. */
  lineMetresPerUnit(l: Pick<MeasureLine, 'drawingId' | 'layoutId' | 'scaleRegionId'>): number {
    return lineMetresPerUnit(this._p, l)
  }

  /** Metres per unit inside a region (undefined — not to scale). */
  regionMetresPerUnit(r: ScaleRegion): number | undefined {
    return regionMetresPerUnit(this._p, r)
  }

  /**
   * The scale a measurement with these points would be computed by: the region it falls in (`crossing` —
   * its points are not all in that region) or the sheet. `notToScale` — the region has no scale.
   */
  scaleFor(drawingId: string, layoutId: string, points: readonly Pt[], viewportId?: string): RegionChoice & { mpu: number; notToScale: boolean } {
    const c = regionFor(this.scaleRegionsOf(drawingId, layoutId), points, viewportId)
    const rm = c.region ? regionMetresPerUnit(this._p, c.region) : undefined
    return { ...c, mpu: rm ?? this.metresPerUnit(drawingId, layoutId), notToScale: !!c.region?.notToScale }
  }

  /** Lengths and areas that are (or would be) computed by this region. */
  linesInRegion(r: ScaleRegion): MeasureLine[] {
    const regions = this.scaleRegionsOf(r.drawingId, r.layoutId)
    const all = regions.some(x => x.id === r.id) ? regions : [...regions, r]
    return this._p.lines.filter(
      l =>
        l.drawingId === r.drawingId &&
        l.layoutId === r.layoutId &&
        l.method !== 'manual' &&
        this.group(l.groupId)?.kind !== 'count' &&
        regionFor(all, l.points, l.objects?.[0]?.viewport).region?.id === r.id
    )
  }

  /**
   * A new region of a sheet with its own scale, or not to scale. The measurements in it are computed
   * again. One undo step. Not to scale over measurements is refused (they would be left without a scale).
   */
  addScaleRegion(
    drawingId: string,
    layoutId: string,
    polygon: Pt[],
    scale: { metresPerUnit: number; source: 'calibration' | 'manual' } | { notToScale: true },
    name?: string
  ): { region: ScaleRegion; changed: number } {
    if (!this.drawing(drawingId)) throw new Error(t('err.drawingNotFound'))
    if (polygon.length < 3 || !(Math.abs(polygonArea(polygon)) > 0)) throw new Error(t('err.regionEmpty'))
    if ('metresPerUnit' in scale && !(scale.metresPerUnit > 0 && Number.isFinite(scale.metresPerUnit))) throw new Error(t('err.badScale'))
    const r: ScaleRegion = {
      id: newId(),
      drawingId,
      layoutId,
      n: this.nextRegionNumber(drawingId, false),
      polygon: polygon.map(q => ({ x: q.x, y: q.y })),
      source: 'notToScale' in scale ? 'manual' : scale.source,
      createdAt: nowIso()
    }
    const nm = name?.trim().slice(0, 200)
    if (nm) r.name = nm
    if ('notToScale' in scale) r.notToScale = true
    else r.metresPerUnit = scale.metresPerUnit
    if (r.notToScale) {
      const inside = this.linesInRegion(r).length
      if (inside) throw new Error(t('err.notToScaleHasLines', { n: inside }))
    }
    let changed = 0
    this.apply(t('hist.newScaleRegion', { name: scaleRegionName(r) }), p => {
      ;(p.scaleRegions ??= []).push(r)
      changed = rescaleLines(p, l => l.drawingId === drawingId && l.layoutId === layoutId)
    })
    return { region: r, changed }
  }

  /** New scale of a region (it stops following its viewport), or not to scale. Returns how many values changed. */
  setScaleRegionScale(id: string, scale: { metresPerUnit: number; source: 'calibration' | 'manual' } | { notToScale: true }): number {
    const r = this.scaleRegion(id)
    if (!r) return 0
    if ('metresPerUnit' in scale && !(scale.metresPerUnit > 0 && Number.isFinite(scale.metresPerUnit))) throw new Error(t('err.badScale'))
    if ('notToScale' in scale) {
      const inside = this.linesInRegion(r).length
      if (inside) throw new Error(t('err.notToScaleHasLines', { n: inside }))
    }
    let changed = 0
    this.apply(t('hist.scaleRegionScale', { name: scaleRegionName(r) }), p => {
      const x = p.scaleRegions?.find(y => y.id === id)
      if (!x) return
      if ('notToScale' in scale) {
        x.notToScale = true
        x.source = 'manual'
        delete x.metresPerUnit
      } else {
        delete x.notToScale
        x.source = scale.source
        x.metresPerUnit = scale.metresPerUnit
      }
      changed = rescaleLines(p, l => l.drawingId === r.drawingId && l.layoutId === r.layoutId)
    })
    return changed
  }

  /**
   * New outline of a region (its frame edited on the drawing): the measurements of its sheet are computed
   * again. A region made from a viewport follows the viewport and is not edited here. Refused when the new
   * outline would leave measurements in a region that is not to scale. Returns how many values changed.
   */
  setScaleRegionPolygon(id: string, polygon: Pt[]): number {
    const r = this.scaleRegion(id)
    if (!r) return 0
    if (r.source === 'viewport') throw new Error(t('err.regionFollowsViewport'))
    if (polygon.length < 3 || !(Math.abs(polygonArea(polygon)) > 0)) throw new Error(t('err.regionEmpty'))
    if (polygon.length === r.polygon.length && polygon.every((q, i) => q.x === r.polygon[i].x && q.y === r.polygon[i].y)) return 0
    const mutate = (p: Project) => {
      const x = p.scaleRegions?.find(y => y.id === id)
      if (!x) return 0
      x.polygon = polygon.map(q => ({ x: q.x, y: q.y }))
      return rescaleLines(p, l => l.drawingId === r.drawingId && l.layoutId === r.layoutId)
    }
    // refused when any measurement comes into a not-to-scale region (one already there, say from a file,
    // leaving it does not make up for another coming in)
    const before = new Set(linesNotToScale(this._p).map(l => l.id))
    const into = linesNotToScale(produce(this._p, d => void mutate(d))).filter(l => !before.has(l.id)).length
    if (into > 0) throw new Error(t('err.frameIntoNotToScale', { n: into }))
    let changed = 0
    this.apply(t('hist.scaleRegionFrame', { name: scaleRegionName(r) }), p => {
      changed = mutate(p)
    })
    return changed
  }

  renameScaleRegion(id: string, name: string): void {
    const r = this.scaleRegion(id)
    const v = name.trim().slice(0, 200)
    if (!r || v === (r.name ?? '')) return
    this.apply(t('hist.renameScaleRegion', { name: v || scaleRegionName({ ...r, name: undefined }) }), p => {
      const x = p.scaleRegions?.find(y => y.id === id)
      if (!x) return
      if (v) x.name = v
      else delete x.name
    })
  }

  /**
   * Delete a region: its measurements go back to the sheet scale (or another region). Refused when that
   * would leave measurements in a region that is not to scale (a detail region inside one). Returns how
   * many values changed.
   */
  removeScaleRegion(id: string): number {
    const r = this.scaleRegion(id)
    if (!r) return 0
    const mutate = (p: Project) => {
      p.scaleRegions = (p.scaleRegions ?? []).filter(x => x.id !== id)
      return rescaleLines(p, l => l.drawingId === r.drawingId && l.layoutId === r.layoutId)
    }
    const into = linesNotToScale(produce(this._p, d => void mutate(d))).length - linesNotToScale(this._p).length
    if (into > 0) throw new Error(t('err.intoNotToScale', { n: into }))
    let changed = 0
    this.apply(t('hist.removeScaleRegion', { name: scaleRegionName(r) }), p => {
      changed = mutate(p)
    })
    return changed
  }

  /** Lengths and areas lying in a region that is not to scale (their value cannot be right). */
  linesNotToScale(): MeasureLine[] {
    return linesNotToScale(this._p)
  }

  /** Whether the viewports of a paper sheet were already turned into regions. */
  viewportSheetDone(drawingId: string, layoutId: string): boolean {
    return !!this.drawing(drawingId)?.viewportSheets?.includes(layoutId)
  }

  /**
   * Regions from the viewports of a paper sheet, as the open drawing has them. `create` — make regions for
   * viewports that have none (and remember the sheet as done); regions that still follow their viewport
   * take its frame and scale again; a viewport region whose viewport is gone is deleted when nothing is
   * measured in it, otherwise left as it is and reported (`orphans`).
   *
   * `record` — an undoable step (a command). Without it (showing the sheet) the update is quiet only while it
   * changes no value; when values change (a new file with another viewport scale) it is an undoable step
   * all the same (`recorded`), so the user is told and can take it back.
   */
  syncViewportRegions(
    drawingId: string,
    layoutId: string,
    modelLayoutId: string | undefined,
    viewports: readonly { id: string; frame: Box; scale: number; metresPerUnit?: number }[],
    opts: { create: boolean; record: boolean }
  ): { added: number; updated: number; changed: number; removed: number; orphans: ScaleRegion[]; recorded: boolean } {
    const none = { added: 0, updated: 0, changed: 0, removed: 0, orphans: [] as ScaleRegion[], recorded: false }
    const d = this.drawing(drawingId)
    if (!d) return none
    const rect = (b: Box): Pt[] => [
      { x: b.minX, y: b.minY },
      { x: b.maxX, y: b.minY },
      { x: b.maxX, y: b.maxY },
      { x: b.minX, y: b.maxY }
    ]
    const same = (a: readonly Pt[], b: readonly Pt[]) => a.length === b.length && a.every((q, i) => q.x === b[i].x && q.y === b[i].y)
    // a viewport of a PDF page states its own scale (metres per sheet unit) and shows no model sheet
    const stated = (v: { metresPerUnit?: number }) => v.metresPerUnit !== undefined
    const valid = viewports.filter(
      v => (stated(v) ? v.metresPerUnit! > 0 && Number.isFinite(v.metresPerUnit) : v.scale > 0 && Number.isFinite(v.scale) && !!modelLayoutId) && v.frame.maxX > v.frame.minX && v.frame.maxY > v.frame.minY
    )
    const differs = (r: ScaleRegion, v: (typeof valid)[number]) =>
      stated(v) ? r.metresPerUnit !== v.metresPerUnit || r.modelLayoutId !== undefined : v.scale !== r.viewportScale || r.modelLayoutId !== modelLayoutId
    const existing = this.scaleRegionsOf(drawingId, layoutId)
    const toAdd = opts.create ? valid.filter(v => !existing.some(r => r.viewportId === v.id)) : []
    const toUpdate = new Set(
      existing
        .filter(r => {
          if (r.source !== 'viewport') return false
          const v = valid.find(x => x.id === r.viewportId)
          return !!v && (differs(r, v) || !same(r.polygon, rect(v.frame)))
        })
        .map(r => r.id)
    )
    // a region made from a viewport that is gone: deleted when empty, otherwise kept and reported
    const gone = existing.filter(r => r.viewportId && !viewports.some(v => v.id === r.viewportId))
    const toRemove = new Set(gone.filter(r => !this.linesInRegion(r).length).map(r => r.id))
    const orphans = gone.filter(r => !toRemove.has(r.id))
    const markDone = opts.create && !d.viewportSheets?.includes(layoutId)
    if (!toAdd.length && !toUpdate.size && !toRemove.size && !markDone) return { ...none, orphans }
    let n = this.nextRegionNumber(drawingId, true)
    const now = nowIso()
    const fresh: ScaleRegion[] = toAdd.map(v => ({
      id: newId(),
      drawingId,
      layoutId,
      n: n++,
      polygon: rect(v.frame),
      source: 'viewport',
      viewportId: v.id,
      ...(stated(v) ? { metresPerUnit: v.metresPerUnit } : { viewportScale: v.scale, modelLayoutId }),
      createdAt: now
    }))
    const mutate = (p: Project) => {
      const list = (p.scaleRegions ??= []).filter(r => !toRemove.has(r.id))
      p.scaleRegions = list
      list.push(...fresh)
      for (const r of list) {
        if (!toUpdate.has(r.id)) continue
        const v = valid.find(x => x.id === r.viewportId)!
        r.polygon = rect(v.frame)
        if (stated(v)) {
          r.metresPerUnit = v.metresPerUnit
          delete r.viewportScale
          delete r.modelLayoutId
        } else {
          r.viewportScale = v.scale
          r.modelLayoutId = modelLayoutId
          delete r.metresPerUnit
        }
      }
      const x = p.drawings.find(y => y.id === drawingId)
      if (x && markDone) x.viewportSheets = [...(x.viewportSheets ?? []), layoutId]
      return rescaleLines(p, l => l.drawingId === drawingId && l.layoutId === layoutId)
    }
    let changed = 0
    produce(this._p, dr => void (changed = mutate(dr)))
    const recorded = opts.record || changed > 0
    const label = toUpdate.size && changed ? t('hist.viewportRegionsUpdated', { n: changed }) : t('hist.viewportRegions', { n: fresh.length })
    this.apply(label, p => void mutate(p), recorded)
    return { added: fresh.length, updated: toUpdate.size, changed, removed: toRemove.size, orphans, recorded }
  }

  /** Next number for a default region name of a drawing (regions and viewports are numbered apart). */
  private nextRegionNumber(drawingId: string, viewport: boolean): number {
    const list = (this._p.scaleRegions ?? []).filter(r => r.drawingId === drawingId && !!r.viewportId === viewport)
    return Math.max(0, ...list.map(r => r.n)) + 1
  }

  // zones
  addZoneCategory(name: string): ZoneCategory {
    const c: ZoneCategory = { id: newId(), name: clip(name, 100), zones: [] }
    this.apply(t('hist.zoneCategory', { name }), p => void p.zoneCategories.push(c))
    return c
  }

  addZone(categoryId: string, name: string): string {
    const id = newId()
    this.apply(t('hist.newZone', { name }), p => {
      const c = p.zoneCategories.find(x => x.id === categoryId)
      if (!c) throw new Error(t('err.categoryNotFound'))
      c.zones.push({ id, name: clip(name, 100) })
      p.currentZones[categoryId] = id
    })
    return id
  }

  setCurrentZone(categoryId: string, zoneId: string | undefined): void {
    this.apply(
      t('hist.currentZone'),
      p => {
        if (zoneId) p.currentZones[categoryId] = zoneId
        else delete p.currentZones[categoryId]
      },
      false
    )
  }

  /** Zones a drawing locks: categoryId → zoneId. */
  lockedZones(drawingId: string): Record<string, string> {
    const out: Record<string, string> = {}
    const d = this.drawing(drawingId)
    for (const [cat, z] of Object.entries(d?.zones ?? {})) if (z.locked && z.zoneId) out[cat] = z.zoneId
    return out
  }

  /** The zones a new measurement on this drawing gets now: the current ones, the locked ones of the drawing over them. */
  zonesFor(drawingId: string): Record<string, string> {
    return { ...this._p.currentZones, ...this.lockedZones(drawingId) }
  }

  /** Required zone categories a new measurement on this drawing would leave empty. */
  missingRequiredZones(drawingId: string): ZoneCategory[] {
    const z = this.zonesFor(drawingId)
    return this._p.zoneCategories.filter(c => c.required && !z[c.id])
  }

  /** On opening a drawing: the zone bar takes the drawing's zones (not an undoable change). */
  applyDrawingZones(drawingId: string): void {
    const d = this.drawing(drawingId)
    const entries = Object.entries(d?.zones ?? {}).filter(([, z]) => z.zoneId)
    if (!entries.some(([cat, z]) => this._p.currentZones[cat] !== z.zoneId)) return
    this.apply(
      t('hist.currentZone'),
      p => {
        for (const [cat, z] of entries) p.currentZones[cat] = z.zoneId!
      },
      false
    )
  }

  /**
   * The zone of a drawing in a category: the default for its new measurements and, locked, the only one
   * allowed — then its measurements in another zone of this category are moved to it. Returns how many moved.
   */
  setDrawingZone(drawingId: string, categoryId: string, zoneId: string | undefined, locked: boolean): number {
    const d = this.drawing(drawingId)
    if (!d) return 0
    const lock = locked && !!zoneId
    const moving = lock ? this._p.lines.filter(l => l.drawingId === drawingId && l.zones[categoryId] !== zoneId).map(l => l.id) : []
    const cur = d.zones?.[categoryId]
    if (cur?.zoneId === zoneId && !!cur?.locked === lock && !moving.length) return 0
    const ids = new Set(moving)
    this.apply(t('hist.drawingZone', { name: drawingTitle(d) }), p => {
      const x = p.drawings.find(y => y.id === drawingId)
      if (!x) return
      const zones = { ...(x.zones ?? {}) }
      if (zoneId) zones[categoryId] = lock ? { zoneId, locked: true } : { zoneId }
      else delete zones[categoryId]
      if (Object.keys(zones).length) x.zones = zones
      else delete x.zones
      for (const l of p.lines) if (ids.has(l.id)) l.zones[categoryId] = zoneId!
    })
    return moving.length
  }

  renameZone(categoryId: string, zoneId: string, name: string): void {
    const v = name.trim().slice(0, 100)
    if (!v) return
    this.apply(t('hist.renameZone', { name: v }), p => {
      const z = p.zoneCategories.find(c => c.id === categoryId)?.zones.find(x => x.id === zoneId)
      if (z) z.name = v
    })
  }

  /** Delete a zone: its measurements (and drawings) go to another zone of the category, or are left without. */
  removeZone(categoryId: string, zoneId: string, moveTo?: string): void {
    const c = this._p.zoneCategories.find(x => x.id === categoryId)
    const z = c?.zones.find(x => x.id === zoneId)
    if (!c || !z || moveTo === zoneId) return
    const target = moveTo && c.zones.some(x => x.id === moveTo) ? moveTo : undefined
    this.apply(t('hist.removeZone', { name: z.name }), p => {
      const cat = p.zoneCategories.find(x => x.id === categoryId)!
      cat.zones = cat.zones.filter(x => x.id !== zoneId)
      for (const l of p.lines)
        if (l.zones[categoryId] === zoneId) {
          if (target) l.zones[categoryId] = target
          else delete l.zones[categoryId]
        }
      if (p.currentZones[categoryId] === zoneId) {
        if (target) p.currentZones[categoryId] = target
        else delete p.currentZones[categoryId]
      }
      // workbook rows filtered by the zone: by the zone it goes to, or by none of the category
      for (const r of p.workbook ?? []) {
        const f = r.zones?.[categoryId]
        if (!f?.includes(zoneId)) continue
        const next = [...new Set(f.map(z => (z === zoneId ? target : z)).filter((z): z is string => !!z))]
        if (next.length) r.zones![categoryId] = next
        else setRowZones(r, categoryId, undefined)
      }
      for (const d of p.drawings) {
        const dz = d.zones?.[categoryId]
        if (dz?.zoneId !== zoneId) continue
        if (target) d.zones![categoryId] = { ...dz, zoneId: target }
        else {
          const rest = { ...d.zones }
          delete rest[categoryId]
          if (Object.keys(rest).length) d.zones = rest
          else delete d.zones
        }
      }
    })
  }

  renameZoneCategory(categoryId: string, name: string): void {
    const v = name.trim().slice(0, 100)
    if (!v) return
    this.apply(t('hist.renameZoneCategory', { name: v }), p => {
      const c = p.zoneCategories.find(x => x.id === categoryId)
      if (c) {
        c.name = v
        delete c.builtin
      }
    })
  }

  /** Delete a zone category: measurements and drawings lose their zone of it. */
  removeZoneCategory(categoryId: string): void {
    const c = this._p.zoneCategories.find(x => x.id === categoryId)
    if (!c) return
    this.apply(t('hist.removeZoneCategory', { name: c.name }), p => {
      p.zoneCategories = p.zoneCategories.filter(x => x.id !== categoryId)
      for (const l of p.lines) delete l.zones[categoryId]
      delete p.currentZones[categoryId]
      for (const r of p.workbook ?? []) if (r.zones?.[categoryId]) setRowZones(r, categoryId, undefined)
      for (const d of p.drawings) {
        if (!d.zones?.[categoryId]) continue
        const rest = { ...d.zones }
        delete rest[categoryId]
        if (Object.keys(rest).length) d.zones = rest
        else delete d.zones
      }
    })
  }

  setZoneCategoryRequired(categoryId: string, required: boolean): void {
    const c = this._p.zoneCategories.find(x => x.id === categoryId)
    if (!c || !!c.required === required) return
    this.apply(t('hist.zoneRequired', { name: c.name }), p => {
      const x = p.zoneCategories.find(y => y.id === categoryId)
      if (!x) return
      if (required) x.required = true
      else delete x.required
    })
  }

  rename(name: string): void {
    this.apply(t('hist.rename'), p => {
      p.name = clip(name, 200)
      delete p.autoName
    })
  }

  // ------------------------------------------------------------------ workbook (core/workbook.ts computes it)

  workbookRow(id: string | undefined): WorkbookRow | undefined {
    return id ? this._p.workbook?.find(r => r.id === id) : undefined
  }

  /**
   * A new workbook row: after `after` (a sibling of it), as the last sub-line of `parentOf`, or at the end. One
   * undo step. Throws when the workbook is full or too deep.
   */
  addWorkbookRow(init: Partial<Omit<WorkbookRow, 'id'>> = {}, at: { after?: string; parentOf?: string } = {}): WorkbookRow {
    const rows = this._p.workbook ?? []
    if (rows.length >= MAX_ROWS) throw new Error(t('err.workbookFull', { n: MAX_ROWS }))
    const after = at.after ? rows.find(r => r.id === at.after) : undefined
    const parent = at.parentOf ? rows.find(r => r.id === at.parentOf) : after?.parentId ? rows.find(r => r.id === after.parentId) : undefined
    if (parent && rowDepth(rows, parent.id) >= MAX_ROW_DEPTH) throw new Error(t('err.workbookDepth', { n: MAX_ROW_DEPTH }))
    const row: WorkbookRow = cleanRow({ ...init, id: newId(), description: cleanDescription(init.description ?? ''), ...(parent ? { parentId: parent.id } : {}) })
    this.apply(t('hist.workbookAdd'), p => {
      const list = (p.workbook ??= [])
      let i = list.length
      if (after) {
        // after the row and all its sub-lines
        const sub = rowSubtree(list, after.id)
        i = list.findIndex(r => r.id === after.id)
        while (i + 1 < list.length && sub.has(list[i + 1].id)) i++
        i++
      } else if (parent) {
        const sub = rowSubtree(list, parent.id)
        i = list.reduce((last, r, k) => (sub.has(r.id) ? k : last), 0) + 1
      }
      list.splice(i, 0, row)
      p.workbook = normalizeRows(list)
    })
    return row
  }

  /**
   * A row per group (its name, taking its quantity) after `after` with its sub-rows, at the same level, or at the
   * end; one undo step. Unknown and repeated groups are skipped.
   */
  addWorkbookRowsForGroups(groupIds: readonly string[], after?: string): WorkbookRow[] {
    const rows = this._p.workbook ?? []
    const groups = [...new Set(groupIds)].map(id => this._p.groups.find(g => g.id === id)).filter((g): g is DimensionGroup => !!g)
    if (!groups.length) return []
    if (rows.length + groups.length > MAX_ROWS) throw new Error(t('err.workbookFull', { n: MAX_ROWS }))
    const at = after ? rows.find(r => r.id === after) : undefined
    const add = groups.map(g => cleanRow({ id: newId(), description: cleanDescription(groupName(g)), groupIds: [g.id], ...(at?.parentId ? { parentId: at.parentId } : {}) }))
    this.apply(t('hist.workbookAddGroups', { n: add.length }), p => {
      const list = (p.workbook ??= [])
      let i = list.length
      if (at) {
        const sub = rowSubtree(list, at.id)
        i = list.findIndex(r => r.id === at.id)
        while (i + 1 < list.length && sub.has(list[i + 1].id)) i++
        i++
      }
      list.splice(i, 0, ...add)
      p.workbook = normalizeRows(list)
    })
    return add
  }

  /** Change fields of a workbook row (`null` / '' removes an optional one). One undo step; nothing changed — none. */
  updateWorkbookRow(id: string, patch: { code?: string | null; description?: string; unit?: string | null; qty?: string | null; rate?: string | null; note?: string | null; groupIds?: string[] | null; zones?: Record<string, string[]> | null }): void {
    const cur = this.workbookRow(id)
    if (!cur) return
    const next: WorkbookRow = { ...cur }
    const text = (k: 'code' | 'unit' | 'qty' | 'rate' | 'note', v: string | null | undefined, max: number) => {
      if (v === undefined) return
      const s = (v ?? '').trim().slice(0, max)
      if (s) next[k] = s
      else delete next[k]
    }
    text('code', patch.code, 50)
    text('unit', patch.unit, 20)
    text('qty', patch.qty, FORMULA_MAX)
    text('rate', patch.rate, FORMULA_MAX)
    text('note', patch.note, 500)
    if (patch.description !== undefined) next.description = cleanDescription(patch.description)
    if (patch.groupIds !== undefined) {
      const known = new Set(this._p.groups.map(g => g.id))
      const ids = [...new Set(patch.groupIds ?? [])].filter(x => known.has(x))
      if (ids.length) next.groupIds = ids
      else delete next.groupIds
    }
    if (patch.zones !== undefined) {
      const z = cleanZoneFilter(this._p, patch.zones ?? {})
      if (Object.keys(z).length) next.zones = z
      else delete next.zones
    }
    if (JSON.stringify(next) === JSON.stringify(cur)) return
    this.apply(t('hist.workbookEdit', { name: cur.code || firstLine(cur.description) || '…' }), p => {
      const i = p.workbook!.findIndex(r => r.id === id)
      if (i >= 0) p.workbook![i] = next
    })
  }

  /** Delete workbook rows with their sub-lines (one undo step). Returns how many were deleted. */
  removeWorkbookRows(ids: readonly string[]): number {
    const rows = this._p.workbook ?? []
    const gone = new Set<string>()
    for (const id of ids) if (rows.some(r => r.id === id)) for (const x of rowSubtree(rows, id)) gone.add(x)
    if (!gone.size) return 0
    this.apply(t('hist.workbookRemove', { n: gone.size }), p => {
      p.workbook = p.workbook!.filter(r => !gone.has(r.id))
      for (const b of p.boqs ?? []) if (b.links.some(k => k.rowId && gone.has(k.rowId))) b.links = b.links.filter(k => !(k.rowId && gone.has(k.rowId)))
    })
    return gone.size
  }

  /** Move a row (with its sub-lines) above or below its neighbour among its siblings. Returns whether it moved. */
  moveWorkbookRow(id: string, dir: -1 | 1): boolean {
    const rows = this._p.workbook ?? []
    const r = rows.find(x => x.id === id)
    if (!r) return false
    const siblings = childrenOf(rows).get(r.parentId && rows.some(x => x.id === r.parentId) ? r.parentId : '') ?? []
    const i = siblings.findIndex(x => x.id === id)
    const other = siblings[i + dir]
    if (!other) return false
    this.apply(t('hist.workbookMove'), p => {
      const list = p.workbook!
      const a = list.findIndex(x => x.id === id)
      const b = list.findIndex(x => x.id === other.id)
      ;[list[a], list[b]] = [list[b], list[a]]
      p.workbook = normalizeRows(list)
    })
    return true
  }

  /** Make a row a sub-line of the row above it (indent), or a sibling of its parent (outdent). */
  indentWorkbookRow(id: string, dir: 1 | -1): boolean {
    const rows = this._p.workbook ?? []
    const r = rows.find(x => x.id === id)
    if (!r) return false
    if (dir === -1) {
      const parent = r.parentId ? rows.find(x => x.id === r.parentId) : undefined
      if (!parent) return false
      this.apply(t('hist.workbookMove'), p => {
        const list = p.workbook!
        const sub = rowSubtree(list, id)
        const moving = list.filter(x => sub.has(x.id))
        const rest = list.filter(x => !sub.has(x.id))
        // right after the former parent and all its other sub-lines
        const psub = rowSubtree(rest, parent.id)
        const at = rest.reduce((last, x, k) => (psub.has(x.id) ? k : last), 0) + 1
        const me = moving.find(x => x.id === id)!
        if (parent.parentId) me.parentId = parent.parentId
        else delete me.parentId
        rest.splice(at, 0, ...moving)
        p.workbook = normalizeRows(rest)
      })
      return true
    }
    const siblings = childrenOf(rows).get(r.parentId && rows.some(x => x.id === r.parentId) ? r.parentId : '') ?? []
    const prev = siblings[siblings.findIndex(x => x.id === id) - 1]
    if (!prev) return false
    const height = Math.max(...[...rowSubtree(rows, id)].map(x => rowDepth(rows, x))) - rowDepth(rows, id)
    if (rowDepth(rows, prev.id) + 1 + height > MAX_ROW_DEPTH) throw new Error(t('err.workbookDepth', { n: MAX_ROW_DEPTH }))
    this.apply(t('hist.workbookMove'), p => {
      const list = p.workbook!
      const sub = rowSubtree(list, id)
      const moving = list.filter(x => sub.has(x.id))
      const rest = list.filter(x => !sub.has(x.id))
      // the last sub-line of the row above
      const psub = rowSubtree(rest, prev.id)
      const at = rest.reduce((last, x, k) => (psub.has(x.id) ? k : last), 0) + 1
      moving.find(x => x.id === id)!.parentId = prev.id
      rest.splice(at, 0, ...moving)
      p.workbook = normalizeRows(rest)
    })
    return true
  }

  /** Rows for the groups no row takes yet (core/workbook.ts `rowsFromGroups`), as one undo step. Returns them. */
  workbookFromGroups(): WorkbookRow[] {
    const add = rowsFromGroups(this._p as Project, newId)
    if (!add.length) return []
    if ((this._p.workbook?.length ?? 0) + add.length > MAX_ROWS) throw new Error(t('err.workbookFull', { n: MAX_ROWS }))
    this.apply(t('hist.workbookFromGroups', { n: add.length }), p => {
      p.workbook = normalizeRows([...(p.workbook ?? []), ...add])
    })
    return add
  }

  setCurrency(c: string): void {
    const v = c.trim().slice(0, 8)
    if (v === (this._p.currency ?? '')) return
    this.apply(t('hist.currency'), p => {
      if (v) p.currency = v
      else delete p.currency
    })
  }

  // ------------------------------------------------------------------ variables and formulas

  /**
   * Add or change a variable (by id; without one — a new one). The name must be a usable, unused name and the
   * formula must parse; its value (other variables, groups) is checked where it is used. One undo step.
   */
  /** Adds or changes a variable; a note not given (`undefined`) is kept as it was. */
  setVariable(v: { id?: string; name: string; expr: string; unit?: string; note?: string }): Variable {
    const name = v.name.trim()
    if (!isVariableName(name)) throw new Error(t('err.variableName', { name }))
    const others = (this._p.variables ?? []).filter(x => x.id !== v.id)
    if (others.some(x => x.name.toLowerCase() === name.toLowerCase())) throw new Error(t('err.variableTaken', { name }))
    const expr = v.expr.trim()
    const syntax = checkSyntax(expr)
    if (!syntax.ok) throw new Error(t('err.formula', { error: formulaErrorText(syntax.error, syntax.detail) }))
    const cur = v.id ? this._p.variables?.find(x => x.id === v.id) : undefined
    const note = v.note !== undefined ? v.note : cur?.note
    const rec: Variable = { id: v.id ?? newId(), name, expr, ...(v.unit?.trim() ? { unit: v.unit.trim().slice(0, 20) } : {}), ...(note?.trim() ? { note: clip(note.trim(), 500) } : {}) }
    if (cur && JSON.stringify(cur) === JSON.stringify(rec)) return cur
    if (!cur && (this._p.variables?.length ?? 0) >= 1000) throw new Error(t('err.tooManyVariables'))
    this.apply(t(cur ? 'hist.variableEdit' : 'hist.variableAdd', { name }), p => {
      const list = (p.variables ??= [])
      const i = list.findIndex(x => x.id === rec.id)
      if (i >= 0) list[i] = rec
      else list.push(rec)
    })
    return rec
  }

  removeVariable(id: string): void {
    const v = this._p.variables?.find(x => x.id === id)
    if (!v) return
    this.apply(t('hist.variableRemove', { name: v.name }), p => {
      p.variables = p.variables!.filter(x => x.id !== id)
      if (!p.variables.length) delete p.variables
    })
  }

  /** A group's own quantity by a formula (undefined — the measured total). The formula must parse. One undo step. */
  setGroupFormula(id: string, f: GroupFormula | undefined): void {
    const g = this.group(id)
    if (!g) return
    let next: GroupFormula | undefined
    if (f?.expr.trim()) {
      const expr = f.expr.trim()
      const syntax = checkSyntax(expr)
      if (!syntax.ok) throw new Error(t('err.formula', { error: formulaErrorText(syntax.error, syntax.detail) }))
      next = { expr, ...(f.unit?.trim() ? { unit: f.unit.trim().slice(0, 20) } : {}) }
    }
    if (JSON.stringify(next) === JSON.stringify(g.formula)) return
    this.apply(t('hist.groupFormula', { name: groupName(g) }), p => {
      const x = p.groups.find(y => y.id === id)
      if (!x) return
      if (next) x.formula = next
      else delete x.formula
    })
  }

  // ------------------------------------------------------------------ cost plans from Excel

  addBoq(b: Omit<BoqTemplate, 'id' | 'addedAt' | 'links'> & { links?: BoqLink[] }): BoqTemplate {
    const rec: BoqTemplate = { ...b, id: newId(), addedAt: nowIso(), links: b.links ?? [] }
    this.apply(t('hist.boqAdd', { name: b.name }), p => void (p.boqs ??= []).push(rec))
    return rec
  }

  /** Change the sheet, columns or file of a cost plan (one undo step). */
  updateBoq(id: string, patch: Partial<Pick<BoqTemplate, 'sheet' | 'codeCol' | 'descCol' | 'qtyCol' | 'rateCol' | 'fileId' | 'name' | 'size'>>): void {
    const cur = this._p.boqs?.find(b => b.id === id)
    if (!cur) return
    const next: BoqTemplate = { ...cur }
    for (const [k, v] of Object.entries(patch) as [keyof typeof patch, string | number | undefined][]) {
      if (v === undefined || v === '') delete (next as unknown as Record<string, unknown>)[k]
      else (next as unknown as Record<string, unknown>)[k] = v
    }
    if (!next.qtyCol) return
    if (JSON.stringify(next) === JSON.stringify(cur)) return
    // other sheet: its rows are other rows
    if (next.sheet !== cur.sheet) next.links = []
    this.apply(t('hist.boqEdit', { name: cur.name }), p => {
      const i = p.boqs!.findIndex(b => b.id === id)
      if (i >= 0) p.boqs![i] = next
    })
  }

  /** Where the quantity of spreadsheet rows comes from (undefined — nowhere). One undo step for all of them. */
  setBoqLinks(id: string, links: { row: number; rowId?: string; groupId?: string }[]): number {
    const cur = this._p.boqs?.find(b => b.id === id)
    if (!cur) return 0
    const rows = new Set((this._p.workbook ?? []).map(r => r.id))
    const groups = new Set(this._p.groups.map(g => g.id))
    const byRow = new Map(cur.links.map(k => [k.row, k]))
    let n = 0
    for (const k of links) {
      if (!Number.isInteger(k.row) || k.row < 1) continue
      const link: BoqLink | undefined = k.rowId && rows.has(k.rowId) ? { row: k.row, rowId: k.rowId } : k.groupId && groups.has(k.groupId) ? { row: k.row, groupId: k.groupId } : undefined
      const old = byRow.get(k.row)
      if (JSON.stringify(old) === JSON.stringify(link)) continue
      if (link) byRow.set(k.row, link)
      else byRow.delete(k.row)
      n++
    }
    if (!n) return 0
    this.apply(t('hist.boqLinks', { name: cur.name }), p => {
      const b = p.boqs!.find(x => x.id === id)
      if (b) b.links = [...byRow.values()].sort((a, c) => a.row - c.row)
    })
    return n
  }

  removeBoq(id: string): void {
    const cur = this._p.boqs?.find(b => b.id === id)
    if (!cur) return
    this.apply(t('hist.boqRemove', { name: cur.name }), p => {
      p.boqs = p.boqs!.filter(b => b.id !== id)
      if (!p.boqs.length) delete p.boqs
    })
  }

  // ------------------------------------------------------------------ print templates
  /**
   * Add a print template, or replace the one with its id (checked and its numbers kept in their limits, as if
   * read from a file). Returns the stored template.
   */
  savePrintTemplate(tpl: PrintTemplate): PrintTemplate {
    const rec = readPrintTemplate(JSON.parse(JSON.stringify(tpl)), 'printTemplate', (path, what) => {
      throw new Error(`${path}: ${what}`)
    })
    if (rec.id === STANDARD_TEMPLATE_ID) throw new Error('printTemplate.id')
    const exists = this._p.printTemplates?.some(x => x.id === rec.id)
    this.apply(t(exists ? 'hist.printTplEdit' : 'hist.printTplAdd', { name: rec.name }), p => {
      const list = (p.printTemplates ??= [])
      const i = list.findIndex(x => x.id === rec.id)
      if (i >= 0) list[i] = rec
      else list.push(rec)
    })
    return rec
  }

  removePrintTemplate(id: string): void {
    const cur = this._p.printTemplates?.find(x => x.id === id)
    if (!cur) return
    this.apply(t('hist.printTplRemove', { name: cur.name }), p => {
      p.printTemplates = p.printTemplates!.filter(x => x.id !== id)
      if (!p.printTemplates.length) delete p.printTemplates
    })
  }
}

/** A row's own zone filter of a category (undefined — none). */
function setRowZones(r: WorkbookRow, categoryId: string, zones: string[] | undefined): void {
  const rest = { ...r.zones }
  if (zones?.length) rest[categoryId] = zones
  else delete rest[categoryId]
  if (Object.keys(rest).length) r.zones = rest
  else delete r.zones
}

/** A zone filter of known categories and zones only (NO_ZONE kept). */
export function cleanZoneFilter(p: Pick<Project, 'zoneCategories'>, f: Record<string, readonly string[]>): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const c of p.zoneCategories) {
    const ids = new Set([...c.zones.map(z => z.id), NO_ZONE])
    const list = [...new Set(f[c.id] ?? [])].filter(z => ids.has(z))
    if (list.length) out[c.id] = list
  }
  return out
}

/** A workbook row without empty optional fields. */
function cleanRow(r: WorkbookRow): WorkbookRow {
  const out = { ...r }
  for (const k of ['code', 'unit', 'qty', 'rate', 'note'] as const) {
    const v = out[k]?.trim()
    if (v) out[k] = v.slice(0, k === 'qty' || k === 'rate' ? FORMULA_MAX : k === 'code' ? 50 : k === 'unit' ? 20 : 500)
    else delete out[k]
  }
  if (!out.groupIds?.length) delete out.groupIds
  if (!out.zones || !Object.keys(out.zones).length) delete out.zones
  return out
}

/** A formula error as the user reads it. */
export function formulaErrorText(error: FormulaError, detail?: string): string {
  return t(`formula.err.${error}`, { detail: detail ?? '' }).trim()
}

/**
 * A change may not delete or edit (`editedByUser`) a measurement whose status locks it, unless the same change gives
 * it another status. Throws `LockedError` saying how many are concerned.
 */
function refuseLocked(prev: Project, next: Project): void {
  // a sheet's scale or a drawing's multiplier changes the quantity without touching the measurement's own fields
  if (prev.lines === next.lines && prev.drawings === next.drawings) return
  const after = new Map(next.lines.map(l => [l.id, l]))
  const qtyBefore = quantityOf(prev)
  const qtyAfter = quantityOf(next)
  let n = 0
  for (const old of prev.lines) {
    if (!isLocked(prev, old)) continue
    const l = after.get(old.id)
    if (!l) n++
    else if (l.status !== old.status) continue // its status is being changed: no longer frozen
    else if ((l !== old && changesQuantity(old, l)) || !sameQuantity(qtyBefore(old), qtyAfter(l))) n++
  }
  if (n) throw new LockedError(t('err.locked', { n }))
}

/** Equal quantities, up to the noise of computing the same value again. */
function sameQuantity(a: number, b: number): boolean {
  return a === b || Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))
}

/**
 * What a locked status freezes: everything that makes the quantity or where it counts — points, group, method,
 * input, multiplier, cut-outs, height, width, zones. A note may still be written, and a measurement still be
 * accepted after a revision.
 */
function changesQuantity(old: MeasureLine, l: MeasureLine): boolean {
  return (
    old.points !== l.points ||
    old.groupId !== l.groupId ||
    old.method !== l.method ||
    old.manual !== l.manual ||
    old.multiplier !== l.multiplier ||
    old.cutouts !== l.cutouts ||
    old.height !== l.height ||
    old.width !== l.width ||
    old.zones !== l.zones ||
    !!old.excluded !== !!l.excluded
  )
}

/**
 * The user changed this measurement itself: its points (drawn, dragged, restored), group, input, multiplier,
 * note or zones, or accepted it after a revision. A value recalculated by a scale, the status and sheet a
 * new revision gives, renumbered object handles and the scale region found again are not edits.
 * Untouched parts keep their objects (Immer), so they are compared by identity.
 *
 * The status counts by what it means, not how it is stored (`lists` — the projects before and after): a new order
 * of the statuses that stores the old first one on the measurements without one changes nothing, and a status
 * dropped from the list gives its measurements the first one — an edit of the list, not of each measurement.
 */
export function editedByUser(old: MeasureLine, l: MeasureLine, lists?: { before: Pick<Project, 'statuses'>; after: Pick<Project, 'statuses'> }): boolean {
  return (
    // a revision that flags a measurement puts its status back: that is not an edit by the user
    (statusEdited(old, l, lists) && !(l.review && l.review !== old.review)) ||
    old.points !== l.points ||
    old.groupId !== l.groupId ||
    old.method !== l.method ||
    old.manual !== l.manual ||
    old.multiplier !== l.multiplier ||
    old.cutouts !== l.cutouts ||
    old.height !== l.height ||
    old.width !== l.width ||
    old.note !== l.note ||
    old.zones !== l.zones ||
    !!old.excluded !== !!l.excluded ||
    (!!old.review && !l.review)
  )
}

function statusEdited(old: MeasureLine, l: MeasureLine, lists?: { before: Pick<Project, 'statuses'>; after: Pick<Project, 'statuses'> }): boolean {
  if (old.status === l.status) return false
  if (!lists) return true
  const was = statusOf(lists.before, old).id
  return was !== statusOf(lists.after, l).id && statusesOf(lists.after).some(s => s.id === was)
}

/** Colour, marker, height and width of a template group (a missing colour — the next default one). */
function groupStyle(tg: TemplateGroup): { color?: string; marker?: CountMarker; height?: number; width?: number } {
  return { color: tg.color, marker: tg.marker, height: tg.height, width: tg.width }
}

const zoneCatName = (c: ZoneCategory) => (c.builtin ? t(`zone.${c.builtin}`) : c.name)

/** Is the folder of a group (`parentId`) the folder path `names` (case-insensitive; empty — the root)? */
function samePath(p: Project, parentId: string | undefined, names: readonly string[]): boolean {
  const path: string[] = []
  const seen = new Set<string>()
  let cur = parentId
  while (cur && !seen.has(cur) && path.length <= MAX_FOLDER_DEPTH) {
    seen.add(cur)
    const f = p.groupFolders.find(x => x.id === cur)
    if (!f) break
    path.unshift(f.name)
    cur = f.parentId
  }
  return path.length === names.length && path.every((n, i) => n.trim().toLowerCase() === names[i].toLowerCase())
}

/** A height or width to store: undefined for none; throws for one that is not usable. */
function checkDim(v: number | undefined): number | undefined {
  if (v === undefined) return undefined
  const d = normDim(v)
  if (!isDim(d)) throw new Error(t('err.badDim'))
  return d
}

/** A multiplier to store: undefined for none (1); throws for one that is not usable. */
function checkMultiplier(m: number | undefined): number | undefined {
  if (m === undefined) return undefined
  const v = normMultiplier(m)
  if (!isMultiplier(v)) throw new Error(t('err.badMultiplier'))
  return v === 1 ? undefined : v
}

/** User text as stored: within the limits the project validation accepts (core/exchange.ts). */
function clip(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) : s
}

const newFolder = (name: string, parentId: string | undefined): Folder => ({ id: newId(), name, parentId, createdAt: nowIso() })

/** Nesting level of a folder: 1 for a root folder. */
function depthOf(folders: readonly Folder[], id: string): number {
  let d = 0
  let cur = folders.find(f => f.id === id)
  while (cur && d <= MAX_FOLDER_DEPTH) {
    d++
    cur = cur.parentId ? folders.find(f => f.id === cur!.parentId) : undefined
  }
  return d
}

/** Levels of a folder's subtree: 1 for a folder without sub-folders. */
function heightOf(folders: readonly Folder[], id: string, guard = 0): number {
  if (guard > MAX_FOLDER_DEPTH) return guard
  const kids = folders.filter(f => f.parentId === id)
  return 1 + Math.max(0, ...kids.map(k => heightOf(folders, k.id, guard + 1)))
}

/**
 * Zone filter: per category the zones shown (any of them); `NO_ZONE` — measurements without a zone of
 * the category. A category not in the filter, or with an empty list, does not filter.
 */
export type ZoneFilter = Record<string, readonly string[]>
export const NO_ZONE = '-'

export function matchesZones(l: MeasureLine, filter: ZoneFilter): boolean {
  for (const [cat, zones] of Object.entries(filter)) {
    if (!zones?.length) continue
    const z = l.zones[cat]
    if (!zones.includes(z ?? NO_ZONE)) return false
  }
  return true
}


