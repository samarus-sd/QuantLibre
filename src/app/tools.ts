// Measurement tools. A tool is a small async state machine driven by engine.getPoint().
// New tools are added by registering a `Tool` — the rest of the app does not change.
import { clipSegment, dist, isSelfIntersecting, polygonArea, polylineLength } from '../core/geometry'
import { type DimensionGroup, type GroupKind, isAreaKind, type MeasureLine, type ObjectRef, type Pt, type ScaleRegion } from '../core/model'
import { type Clip, moveClip } from '../core/clipboard'
import { lineDepth } from '../core/derived'
import { findRoom } from '../core/room'
import { groupName, scaleRegionName, sheetName } from '../core/names'
import type { ProjectStore } from '../core/project'
import { scaleCheckResult } from '../core/scaleCheck'
import { fmt, fmtFixed, fmtInput, metresPerUnitFromInsUnits, toProjectUnits } from '../core/units'
import type { CadEngine, PickedObject, PointResult, SnapMode } from '../cad/engine'
import { t, tOr } from '../i18n'
import { quantityOf, strokesOf } from './quantity'
import { mpuText } from './scaleText'
import type { Session, SessionState } from './session'

export interface Sheet {
  drawingId: string
  layoutId: string
  layoutName: string
}

export interface ToolContext {
  engine: CadEngine
  store: ProjectStore
  session: Session
  status(msg: string, kind?: 'info' | 'warn' | 'error'): void
  hint(msg: string): void
  /** One value in a window: rows saying what it is for, the field with its unit and a note. Null — cancelled. */
  askValue(o: {
    title: string
    info?: [string, string][]
    label: string
    initial?: string
    unit?: string
    note?: string
    okLabel?: string
    short?: boolean
  }): Promise<string | null>
  /** A question with the facts it rests on as rows. */
  confirmRows(title: string, rows: [string, string][], text: string, okLabel: string, cancelLabel?: string): Promise<boolean>
  /** Value or dimensions of a manual measurement (and its note); null — cancelled. */
  askManual(o: { title: string; kind: GroupKind; group: string; sheet: string; placed: boolean; input?: string; note?: string; okLabel: string }): Promise<{ input: string; note: string } | null>
  confirm(title: string, text: string, okLabel?: string): Promise<boolean>
  /**
   * Run a scale change. When it changes measured values, they are listed first (was → now) and the user
   * confirms. Undefined — not done: cancelled, or refused (the user was told why).
   */
  changeScale<T>(title: string, run: () => T): Promise<T | undefined>
  /** How a scale region is scaled: 1:N, by two points, or not to scale. */
  askRegionScale(title: string, drawingId: string, initialRatio?: number): Promise<RegionScaleChoice | null>
  sheet(): Sheet | null
  /** Enabled object snap modes. */
  snapModes(): readonly SnapMode[]
  /** New or changed areas: tell the user when they overlap others of their group (double counting). */
  overlapsAfter?(lineIds: readonly string[]): void
  /** Room by click: the widest opening (door) closed, metres. */
  roomGap?(): number
  /** Is Shift held down now (a first point clicked with it starts a rectangle)? */
  shiftHeld?(): boolean
}

export type RegionScaleChoice = { kind: 'ratio'; n: number } | { kind: 'calibrate' } | { kind: 'notToScale' }

export interface ToolToken {
  cancelled: boolean
  /** Set by "Finish" (button / Enter / right click): the current figure is completed instead of discarded. */
  finish: boolean
  /** Set by Backspace / Ctrl+Z during a measurement: remove the last point. */
  undoPoint: boolean
}

export interface Tool {
  id: string
  run(ctx: ToolContext, token: ToolToken): Promise<void>
}

export class ToolManager {
  private tools = new Map<string, Tool>()
  private current?: { id: string; token: ToolToken; done: Promise<void> }

  constructor(private ctx: ToolContext) {}

  register(tool: Tool): void {
    this.tools.set(tool.id, tool)
  }

  get activeId(): string {
    return this.current?.id ?? 'idle'
  }

  /** Asked before a tool starts; false — it does not start (the guard tells the user why). */
  guard?: (id: string) => boolean

  async start(id: string): Promise<void> {
    await this.stop()
    const tool = this.tools.get(id)
    if (!tool) return
    if (!this.ctx.engine.isOpen || !this.ctx.sheet()) {
      this.ctx.status(t('status.openFirst'), 'warn')
      return
    }
    if (this.guard && !this.guard(id)) return
    const token: ToolToken = { cancelled: false, finish: false, undoPoint: false }
    const selectedBefore = this.ctx.session.state.selectedLineIds
    toolSelection = undefined
    this.ctx.session.set({ tool: id })
    const done = (async () => {
      try {
        await tool.run(this.ctx, token)
      } catch (e) {
        this.ctx.status(t('status.toolError', { error: (e as Error).message }), 'error')
        console.error(e)
      } finally {
        if (this.current?.token === token) {
          this.current = undefined
          rehover = undefined
          // the tool selects each measurement it makes (to show it while measuring): when that is still
          // the selection, the one from before the tool comes back (a selection made meanwhile stays)
          const s = this.ctx.session.state
          const restore = !!toolSelection && s.selectedLineIds === toolSelection
          const alive = new Set(this.ctx.store.project.lines.map(l => l.id))
          toolSelection = undefined
          this.ctx.session.set({ tool: 'idle', ...(restore ? { selectedLineIds: selectedBefore.filter(x => alive.has(x)) } : {}) })
          this.ctx.session.clearPreview()
          this.ctx.hint('')
        }
      }
    })()
    this.current = { id, token, done }
  }

  async stop(): Promise<void> {
    const c = this.current
    if (!c) return
    c.token.cancelled = true
    this.ctx.engine.cancelInput()
    await c.done
  }

  /** Complete the figure in progress (polyline / polygon). */
  finish(): void {
    if (!this.current) return
    this.current.token.finish = true
    this.ctx.engine.cancelInput()
  }

  /** Remove the last point of the figure in progress. Returns false when there is nothing to remove. */
  undoPoint(): boolean {
    if (!this.current || !this.ctx.session.state.preview.points.length) return false
    this.current.token.undoPoint = true
    this.ctx.engine.cancelInput()
    return true
  }
}

// ------------------------------------------------------------------ helpers

function activeGroup(ctx: ToolContext): DimensionGroup | undefined {
  return ctx.store.group(ctx.session.state.activeGroupId)
}

function objectRef(o: PickedObject): ObjectRef {
  const r: ObjectRef = { path: o.path, type: o.type, layer: o.layer, blockName: o.blockName }
  if (o.viewportId) r.viewport = o.viewportId
  return r
}

/** A measurement about to be made in a part of the sheet that is not to scale: refused, the user is told. */
function refusedNotToScale(ctx: ToolContext, sheet: Sheet, points: readonly Pt[], viewportId?: string): boolean {
  const sc = ctx.store.scaleFor(sheet.drawingId, sheet.layoutId, points, viewportId)
  if (!sc.notToScale) return false
  ctx.status(t('tool.notToScale', { name: scaleRegionName(sc.region!) }), 'warn')
  return true
}

/** After a measurement: which scale region it was computed by; `warn` — it crosses regions. */
function regionNote(ctx: ToolContext, line: MeasureLine, sheet: Sheet, viewportId?: string): { text: string; kind: 'info' | 'warn' } {
  const sc = ctx.store.scaleFor(sheet.drawingId, sheet.layoutId, line.points, viewportId)
  const r = ctx.store.scaleRegion(line.scaleRegionId)
  const text = (r ? t('tool.inRegion', { name: scaleRegionName(r) }) : '') + (sc.crossing ? t('tool.crossesRegions') : '')
  return { text, kind: sc.crossing ? 'warn' : 'info' }
}

/** "polyline, layer A-WALL" / "block “DB-500”" in the UI language. */
export function describe(o: PickedObject): string {
  const type = tOr(`type.${o.type}`, o.type)
  return o.blockName ? t('obj.block', { type, name: o.blockName }) : t('obj.layer', { type, layer: o.layer })
}

const unitOf = (g: DimensionGroup) => t(`unit.${g.kind}`)

/**
 * Our own object snap (the engine's built-in snapping is disabled: it is slow on large xrefs). `base` — the
 * last point of the figure: perpendicular and tangent are measured from it.
 */
function snapOf(ctx: ToolContext, p: Pt, base?: Pt): { p: Pt; kind: string } | null {
  return ctx.session.state.snapOn ? ctx.engine.snapAt(p, ctx.snapModes(), undefined, base) : null
}

/**
 * Ortho: the point straight across or along from `base`; polar: on the nearest ray from `base` in steps of
 * `polarStep` degrees. The point is projected onto that direction (as CAD programs do).
 */
export function constrainDirection(base: Pt, p: Pt, o: { ortho?: boolean; polar?: boolean; polarStep?: number }): Pt {
  const dx = p.x - base.x
  const dy = p.y - base.y
  if (!dx && !dy) return p
  if (o.ortho) return Math.abs(dx) >= Math.abs(dy) ? { x: p.x, y: base.y } : { x: base.x, y: p.y }
  if (!o.polar) return p
  const step = ((o.polarStep && o.polarStep > 0 ? o.polarStep : 15) * Math.PI) / 180
  const a = Math.round(Math.atan2(dy, dx) / step) * step
  const u = { x: Math.cos(a), y: Math.sin(a) }
  const along = dx * u.x + dy * u.y
  return { x: base.x + along * u.x, y: base.y + along * u.y }
}

/** The point to use for a cursor position: an object snap first, else ortho / polar from the base point. */
function resolvePoint(ctx: ToolContext, p: Pt, base?: Pt): { p: Pt; snap?: { p: Pt; kind: string }; guide?: { from: Pt; to: Pt } } {
  const s = snapOf(ctx, p, base)
  if (s) return { p: s.p, snap: s }
  const st = ctx.session.state
  if (base && (st.ortho || st.polar)) {
    const q = constrainDirection(base, p, st)
    return { p: q, guide: { from: base, to: q } }
  }
  return { p }
}

/** Is the point inside the working area of the sheet (when one is set)? */
export function inWorkArea(ctx: Pick<ToolContext, 'session'>, p: Pt): boolean {
  const w = ctx.session.state.workArea
  const s = ctx.session.state
  if (!w || w.drawingId !== s.drawingId || w.layoutId !== s.layoutId) return true
  return p.x >= w.box.minX && p.x <= w.box.maxX && p.y >= w.box.minY && p.y <= w.box.maxY
}

/** Cursor tracking with snapping, at most once per frame. */
function snappingCursor(ctx: ToolContext, base?: Pt) {
  let pending: Pt | undefined
  let scheduled = false
  return (p: Pt) => {
    pending = p
    if (scheduled) return
    scheduled = true
    requestAnimationFrame(() => {
      scheduled = false
      if (!pending || ctx.session.state.tool === 'idle') return
      const r = resolvePoint(ctx, pending, base)
      ctx.session.setPreview({ cursor: r.p, snap: r.snap, guide: r.guide })
    })
  }
}

/**
 * Ask for a point and apply the snap (the engine itself does not snap), ortho and polar from `base`. With
 * `inArea` (points of a measurement) a point outside the working area is refused and asked again; scale
 * points, scale regions and base points may lie anywhere (a scale bar in the title block). A point typed in the
 * coordinate box is exact: no snap, ortho or polar. `ref`: the point typed relative coordinates count from (the
 * last point; `base` by default).
 */
async function getSnappedPoint(ctx: ToolContext, prompt: string, allowDone: boolean, base?: Pt, inArea = false, ref = base): Promise<PointResult> {
  for (;;) {
    const r = await ctx.engine.getPoint({ prompt, allowDone, noSnap: true, onMove: snappingCursor(ctx, base), ref })
    if (r.kind !== 'point') return r
    const p = r.typed ? r.p : resolvePoint(ctx, r.p, base).p
    ctx.session.setPreview({ guide: undefined })
    if (!inArea || inWorkArea(ctx, p)) return { kind: 'point', p, ...(r.typed ? { typed: true, tol: r.tol } : {}) }
    ctx.status(t('tool.outsideWorkArea'), 'warn')
  }
}

/** The selection the running tool set last (see `ToolManager.start`: put back when it stops). */
let toolSelection: string[] | undefined

/** Select what the tool has just made or found (shown while measuring). */
function selectByTool(ctx: ToolContext, patch: Partial<SessionState> & { selectedLineIds: string[] }): void {
  ctx.session.set(patch)
  toolSelection = patch.selectedLineIds
}

let rehover: (() => void) | undefined
let lastHover: Pt | undefined
/** Where Tab was pressed: moving the cursor away starts again from the nearest object. */
let tabAnchor: Pt | undefined

/** Re-run hover picking at the last cursor position (after Tab / Shift+Tab changed the level). */
export function refreshHover(): void {
  tabAnchor = lastHover
  rehover?.()
}

/** Short name of a block for labels: the part after the xref prefix. */
const shortBlock = (name: string) => name.split('|').pop() ?? name

/** " · level 2 of 3" / " · 1 of 4 under the cursor · in “Door”" */
function pickInfo(o: PickedObject): string {
  let s = ''
  if (o.level && o.level.total > 1) s += t('tool.level', { i: o.level.index, n: o.level.total })
  if (o.choice && o.choice.total > 1) s += t('tool.choice', { i: o.choice.index, n: o.choice.total })
  if (o.container) s += t('tool.inBlock', { name: shortBlock(o.container) })
  return s
}

/** Pick options of the current Tab position. */
const pickOpts = (ctx: ToolContext, preferBlock: boolean) => ({ preferBlock, blockUp: ctx.session.state.blockUp, cycle: ctx.session.state.blockUp })

/** Throttled hover picking for object-based tools. */
function hoverPicker(ctx: ToolContext, preferBlock: boolean, label: (o: PickedObject) => string) {
  let pending: Pt | undefined
  let scheduled = false
  const run = () => {
    scheduled = false
    // a frame scheduled before the tool stopped must not bring its highlight back
    if (!pending || ctx.session.state.tool === 'idle') return
    lastHover = pending
    // the cursor moved away from where Tab was pressed: back to the nearest object
    if (ctx.session.state.blockUp && tabAnchor) {
      const a = ctx.engine.worldToScreen(tabAnchor)
      const b = ctx.engine.worldToScreen(pending)
      if (Math.hypot(a.x - b.x, a.y - b.y) > 12) {
        tabAnchor = undefined
        ctx.session.set({ blockUp: 0 })
      }
    }
    const o = ctx.engine.pickAt(pending, pickOpts(ctx, preferBlock))
    ctx.session.setPreview({ hover: o ?? undefined, hoverLabel: o ? label(o) + pickInfo(o) : undefined })
  }
  rehover = () => run()
  return (p: Pt) => {
    pending = p
    if (scheduled) return
    scheduled = true
    requestAnimationFrame(run)
  }
}

// ------------------------------------------------------------------ measure tool

export const measureTool: Tool = {
  id: 'measure',
  async run(ctx, token) {
    while (!token.cancelled) {
      const g = activeGroup(ctx)
      if (!g) {
        ctx.status(t('tool.needGroup'), 'warn')
        return
      }
      const mode = ctx.session.state.mode
      let r: 'continue' | 'exit'
      if (g.kind === 'count') r = await countStep(ctx, token, g)
      else if (mode === 'object') r = await objectStep(ctx, token, g)
      else r = await pointsStep(ctx, token, g)
      if (r === 'exit') return
    }
  }
}

/**
 * Points of a figure clicked one by one (Enter, a right click or a click on the first point of a closed one
 * finishes; Backspace takes the last point back). `exit` — Esc with nothing drawn; `cancel` — Esc during a figure.
 */
async function collectPoints(
  ctx: ToolContext,
  token: ToolToken,
  o: { closed: boolean; min: number; color: string; hint: string; kind?: GroupKind; depth?: number; cut?: boolean; rect?: boolean }
): Promise<Pt[] | 'exit' | 'cancel'> {
  const pts: Pt[] = []
  ctx.session.setPreview({ points: [], closed: o.closed, color: o.color, hover: undefined, kind: o.kind, depth: o.depth, cut: o.cut })
  ctx.hint(o.rect ? t('tool.hint.rect') : o.hint)
  for (;;) {
    const r = await getSnappedPoint(ctx, pts.length ? t('tool.prompt.next') : o.rect ? t('tool.prompt.corner1') : t('tool.prompt.first'), true, pts[pts.length - 1], true)
    if (token.cancelled) return 'exit'
    if (token.undoPoint) {
      // Backspace / Ctrl+Z: drop the last point and keep measuring
      token.undoPoint = false
      pts.pop()
      ctx.session.setPreview({ points: [...pts] })
      continue
    }
    if (r.kind === 'point') {
      // closing click on the first point
      if (o.closed && pts.length >= 3) {
        if (r.typed) {
          if (dist(r.p, pts[0]) <= (r.tol ?? 0)) break
        } else {
          const a = ctx.engine.worldToScreen(r.p)
          const b = ctx.engine.worldToScreen(pts[0])
          if (Math.hypot(a.x - b.x, a.y - b.y) < 10) break
        }
      }
      if (pts.length && dist(r.p, pts[pts.length - 1]) === 0) continue
      // a rectangle: the rectangle mode, or Shift held at the first point
      if (!pts.length && (o.rect || ctx.shiftHeld?.())) {
        const box = await rectCorner(ctx, token, r.p, o.closed)
        if (box === 'exit') return 'exit'
        if (box !== 'back') return box
        ctx.hint(o.rect ? t('tool.hint.rect') : o.hint)
        ctx.session.setPreview({ points: [], cursor: undefined, snap: undefined })
        continue
      }
      pts.push(r.p)
      ctx.session.setPreview({ points: [...pts] })
      continue
    }
    const finishing = r.kind === 'done' || token.finish
    token.finish = false
    if (finishing && pts.length >= o.min) break
    ctx.session.setPreview({ points: [], cursor: undefined, snap: undefined, guide: undefined })
    if (pts.length === 0) return 'exit' // Esc with nothing drawn leaves the tool
    ctx.status(t('tool.cancelled'))
    return 'cancel'
  }
  ctx.session.setPreview({ guide: undefined })
  return pts
}

/** The corners of a rectangle from `a` to `c` (its sides along the axes of the sheet). */
const rectPts = (a: Pt, c: Pt): Pt[] => [a, { x: c.x, y: a.y }, c, { x: a.x, y: c.y }]

/**
 * The opposite corner of a rectangle from its first corner `a`, shown as it follows the cursor (with snap).
 * The figure: an outline (`closed`), or its perimeter as a closed polyline (a length). `back` — Backspace or
 * Esc: the first corner is taken back; `exit` — the tool was stopped.
 */
async function rectCorner(ctx: ToolContext, token: ToolToken, a: Pt, closed: boolean): Promise<Pt[] | 'back' | 'exit'> {
  const figure = (c: Pt) => (closed ? rectPts(a, c) : [...rectPts(a, c), a])
  ctx.hint(t('tool.hint.rectCorner'))
  ctx.session.setPreview({ points: [a], cursor: undefined, snap: undefined, guide: undefined })
  let pending: Pt | undefined
  let scheduled = false
  const onMove = (p: Pt) => {
    pending = p
    if (scheduled) return
    scheduled = true
    requestAnimationFrame(() => {
      scheduled = false
      if (!pending || ctx.session.state.tool === 'idle') return
      const s = snapOf(ctx, pending)
      ctx.session.setPreview({ points: figure(s?.p ?? pending), cursor: undefined, snap: s ?? undefined })
    })
  }
  for (;;) {
    const r = await ctx.engine.getPoint({ prompt: t('tool.prompt.corner2'), allowDone: true, noSnap: true, onMove, ref: a })
    pending = undefined
    if (token.cancelled) return 'exit'
    if (token.undoPoint || r.kind !== 'point') {
      token.undoPoint = false
      token.finish = false
      return 'back'
    }
    const c = r.typed ? r.p : (snapOf(ctx, r.p)?.p ?? r.p)
    if (!inWorkArea(ctx, c)) {
      ctx.status(t('tool.outsideWorkArea'), 'warn')
      continue
    }
    if (c.x === a.x || c.y === a.y) {
      ctx.status(t('tool.rectFlat'), 'warn')
      continue
    }
    ctx.session.setPreview({ points: figure(c), snap: undefined })
    return figure(c)
  }
}

async function pointsStep(ctx: ToolContext, token: ToolToken, g: DimensionGroup): Promise<'continue' | 'exit'> {
  const closed = isAreaKind(g.kind)
  const r = await collectPoints(ctx, token, {
    rect: ctx.session.state.mode === 'rect',
    closed,
    min: closed ? 3 : 2,
    color: g.color,
    hint: closed ? t('tool.hint.area') : t('tool.hint.length'),
    kind: g.kind,
    depth: lineDepth(g, {})
  })
  if (r === 'exit') return 'exit'
  if (r === 'cancel') return 'continue'
  const pts = r
  if (closed && isSelfIntersecting(pts)) ctx.status(t('tool.selfIntersect'), 'warn')
  const sheet = ctx.sheet()!
  if (refusedNotToScale(ctx, sheet, pts)) {
    ctx.session.setPreview({ points: [], cursor: undefined, snap: undefined })
    return 'continue'
  }
  const raw = closed ? polygonArea(pts) : polylineLength(pts)
  const line = ctx.store.addLine({ groupId: g.id, ...sheet, method: 'points', points: pts, rawValue: raw })
  selectByTool(ctx, { selectedLineIds: [line.id] })
  ctx.session.setPreview({ points: [], cursor: undefined, snap: undefined })
  const note = regionNote(ctx, line, sheet)
  ctx.status(t('tool.measured', { kind: t(`kind.${g.kind}`), value: fmt(line.value), unit: unitOf(g), group: groupName(g) }) + note.text, note.kind)
  if (closed) ctx.overlapsAfter?.([line.id])
  return 'continue'
}

async function objectStep(ctx: ToolContext, token: ToolToken, g: DimensionGroup): Promise<'continue' | 'exit'> {
  const sheet = ctx.sheet()!
  ctx.hint(t('tool.hint.object'))
  ctx.session.setPreview({ points: [], color: g.color })
  const areaLike = isAreaKind(g.kind)
  const onMove = hoverPicker(ctx, false, o => {
    const q = quantityOf(o.geometry)
    const v = areaLike ? q.area : q.length
    if (v === undefined) return t(areaLike ? 'tool.hover.noArea' : 'tool.hover.noLength', { obj: describe(o) })
    const sc = ctx.store.scaleFor(sheet.drawingId, sheet.layoutId, q.outline, o.viewportId)
    if (sc.notToScale) return `${describe(o)}: ${t('scaleRegion.notToScale')}`
    return `${describe(o)}: ${fmt(toProjectUnits(g.kind, v, sc.mpu, lineDepth(g, {})))} ${unitOf(g)}`
  })
  // object snap is useless for picking objects and costly on large xrefs
  const r = await ctx.engine.getPoint({ prompt: t('tool.prompt.object'), onMove, noSnap: true })
  if (token.cancelled || r.kind !== 'point') return 'exit'
  if (!inWorkArea(ctx, r.p)) {
    ctx.status(t('tool.outsideWorkArea'), 'warn')
    return 'continue'
  }
  const o = ctx.engine.pickAt(r.p, pickOpts(ctx, false))
  if (!o) {
    ctx.status(t('tool.noObject'), 'warn')
    return 'continue'
  }
  const q = quantityOf(o.geometry)
  const raw = areaLike ? q.area : q.length
  if (raw === undefined || !(raw > 0)) {
    ctx.status(t(areaLike ? 'tool.noQuantity.area' : 'tool.noQuantity.length', { obj: describe(o) }), 'warn')
    return 'continue'
  }
  // one part of an object (a hatch in parts, a piece cut by a clip): the other parts can still be measured
  const dup = ctx.store.findLineWithObject(g.id, o.path, o.partial ? q.outline : undefined)
  if (dup) {
    ctx.status(t('tool.alreadyMeasured'), 'warn')
    selectByTool(ctx, { selectedLineIds: [dup.id] })
    return 'continue'
  }
  if (refusedNotToScale(ctx, sheet, q.outline, o.viewportId)) return 'continue'
  // the holes of a hatch are shown as its cut-outs; the value stays the hatch's own area
  const holes = areaLike && q.holes ? { cutouts: q.holes, cutArea: q.holes.reduce((s, h) => s + polygonArea(h), 0) } : {}
  const line = ctx.store.addLine({ groupId: g.id, ...sheet, method: 'object', points: q.outline, rawValue: raw, objects: [objectRef(o)], ...holes })
  selectByTool(ctx, { selectedLineIds: [line.id] })
  const note = regionNote(ctx, line, sheet, o.viewportId)
  ctx.status(`${describe(o)}: ${fmt(line.value)} ${unitOf(g)} → «${groupName(g)}»${note.text}`, note.kind)
  if (areaLike) ctx.overlapsAfter?.([line.id])
  return 'continue'
}

async function countStep(ctx: ToolContext, token: ToolToken, g: DimensionGroup): Promise<'continue' | 'exit'> {
  const sheet = ctx.sheet()!
  const byObject = ctx.session.state.mode === 'object'
  ctx.hint(byObject ? t('tool.hint.countObject') : t('tool.hint.countPoints'))
  ctx.session.setPreview({ points: [], color: g.color })
  const onMove = byObject ? hoverPicker(ctx, true, o => `${describe(o)}: +1 ${unitOf(g)}`) : undefined
  const r = byObject ? await ctx.engine.getPoint({ prompt: t('tool.prompt.count'), onMove, noSnap: true }) : await getSnappedPoint(ctx, t('tool.prompt.count'), false)
  if (token.cancelled || r.kind !== 'point') return 'exit'
  if (!inWorkArea(ctx, r.p)) {
    ctx.status(t('tool.outsideWorkArea'), 'warn')
    return 'continue'
  }
  if (!byObject) {
    const line = ctx.store.addLine({ groupId: g.id, ...sheet, method: 'count', points: [r.p], rawValue: 1 })
    selectByTool(ctx, { selectedLineIds: [line.id] })
    ctx.status(t('tool.plusOne', { group: groupName(g) }))
    return 'continue'
  }
  const o = ctx.engine.pickAt(r.p, pickOpts(ctx, true))
  if (!o) {
    ctx.status(t('tool.noObjectCount'), 'warn')
    return 'continue'
  }
  const dup = ctx.store.findLineWithObject(g.id, o.path)
  if (dup) {
    const n = ctx.store.linesOf(g.id).findIndex(l => l.id === dup.id) + 1
    ctx.status(t('tool.alreadyCounted', { n }), 'warn')
    selectByTool(ctx, { selectedLineIds: [dup.id] })
    return 'continue'
  }
  const at = o.geometry.kind === 'block' ? o.geometry.insert : r.p
  const line = ctx.store.addLine({ groupId: g.id, ...sheet, method: 'count', points: [at], rawValue: 1, objects: [objectRef(o)] })
  selectByTool(ctx, { selectedLineIds: [line.id] })
  ctx.status(t('tool.objPlusOne', { obj: describe(o), group: groupName(g) }))
  return 'continue'
}

// ------------------------------------------------------------------ manual measurement

/**
 * A value or dimensions typed into the active group: first where it belongs on the sheet (a click, or
 * Enter — no place), then the value. Over and over until Esc or a cancelled window.
 */
export const manualTool: Tool = {
  id: 'manual',
  async run(ctx, token) {
    while (!token.cancelled) {
      const g = activeGroup(ctx)
      if (!g) {
        ctx.status(t('tool.needGroup'), 'warn')
        return
      }
      ctx.hint(t('tool.hint.manual'))
      ctx.session.setPreview({ points: [], closed: false, color: g.color, hover: undefined })
      const r = await getSnappedPoint(ctx, t('tool.prompt.manual'), true, undefined, true)
      if (token.cancelled) return
      const noPlace = r.kind === 'done' || token.finish
      token.finish = false
      if (r.kind !== 'point' && !noPlace) return
      const at = r.kind === 'point' ? r.p : undefined
      ctx.session.setPreview({ points: at ? [at] : [], cursor: undefined, snap: undefined })
      const sheet = ctx.sheet()
      if (!sheet) return
      const answer = await ctx.askManual({ title: t('dlg.manual'), kind: g.kind, group: groupName(g), sheet: sheetName(sheet.layoutName), placed: !!at, okLabel: t('cmd.add') })
      ctx.session.setPreview({ points: [] })
      if (!answer || token.cancelled) return
      const line = ctx.store.addManualLine(g.id, sheet, answer.input, at, answer.note)
      selectByTool(ctx, { selectedLineIds: [line.id] })
      ctx.status(t('tool.manualAdded', { value: fmt(line.value), unit: unitOf(g), group: groupName(g) }))
    }
  }
}

// ------------------------------------------------------------------ count all same blocks

export const countSameTool: Tool = {
  id: 'count-same',
  async run(ctx, token) {
    ctx.hint(t('tool.hint.countSame'))
    while (!token.cancelled) {
      ctx.session.setPreview({ points: [], flash: undefined })
      const onMove = hoverPicker(ctx, true, o => (o.blockName ? t('tool.block', { name: o.blockName }) : t('tool.notBlock', { obj: describe(o) })))
      const r = await ctx.engine.getPoint({ prompt: t('tool.prompt.block'), onMove, noSnap: true })
      if (token.cancelled || r.kind !== 'point') return
      const o = ctx.engine.pickAt(r.p, pickOpts(ctx, true))
      if (!o?.blockName) {
        ctx.status(t('tool.noBlock'), 'warn')
        continue
      }
      // a dynamic block counts all its states, unless "same state only" is on; layers switched off do not count
      const exact = !!ctx.session.state.countExact
      // in a working area: only the occurrences whose insertion point is inside it (counted by the engine:
      // arrays and nested blocks too; the outlines are only for the highlight)
      const w = ctx.session.state.workArea
      const inArea = !!w && w.drawingId === ctx.session.state.drawingId && w.layoutId === ctx.session.state.layoutId
      const res = ctx.engine.countBlocks(o.blockName, o.viaViewport, { exact, ...(inArea ? { within: w.box } : {}) })
      const instances = inArea ? res.instances.filter(i => i.geometry.kind === 'block' && inWorkArea(ctx, i.geometry.insert)) : res.instances
      const count = res.count
      const blockName = res.name ?? o.blockName
      if (!count) {
        ctx.status(t(inArea ? 'tool.blockNoneArea' : 'tool.blockNone', { name: blockName }), 'warn')
        continue
      }
      const sheet = ctx.sheet()
      if (!sheet) return
      const st = ctx.store
      const outlines = instances.map(i => quantityOf(i.geometry).outline)
      // the group named after the block; before whole families were counted, a dynamic block was counted
      // into a group named after one of its states (`*U…`): that one is taken (and renamed) when there is no other
      const covered = new Set(exact ? [blockName] : (res.names ?? [blockName]))
      const autoGroup = (id: string) => {
        const x = st.group(id)
        return x?.kind === 'count' && covered.has(x.name ?? '') ? x : undefined
      }
      const sameBlock = (l: MeasureLine) => {
        const ref = l.objects?.[0]
        return l.method === 'count-same' && l.drawingId === sheet.drawingId && l.layoutId === sheet.layoutId && !!ref?.blockName && covered.has(ref.blockName)
      }
      // a count of the family made before (no "same state" mark) in a group named after one of its states; a
      // "same state only" count there is the user's own and stays
      const oldFamily = (l: MeasureLine) => sameBlock(l) && !exact && !l.objects?.[0]?.exactBlock && !!autoGroup(l.groupId)
      let g = st.project.groups.find(x => x.kind === 'count' && x.name === blockName) ?? st.project.lines.filter(oldFamily).map(l => autoGroup(l.groupId)).find(x => !!x)
      // the previous count on this sheet: any in that group (for a block without states "same state only" counts
      // the same), or an old one of the family in a group named after a state
      const previous = st.project.lines.filter(l => sameBlock(l) && (l.groupId === g?.id || oldFamily(l)))
      let line: MeasureLine | undefined
      const replaced = previous.length
      // the group (when new), the previous count of this block on this sheet and the new one: one step
      st.batch(t('hist.countSame', { name: blockName, n: count }), () => {
        if (!g) g = st.addGroup('count', blockName)
        else if (g.name !== blockName) st.updateGroup(g.id, { name: blockName })
        if (replaced) st.removeLines(previous.map(l => l.id))
        line = st.addLine({
          groupId: g.id,
          ...sheet,
          method: 'count-same',
          points: instances.map(i => (i.geometry.kind === 'block' ? i.geometry.insert : quantityOf(i.geometry).outline[0])),
          rawValue: count,
          objects: [{ path: [], type: 'BlockReference', blockName, ...(exact ? { exactBlock: true } : {}), ...(o.viaViewport && o.viewportId ? { viewport: o.viewportId } : {}) }]
        })
      })
      if (!g || !line) continue
      selectByTool(ctx, { activeGroupId: g.id, selectedLineIds: [line.id] })
      ctx.session.setPreview({ flash: outlines, color: g.color })
      const hidden = res.hidden ? t('tool.blockHidden', { n: res.hidden }) : ''
      ctx.status(t(replaced ? 'tool.blockRecounted' : 'tool.blockCounted', { name: blockName, n: count, group: groupName(g) }) + (inArea ? t('tool.inWorkArea') : '') + hidden)
    }
  }
}

// ------------------------------------------------------------------ calibration and scale check

/** The next calibration or scale check works on this region (chosen in its window), not the one under the points. */
let regionTarget: string | undefined
export function targetRegionNext(regionId: string | undefined): void {
  regionTarget = regionId
}

/** The region chosen in its window, taken once, and only on its own sheet. */
function takeRegionTarget(ctx: ToolContext, sheet: Sheet): ScaleRegion | undefined {
  const chosen = ctx.store.scaleRegion(regionTarget)
  regionTarget = undefined
  return chosen && chosen.drawingId === sheet.drawingId && chosen.layoutId === sheet.layoutId ? chosen : undefined
}

/** Two picked points; the preview keeps the line between them while the dialogs are open. */
async function twoPoints(ctx: ToolContext, token: ToolToken, color: string): Promise<{ a: Pt; b: Pt; units: number } | null> {
  ctx.session.setPreview({ points: [], closed: false, color })
  const a = await getSnappedPoint(ctx, t('tool.prompt.first'), false)
  if (token.cancelled || a.kind !== 'point') return null
  ctx.session.setPreview({ points: [a.p] })
  const b = await getSnappedPoint(ctx, t('tool.prompt.second'), false, undefined, false, a.p)
  if (token.cancelled || b.kind !== 'point') return null
  const units = dist(a.p, b.p)
  if (!(units > 0)) {
    ctx.status(t('tool.samePoints'), 'warn')
    return null
  }
  ctx.session.setPreview({ points: [a.p, b.p], cursor: undefined, snap: undefined })
  return { a: a.p, b: b.p, units }
}

/** A number typed in a field: a point or a comma as the decimal sign, spaces ignored; NaN when it is none. */
function parseNumber(v: string): number {
  return v.trim() ? Number(v.replace(',', '.').replace(/\s/g, '')) : NaN
}

/**
 * Two points of a known distance: drawing units between them and the metres the user enters. `title` names
 * the window by the points (the sheet or the region they lie in). Null — cancelled.
 */
async function twoPointDistance(
  ctx: ToolContext,
  token: ToolToken,
  mpuNow: (a: Pt, b: Pt) => number,
  title: (a: Pt, b: Pt) => string
): Promise<{ a: Pt; b: Pt; units: number; metres: number } | null> {
  const r = await twoPoints(ctx, token, '#d32f2f')
  if (!r) return null
  const sheet = ctx.sheet()
  const mpu = mpuNow(r.a, r.b)
  const cur = mpu * r.units
  const v = await ctx.askValue({
    title: title(r.a, r.b),
    info: [
      [t('dlg.calibrate.scale'), mpuText(mpu, sheet ? ctx.store.drawing(sheet.drawingId)?.insUnits : undefined)],
      [t('dlg.calibrate.measured'), `${fmtFixed(cur, 2)} ${t('unit.length')}`]
    ],
    label: t('dlg.calibrate.label'),
    initial: fmtInput(cur, 4),
    unit: t('unit.length'),
    note: t('dlg.calibrate.note'),
    okLabel: t('dlg.scaleOff.ok'),
    short: true
  })
  if (v === null || token.cancelled) return null
  const m = parseNumber(v)
  if (!(m > 0)) {
    ctx.status(t('tool.distancePositive'), 'warn')
    return null
  }
  return { ...r, metres: m }
}

/** The region both points of a calibration or check lie in, or none — the sheet. */
function regionOfPair(ctx: ToolContext, sheet: Sheet, a: Pt, b: Pt): ScaleRegion | undefined {
  const c = ctx.store.scaleFor(sheet.drawingId, sheet.layoutId, [a, b])
  return c.region && !c.crossing ? c.region : undefined
}

/** New scale of a region or of the sheet by a calibration, after the user saw what it changes. */
async function applyCalibration(ctx: ToolContext, sheet: Sheet, region: ScaleRegion | undefined, mpu: number): Promise<boolean> {
  if (region) {
    const n = await ctx.changeScale(t('dlg.scaleChange.region', { name: scaleRegionName(region) }), () =>
      ctx.store.setScaleRegionScale(region.id, { metresPerUnit: mpu, source: 'calibration' })
    )
    if (n === undefined) return false
    ctx.status(t('tool.regionCalibrated', { name: scaleRegionName(region), value: fmt(mpu, 6), n }))
    return true
  }
  const n = await ctx.changeScale(t('dlg.scaleChange.sheet', { sheet: sheetName(sheet.layoutName) }), () => ctx.store.setScale(sheet.drawingId, sheet.layoutId, mpu, 'calibration'))
  if (n === undefined) return false
  ctx.status(t('tool.calibrated', { sheet: sheetName(sheet.layoutName), value: fmt(mpu, 6), n }))
  return true
}

/**
 * Calibration: the scale region both points lie in gets the scale (or the region chosen in its window);
 * points outside the regions calibrate the sheet. A change of measured values is confirmed first.
 */
export const calibrateTool: Tool = {
  id: 'calibrate',
  async run(ctx, token) {
    const sheet = ctx.sheet()!
    const target = takeRegionTarget(ctx, sheet)
    ctx.hint(target ? t('tool.hint.calibrateRegion', { name: scaleRegionName(target) }) : t('tool.hint.calibrate'))
    const regionAt = (a: Pt, b: Pt) => target ?? regionOfPair(ctx, sheet, a, b)
    const r = await twoPointDistance(
      ctx,
      token,
      (a, b) => {
        const reg = regionAt(a, b)
        return (reg && ctx.store.regionMetresPerUnit(reg)) ?? ctx.store.metresPerUnit(sheet.drawingId, sheet.layoutId)
      },
      (a, b) => {
        const reg = regionAt(a, b)
        return reg ? t('dlg.calibrate.region', { name: scaleRegionName(reg) }) : t('dlg.calibrate', { sheet: sheetName(sheet.layoutName) })
      }
    )
    if (!r) return
    await applyCalibration(ctx, sheet, regionAt(r.a, r.b), r.metres / r.units)
  }
}

/**
 * Check scale: measure a distance that is known (a dimension, a grid spacing) and compare. Right within
 * `SCALE_CHECK_TOLERANCE` — the scale is marked checked; otherwise the user may calibrate by the same points.
 */
export const checkScaleTool: Tool = {
  id: 'check-scale',
  async run(ctx, token) {
    const sheet = ctx.sheet()!
    const target = takeRegionTarget(ctx, sheet)
    ctx.hint(target ? t('tool.hint.checkScaleRegion', { name: scaleRegionName(target) }) : t('tool.hint.checkScale'))
    const r = await twoPoints(ctx, token, '#0f8a5f')
    if (!r) return
    const region = target ?? regionOfPair(ctx, sheet, r.a, r.b)
    if (region?.notToScale) {
      ctx.status(t('tool.checkNotToScale', { name: scaleRegionName(region) }), 'warn')
      return
    }
    const mpu = (region && ctx.store.regionMetresPerUnit(region)) ?? ctx.store.metresPerUnit(sheet.drawingId, sheet.layoutId)
    const measured = r.units * mpu
    const where = region ? scaleRegionName(region) : sheetName(sheet.layoutName)
    const insUnits = ctx.store.drawing(sheet.drawingId)?.insUnits
    const answer = await ctx.askValue({
      title: t('dlg.checkScale', { where }),
      info: [
        [t('dlg.calibrate.scale'), mpuText(mpu, insUnits)],
        [t('dlg.calibrate.measured'), `${fmtFixed(measured, 2)} ${t('unit.length')}`]
      ],
      label: t('dlg.calibrate.label'),
      unit: t('unit.length'),
      note: t('dlg.checkScale.note'),
      okLabel: t('dlg.checkScale.ok'),
      short: true
    })
    if (answer === null || token.cancelled) return
    const known = parseNumber(answer)
    if (!(known > 0)) {
      ctx.status(t('tool.distancePositive'), 'warn')
      return
    }
    const res = scaleCheckResult(measured, known)
    const vals = { where, measured: fmt(measured, 4), known: fmt(known, 4), dev: fmt(res.deviation * 100, 2) }
    if (res.ok) {
      ctx.store.markScaleChecked({ drawingId: sheet.drawingId, layoutId: sheet.layoutId, regionId: region?.id }, known, measured)
      ctx.status(t('tool.scaleChecked', vals))
      return
    }
    const mpuNew = known / r.units
    const metres = (v: number) => `${fmtFixed(v, 2)} ${t('unit.length')}`
    const fix = await ctx.confirmRows(
      t('dlg.scaleOff'),
      [
        [t(region ? 'dlg.scaleOff.region' : 'dlg.scaleOff.sheet'), `${where} · ${mpuText(mpu, insUnits)}`],
        [t('dlg.calibrate.measured'), metres(measured)],
        [t('dlg.scaleOff.known'), metres(known)],
        [t('dlg.scaleOff.dev'), t('dlg.scaleChange.percent', { v: fmtFixed(res.deviation * 100, 1) })],
        [t('dlg.scaleOff.suggested'), mpuText(mpuNew, insUnits)]
      ],
      t('dlg.scaleOff.text'),
      t('dlg.scaleOff.ok'),
      t('dlg.scaleOff.keep')
    )
    if (token.cancelled) return
    if (!fix || !(await applyCalibration(ctx, sheet, region, mpuNew))) ctx.status(t('tool.scaleOff', vals), 'warn')
  }
}

// ------------------------------------------------------------------ scale region

/** Drag a frame on the sheet, then give it its scale: 1:N, by two points, or not to scale. */
export const scaleRegionTool: Tool = {
  id: 'scale-region',
  async run(ctx, token) {
    const sheet = ctx.sheet()!
    let poly: Pt[]
    if (ctx.session.state.mode === 'object') {
      // the outline of a closed object (a polyline drawn around a detail, a circle)
      ctx.hint(t('tool.hint.scaleRegionObject'))
      ctx.session.setPreview({ points: [], closed: false, color: REGION_COLOR, flash: undefined })
      const onMove = hoverPicker(ctx, false, o => (quantityOf(o.geometry).closed ? describe(o) : t('tool.hover.noArea', { obj: describe(o) })))
      const r = await ctx.engine.getPoint({ prompt: t('tool.prompt.object'), onMove, noSnap: true })
      if (token.cancelled || r.kind !== 'point') return
      const o = ctx.engine.pickAt(r.p, pickOpts(ctx, false))
      const q = o ? quantityOf(o.geometry) : undefined
      ctx.session.setPreview({ hover: undefined, hoverLabel: undefined })
      if (!o || !q?.closed || q.outline.length < 3) {
        ctx.status(t('tool.cutout.notClosed'), 'warn')
        return
      }
      poly = q.outline
    } else {
      // a polygon by points; a rectangle in the rectangle mode or with Shift at the first corner
      const r = await collectPoints(ctx, token, { closed: true, min: 3, color: REGION_COLOR, hint: t('tool.hint.scaleRegion'), rect: ctx.session.state.mode === 'rect' })
      if (r === 'exit' || r === 'cancel') return
      poly = r
    }
    if (!(Math.abs(polygonArea(poly)) > 0)) {
      ctx.status(t('err.regionEmpty'), 'warn')
      return
    }
    ctx.session.setPreview({ points: [], flash: [poly], cursor: undefined, snap: undefined })
    const choice = await ctx.askRegionScale(t('dlg.regionScale'), sheet.drawingId)
    if (!choice || token.cancelled) return
    let scale: { metresPerUnit: number; source: 'calibration' | 'manual' } | { notToScale: true }
    if (choice.kind === 'notToScale') scale = { notToScale: true }
    else if (choice.kind === 'ratio') scale = { metresPerUnit: choice.n * metresPerUnitFromInsUnits(ctx.store.drawing(sheet.drawingId)?.insUnits), source: 'manual' }
    else {
      ctx.hint(t('tool.hint.calibrateNew'))
      const r = await twoPointDistance(
        ctx,
        token,
        () => ctx.store.metresPerUnit(sheet.drawingId, sheet.layoutId),
        () => t('dlg.calibrate.newRegion')
      )
      if (!r) return
      scale = { metresPerUnit: r.metres / r.units, source: 'calibration' }
    }
    const made = await ctx.changeScale(t('dlg.scaleChange.newRegion'), () => ctx.store.addScaleRegion(sheet.drawingId, sheet.layoutId, poly, scale))
    if (made) ctx.status(t('tool.regionMade', { name: scaleRegionName(made.region), n: made.changed }))
  }
}

/** Colour of scale regions on the drawing. */
export const REGION_COLOR = '#7c3aed'

// ------------------------------------------------------------------ cut-outs

/** Colour of a cut-out being drawn. */
export const CUT_COLOR = '#e11d48'

/** The answer about areas selected on other sheets, kept while the selection stays (a change of mode restarts the tool). */
let crossSheetAnswer: { key: string; yes: boolean } | undefined

/**
 * Cut-out: a polygon (by points or a closed object) cut out of areas — the selected areas of the sheet, or
 * else every area of the active group on it. Over and over until Esc; pieces an area is cut into stay targets.
 */
export const cutoutTool: Tool = {
  id: 'cutout',
  async run(ctx, token) {
    const sheet = ctx.sheet()!
    const onSheet = (l: MeasureLine) => l.drawingId === sheet.drawingId && l.layoutId === sheet.layoutId && l.method !== 'manual'
    const isArea = (l: MeasureLine) => isAreaKind(ctx.store.group(l.groupId)?.kind)
    const chosen = new Set(ctx.session.state.selectedLineIds)
    const selected = ctx.store.project.lines.filter(l => chosen.has(l.id) && onSheet(l) && isArea(l)).map(l => l.id)
    // areas selected on other sheets (in the table): the same outline is cut from them at the same
    // coordinates when the user agrees — sheets drawn on one base (floors over one xref) line up
    const elsewhere = ctx.store.project.lines.filter(l => chosen.has(l.id) && !onSheet(l) && l.method !== 'manual' && isArea(l)).map(l => l.id)
    if (elsewhere.length) {
      const key = `${sheet.drawingId}|${sheet.layoutId}|${[...chosen].sort().join(',')}`
      let yes = crossSheetAnswer?.key === key ? crossSheetAnswer.yes : undefined
      if (yes === undefined) {
        const sheets = new Set(ctx.store.project.lines.filter(l => elsewhere.includes(l.id)).map(l => `${l.drawingId}|${l.layoutId}`)).size
        yes = await ctx.confirm(t('tool.cutout.otherSheetsTitle'), t('tool.cutout.otherSheets', { n: elsewhere.length, sheets }), t('tool.cutout.otherSheetsYes'))
        if (token.cancelled) return
        crossSheetAnswer = { key, yes }
      }
      if (yes) selected.push(...elsewhere)
      else if (!selected.length) {
        // the user picked areas, none of them here: the tool does not turn to the whole active group instead
        ctx.status(t('tool.cutout.noneHere'), 'warn')
        return
      }
    }
    const g = activeGroup(ctx)
    const byGroup = !selected.length && g && isAreaKind(g.kind) ? g.id : undefined
    const targets = new Set(selected)
    const current = () => (byGroup ? ctx.store.linesOf(byGroup).filter(onSheet).map(l => l.id) : [...targets])
    if (!current().length) {
      ctx.status(t('tool.cutout.noTargets'), 'warn')
      return
    }
    const what = byGroup ? t('tool.cutout.ofGroup', { group: groupName(g!) }) : t('tool.cutout.ofSelected', { n: selected.length })
    while (!token.cancelled) {
      let cut: Pt[]
      if (ctx.session.state.mode === 'object') {
        ctx.hint(t('tool.hint.cutoutObject', { what }))
        ctx.session.setPreview({ points: [], color: CUT_COLOR })
        const onMove = hoverPicker(ctx, false, o => {
          const q = quantityOf(o.geometry)
          // the cut is the outline: a hatch's holes are cut too
          const cut = q.holes ? polygonArea(q.outline) : q.area
          return q.closed && cut ? `${describe(o)}: −${fmt(toProjectUnits('area', cut, ctx.store.scaleFor(sheet.drawingId, sheet.layoutId, q.outline).mpu))} ${t('unit.area')}` : t('tool.hover.noArea', { obj: describe(o) })
        })
        const r = await ctx.engine.getPoint({ prompt: t('tool.prompt.object'), onMove, noSnap: true })
        if (token.cancelled || r.kind !== 'point') return
        const o = ctx.engine.pickAt(r.p, pickOpts(ctx, false))
        const q = o ? quantityOf(o.geometry) : undefined
        if (!o || !q?.closed || !q.area || q.outline.length < 3) {
          ctx.status(t('tool.cutout.notClosed'), 'warn')
          continue
        }
        cut = q.outline
      } else {
        const r = await collectPoints(ctx, token, { closed: true, min: 3, color: CUT_COLOR, hint: t('tool.hint.cutout', { what }), cut: true, rect: ctx.session.state.mode === 'rect' })
        if (r === 'exit') return
        if (r === 'cancel') continue
        cut = r
      }
      ctx.session.setPreview({ points: [], cursor: undefined, snap: undefined, hover: undefined, hoverLabel: undefined })
      let res: ReturnType<ProjectStore['cutAreas']>
      try {
        res = ctx.store.cutAreas(current(), cut)
      } catch (e) {
        ctx.status(t('tool.cutout.failed', { error: (e as Error).message }), 'error')
        continue
      }
      if (!res.changed && !res.removed) {
        ctx.status(t('tool.cutout.none'), 'warn')
        continue
      }
      for (const id of res.ids) targets.add(id)
      selectByTool(ctx, { selectedLineIds: res.ids })
      ctx.status(
        t('tool.cutout.done', { n: res.changed }) + (res.split ? t('tool.cutout.split', { n: res.split }) : '') + (res.removed ? t('tool.cutout.removed', { n: res.removed }) : '')
      )
    }
  }
}

// ------------------------------------------------------------------ paste, copy with a base point, working area

/** What "Paste" puts on the sheet (set by the app before it starts the tool). */
let pasteSource: Clip | null = null
export function setPasteSource(c: Clip | null): void {
  pasteSource = c
}

/** Copied measurements following the cursor: each click pastes them with their base point there. */
export const pasteTool: Tool = {
  id: 'paste',
  async run(ctx, token) {
    const clip = pasteSource
    const sheet = ctx.sheet()
    if (!clip || !sheet) return
    const kinds = new Map(clip.groups.map(g => [g.id, g.kind]))
    // counts are shown as small squares of about 6 px
    const ghost = (at: Pt) => {
      const a = ctx.engine.screenToWorld({ x: 0, y: 0 })
      const b = ctx.engine.screenToWorld({ x: 6, y: 0 })
      const r = Math.hypot(b.x - a.x, b.y - a.y) || 1
      return moveClip(clip, at).flatMap(l => {
        const k = kinds.get(l.groupId)
        if (k === 'count' || l.method === 'manual')
          return l.points.map(q => ({ points: [{ x: q.x - r, y: q.y - r }, { x: q.x + r, y: q.y - r }, { x: q.x + r, y: q.y + r }, { x: q.x - r, y: q.y + r }], closed: true, count: true }))
        return [{ points: l.points, closed: isAreaKind(k) }]
      })
    }
    ctx.hint(t('tool.hint.paste', { n: clip.lines.length }))
    // the copy follows the cursor once per frame: snapping on every mouse move lags behind on a large paste
    let pending: Pt | undefined
    let scheduled = false
    const follow = (p: Pt) => {
      pending = p
      if (scheduled) return
      scheduled = true
      requestAnimationFrame(() => {
        scheduled = false
        if (!pending || token.cancelled) return
        const q = resolvePoint(ctx, pending)
        ctx.session.setPreview({ ghost: ghost(q.p), snap: q.snap, cursor: undefined })
      })
    }
    while (!token.cancelled) {
      ctx.session.setPreview({ points: [], color: '#0b6bcb' })
      const r = await ctx.engine.getPoint({ prompt: t('tool.prompt.paste'), noSnap: true, onMove: follow })
      pending = undefined
      if (token.cancelled || r.kind !== 'point') return
      const at = r.typed ? r.p : resolvePoint(ctx, r.p).p
      if (!inWorkArea(ctx, at)) {
        ctx.status(t('tool.outsideWorkArea'), 'warn')
        continue
      }
      const res = ctx.store.pasteClip(clip, sheet, at)
      ctx.session.setPreview({ ghost: undefined, snap: undefined })
      selectByTool(ctx, { selectedLineIds: res.ids })
      ctx.status(t('tool.pasted', { n: res.ids.length }) + (res.groups ? t('tool.pastedGroups', { n: res.groups }) : '') + (res.skipped ? t('tool.pastedSkipped', { n: res.skipped }) : ''), res.skipped ? 'warn' : 'info')
      ctx.overlapsAfter?.(res.ids)
    }
  }
}

/** A point asked for by the app ("Copy with base point"): `done` gets it. */
let pointRequest: { prompt: string; hint: string; done: (p: Pt) => void } | null = null
export function requestPoint(r: { prompt: string; hint: string; done: (p: Pt) => void }): void {
  pointRequest = r
}
export const pointTool: Tool = {
  id: 'point',
  async run(ctx, token) {
    const req = pointRequest
    pointRequest = null
    if (!req) return
    ctx.hint(req.hint)
    ctx.session.setPreview({ points: [], color: '#0b6bcb' })
    const r = await getSnappedPoint(ctx, req.prompt, false)
    if (token.cancelled || r.kind !== 'point') return
    req.done(r.p)
  }
}

/** Working area: drag a frame; measuring and highlighting stay inside it (until it is cleared). */
export const workAreaTool: Tool = {
  id: 'work-area',
  async run(ctx, token) {
    const sheet = ctx.sheet()!
    ctx.hint(t('tool.hint.workArea'))
    const rect = (a: Pt, b: Pt): Pt[] => [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }]
    ctx.session.setPreview({ points: [], closed: false, color: WORK_COLOR, flash: undefined })
    const a = await ctx.engine.getPoint({ prompt: t('tool.prompt.corner1'), noSnap: true })
    if (token.cancelled || a.kind !== 'point') return
    const b = await ctx.engine.getPoint({ prompt: t('tool.prompt.corner2'), noSnap: true, ref: a.p, onMove: p => ctx.session.setPreview({ flash: [rect(a.p, p)] }) })
    if (token.cancelled || b.kind !== 'point') return
    const box = { minX: Math.min(a.p.x, b.p.x), minY: Math.min(a.p.y, b.p.y), maxX: Math.max(a.p.x, b.p.x), maxY: Math.max(a.p.y, b.p.y) }
    if (!(box.maxX > box.minX && box.maxY > box.minY)) return
    ctx.session.set({ workArea: { drawingId: sheet.drawingId, layoutId: sheet.layoutId, box } })
    ctx.status(t('tool.workAreaSet'))
  }
}

/** Colour of the ruler (a length shown, not saved). */
export const RULER_COLOR = '#ea580c'

/**
 * Ruler: a length taken on the sheet and only shown — nothing is saved, no group is needed. Point by
 * point (Shift at the first point: a rectangle's perimeter); Enter or a right click ends it. The last one
 * stays on the sheet until the next is ended or the tool stops. The scale is the one a measurement there
 * would get (its scale region, else the sheet).
 */
export const rulerTool: Tool = {
  id: 'ruler',
  async run(ctx, token) {
    while (!token.cancelled) {
      const r = await collectPoints(ctx, token, { closed: false, min: 2, color: RULER_COLOR, hint: t('tool.hint.ruler'), kind: 'length' })
      if (r === 'exit') return
      if (r === 'cancel') continue
      ctx.session.setPreview({ points: [], cursor: undefined, snap: undefined })
      // the sheet the points were taken on: the user may have switched sheets while the tool waited
      const sheet = ctx.sheet()
      if (!sheet) return
      const sc = ctx.store.scaleFor(sheet.drawingId, sheet.layoutId, r)
      if (sc.notToScale) {
        ctx.status(t('tool.notToScale', { name: scaleRegionName(sc.region!) }), 'warn')
        continue
      }
      ctx.session.setPreview({ ruler: { drawingId: sheet.drawingId, layoutId: sheet.layoutId, points: r } })
      const segments = r.length - 1
      ctx.status(t('tool.ruler.result', { value: fmt(polylineLength(r) * sc.mpu, 3), unit: t('unit.length'), n: segments }) + (sc.crossing ? t('tool.crossesRegions') : ''), sc.crossing ? 'warn' : 'info')
    }
  }
}

/** Colour of the working area frame. */
export const WORK_COLOR = '#0e7490'

// ------------------------------------------------------------------ room by click (experimental)

/**
 * Room by click: a click inside a room measures its area into the active area (or volume) group — bounded by
 * the visible linework on the screen (switch off the layers that are not walls), openings up to the gap closed;
 * columns inside become cut-outs.
 */
export const roomTool: Tool = {
  id: 'room',
  async run(ctx, token) {
    while (!token.cancelled) {
      const g = activeGroup(ctx)
      if (!g || !isAreaKind(g.kind)) {
        ctx.status(t('tool.room.needArea'), 'warn')
        return
      }
      const gapM = ctx.roomGap?.() ?? 1
      ctx.hint(t('tool.hint.room', { gap: fmt(gapM, 2) }))
      ctx.session.setPreview({ points: [], color: g.color, flash: undefined })
      const r = await ctx.engine.getPoint({ prompt: t('tool.prompt.room'), noSnap: true })
      if (token.cancelled || r.kind !== 'point') return
      const sheet = ctx.sheet()
      const box = ctx.engine.viewBox?.()
      if (!sheet || !box || !ctx.engine.linework) return
      if (!inWorkArea(ctx, r.p)) {
        ctx.status(t('tool.outsideWorkArea'), 'warn')
        continue
      }
      // the working area bounds the search too
      const w = ctx.session.state.workArea
      const area = w && w.drawingId === sheet.drawingId && w.layoutId === sheet.layoutId ? w.box : box
      const mpu = ctx.store.scaleFor(sheet.drawingId, sheet.layoutId, [r.p]).mpu
      const segs: [Pt, Pt][] = []
      // the plan seen through a viewport: only what is inside its frame
      for (const part of ctx.engine.linework(area))
        for (const s of strokesOf([part.geo]))
          for (let i = 1; i < s.length; i++) {
            const seg = part.clip ? clipSegment(s[i - 1], s[i], part.clip) : ([s[i - 1], s[i]] as [Pt, Pt])
            if (seg) segs.push(seg)
          }
      const t0 = performance.now()
      const res = findRoom(segs, r.p, area, { gap: gapM / mpu })
      const ms = Math.round(performance.now() - t0)
      if (!res.ok) {
        ctx.status(t(`tool.room.${res.error}`, { gap: fmt(gapM, 2) }), 'warn')
        continue
      }
      if (refusedNotToScale(ctx, sheet, res.outline)) continue
      const gross = polygonArea(res.outline)
      const cutArea = res.holes.reduce((a, h) => a + polygonArea(h), 0)
      const line = ctx.store.addLine({
        groupId: g.id,
        ...sheet,
        method: 'points',
        points: res.outline,
        rawValue: Math.max(0, gross - cutArea),
        ...(res.holes.length ? { cutouts: res.holes, cutArea } : {})
      })
      selectByTool(ctx, { selectedLineIds: [line.id] })
      ctx.session.setPreview({ flash: [res.outline], color: g.color })
      ctx.status(t('tool.room.found', { value: fmt(line.value), unit: unitOf(g), group: groupName(g), n: res.holes.length, ms }))
      ctx.overlapsAfter?.([line.id])
    }
  }
}

// ------------------------------------------------------------------ layers by click (click an object to hide its layer)

/**
 * `layer-off` — each click hides the layer of the object under the cursor;
 * `layer-isolate` — one click leaves only that layer visible.
 */
export function layerPickTool(id: 'layer-off' | 'layer-isolate', changed: () => void): Tool {
  return {
    id,
    async run(ctx, token) {
      ctx.hint(t(id === 'layer-off' ? 'tool.hint.layerOff' : 'tool.hint.layerIsolate'))
      while (!token.cancelled) {
        ctx.session.setPreview({ points: [] })
        const onMove = hoverPicker(ctx, false, o => t('tool.layerOf', { layer: o.layer || '0' }))
        const r = await ctx.engine.getPoint({ prompt: t('tool.prompt.object'), onMove, noSnap: true })
        if (token.cancelled || r.kind !== 'point') return
        const o = ctx.engine.pickAt(r.p, pickOpts(ctx, false))
        if (!o?.layer) {
          ctx.status(t('tool.noObject'), 'warn')
          continue
        }
        if (id === 'layer-off') {
          ctx.engine.setLayerVisible(o.layer, false)
          ctx.status(t('tool.layerHidden', { layer: o.layer }))
        } else {
          for (const l of ctx.engine.layers()) if (l.visible !== (l.name === o.layer)) ctx.engine.setLayerVisible(l.name, l.name === o.layer)
          ctx.status(t('tool.layerIsolated', { layer: o.layer }))
        }
        ctx.session.setPreview({ hover: undefined, hoverLabel: undefined })
        changed()
        if (id === 'layer-isolate') return
      }
    }
  }
}

// ------------------------------------------------------------------ zoom window

export const zoomWindowTool: Tool = {
  id: 'zoom-window',
  async run(ctx, token) {
    ctx.hint(t('tool.hint.zoomWindow'))
    const rect = (a: Pt, b: Pt): Pt[] => [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }]
    ctx.session.setPreview({ points: [], closed: false, color: '#2563eb' })
    const a = await ctx.engine.getPoint({ prompt: t('tool.prompt.corner1'), noSnap: true })
    if (token.cancelled || a.kind !== 'point') return
    const b = await ctx.engine.getPoint({
      prompt: t('tool.prompt.corner2'),
      noSnap: true,
      ref: a.p,
      onMove: p => ctx.session.setPreview({ flash: [rect(a.p, p)] })
    })
    if (token.cancelled || b.kind !== 'point') return
    const box = { minX: Math.min(a.p.x, b.p.x), minY: Math.min(a.p.y, b.p.y), maxX: Math.max(a.p.x, b.p.x), maxY: Math.max(a.p.y, b.p.y) }
    if (box.maxX - box.minX > 0 && box.maxY - box.minY > 0) ctx.engine.zoomToBox(box)
  }
}
