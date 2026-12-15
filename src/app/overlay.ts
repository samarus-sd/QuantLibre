// Measurement overlay: a 2D canvas over the CAD view. Draws saved lines of the active sheet
// and the measurement in progress. Engine-independent: only worldToScreen() is used.
import { boxOf, type Box, centroid, polygonArea, polylineLength } from '../core/geometry'
import { DEFAULT_MARKER, type DimensionGroup, type GroupKind, isAreaKind, type MeasureLine, type Pt } from '../core/model'
import { cutoutsTake, DERIVED_KINDS, DERIVED_UNIT, derivedOf, lineDepth, lineHeight, lineShapes, lineWidth, netAreaRaw } from '../core/derived'
import type { Shape } from '../core/polygons'
import { groupName, scaleRegionName, zoneCategoryName } from '../core/names'
import { folderPathText } from '../core/tree'
import { t } from '../i18n'
import type { ProjectStore } from '../core/project'
import { fmt } from '../core/units'
import type { CadEngine } from '../cad/engine'
import { drawMarker } from './markers'
import { labelAnchor, labelText, lineNumbers } from './labels'
import { changesOn } from '../core/revisions'
import { editHandles, type EditHandles, isEditable, lineRings } from './edit'
import { quantityOf } from './quantity'
import { type CountedItem, matchInstances, matchObject } from './counted'
import type { Session } from './session'
import { type CalloutHit, type CalloutItem, type CalloutTarget, hitTarget, placeCallout } from './callout'
import { regionScaleText } from './scaleText'
import { isPlainManual, manualText } from '../core/manualInput'
import { CUT_COLOR, inWorkArea, REGION_COLOR, RULER_COLOR, WORK_COLOR } from './tools'

const LEADER = '#39d353'

type WorldItem = CountedItem

/** Counted objects of a count measurement, per point: in the drawing and on the screen (when visible). */
interface CountedObjects {
  world: (WorldItem | undefined)[]
  screen: (CalloutItem | null | undefined)[]
}

interface CalloutRow {
  text: string
  style?: 'title' | 'muted' | 'warn'
  swatch?: string
}

export class Overlay {
  readonly canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D
  private queued = false
  /** Cursor on the view (px) while it is over the drawing. */
  private hoverAt?: Pt
  private hover: CalloutHit | null = null
  /** Measurements that show a callout under the cursor, as last drawn (of the highlighted groups). */
  private targets: CalloutTarget[] = []
  /** Every measurement of the sheet, as last drawn: a click selects any of them. */
  private allTargets: CalloutTarget[] = []
  private viewSize = { w: 1, h: 1 }
  /**
   * Counted objects per count measurement, valid while its points and object refs are the same arrays
   * (the project is immutable: an edit gives new ones). Null — none found: markers are drawn instead.
   */
  private objectsCache = new Map<string, { points: Pt[]; objects: unknown; items: (WorldItem | undefined)[] | null }>()
  private objectsSheet = ''
  /** Scale regions of the sheet are drawn (dashed frames with their scale). */
  showRegions = true
  /**
   * Labels kept on the drawing: each measurement of the highlighted groups with its value (a count: its
   * number in the group), and with `names` its group's name too. A label that would cover one already
   * drawn is left out (they come back as the view is zoomed in).
   */
  labels = { on: false, names: false }

  constructor(
    private host: HTMLElement,
    private engine: CadEngine,
    private store: ProjectStore,
    private session: Session
  ) {
    this.canvas = document.createElement('canvas')
    this.canvas.className = 'overlay'
    host.appendChild(this.canvas)
    this.ctx = this.canvas.getContext('2d')!
    engine.on('viewChanged', () => this.redraw())
    store.subscribe(() => this.redraw())
    // the drawing got other objects (opened, xref attached): look the counted objects up again
    engine.on('contentChanged', () => {
      this.objectsCache.clear()
      this.redraw()
    })
    // another sheet in the engine (its objects resolve only now)
    engine.on('layoutChanged', () => {
      this.objectsCache.clear()
      this.redraw()
    })
    session.subscribe(st => {
      const sheet = `${st.drawingId}|${st.layoutId}|${st.viewingRevisionId ?? ''}`
      if (sheet !== this.objectsSheet) {
        this.objectsSheet = sheet
        this.objectsCache.clear()
      }
      this.redraw()
    })
    new ResizeObserver(() => this.redraw()).observe(host)
  }

  redraw(): void {
    if (this.queued) return
    this.queued = true
    requestAnimationFrame(() => {
      this.queued = false
      this.draw()
    })
  }

  /** The cursor moved over the drawing (view px), or left it (undefined): show the callout under it. */
  setHover(p: Pt | undefined): void {
    this.hoverAt = p
    const hit = p ? hitTarget(this.targets, p, this.viewSize) : null
    if (hit?.key === this.hover?.key) return
    this.hover = hit
    this.redraw()
  }

  /** The measurement under a point of the view (px): of the highlighted groups first, then any; undefined — none. */
  lineAt(p: Pt): string | undefined {
    return (hitTarget(this.targets, p, this.viewSize) ?? hitTarget(this.allTargets, p, this.viewSize))?.id
  }

  private draw(): void {
    const dpr = window.devicePixelRatio || 1
    const view = this.engine.isOpen ? this.engine.viewElement() : null
    const hostRect = this.host.getBoundingClientRect()
    const r = view ? view.getBoundingClientRect() : hostRect
    const w = Math.max(1, Math.round(r.width))
    const h = Math.max(1, Math.round(r.height))
    const c = this.canvas
    c.style.left = `${r.left - hostRect.left}px`
    c.style.top = `${r.top - hostRect.top}px`
    c.style.width = `${w}px`
    c.style.height = `${h}px`
    if (c.width !== w * dpr || c.height !== h * dpr) {
      c.width = w * dpr
      c.height = h * dpr
    }
    this.viewSize = { w, h }
    const ctx = this.ctx
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, c.width, c.height)
    this.targets = []
    this.allTargets = []
    if (!view) {
      this.hover = null
      return
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    const s = this.session.state
    const p = this.store.project
    const toS = (q: Pt) => this.engine.worldToScreen(q)
    const selected = new Set(s.selectedLineIds)
    // an older revision is shown: the measurements as they were on it (read only)
    const lines = s.viewingRevisionId
      ? p.lines
          .filter(l => l.drawingId === s.drawingId && l.origin?.revisionId === s.viewingRevisionId && l.origin?.layoutId === s.layoutId)
          .map(l => ({ ...l, points: l.origin!.points, review: undefined }))
      : p.lines
          .filter(l => l.drawingId === s.drawingId && l.layoutId === s.layoutId)
          .map(l => (s.editPoints?.lineId === l.id ? this.dragged(l, s.editPoints.points, s.editPoints.cutout) : l))
    // changes of the last revision: added green, changed orange, deleted red (where they were)
    const rv = s.revisionView
    if (s.showChanges && rv && rv.drawingId === s.drawingId && !s.viewingRevisionId) {
      const sheet = this.engine.layouts().find(l => l.id === s.layoutId)?.name
      if (sheet) {
        const ch = changesOn(sheet, rv.diff, rv.prev, rv.next)
        const draw = (boxes: { minX: number; minY: number; maxX: number; maxY: number }[], color: string) => {
          ctx.save()
          ctx.strokeStyle = color
          ctx.fillStyle = hexA(color, 0.12)
          ctx.lineWidth = 1.5
          for (const b of boxes) {
            const a = toS({ x: b.minX, y: b.minY })
            const c = toS({ x: b.maxX, y: b.maxY })
            const x = Math.min(a.x, c.x) - 2
            const y = Math.min(a.y, c.y) - 2
            const w = Math.abs(c.x - a.x) + 4
            const hh = Math.abs(c.y - a.y) + 4
            ctx.fillRect(x, y, w, hh)
            ctx.strokeRect(x, y, w, hh)
          }
          ctx.restore()
        }
        draw(ch.deleted, '#d32f2f')
        draw(ch.modified, '#ef8a00')
        draw(ch.added, '#1b9e4b')
      }
    }
    // scale regions of the sheet: a dashed frame with the name and scale at its top left corner
    // (the region whose frame is edited is drawn even with the frames switched off)
    if ((this.showRegions || s.editRegion) && !s.viewingRevisionId && s.drawingId && s.layoutId) this.drawRegions(s.drawingId, s.layoutId, toS)
    // working area: the rest of the sheet is shaded, measurements are drawn only inside it
    const wa = s.workArea && s.workArea.drawingId === s.drawingId && s.workArea.layoutId === s.layoutId ? s.workArea.box : undefined
    if (wa) {
      const outside = lines.filter(l => l.points.length && !l.points.some(q => inWorkArea({ session: this.session }, q)))
      for (const l of outside) lines.splice(lines.indexOf(l), 1)
    }

    // highlighted: the active group, or every group of the selected folder and its sub-folders
    const lit = s.multiGroupIds?.length
      ? new Set(s.multiGroupIds)
      : s.activeGroupId
      ? new Set([s.activeGroupId])
      : s.activeGroupFolderId
        ? new Set(this.store.groupsInFolder(s.activeGroupFolderId).map(g => g.id))
        : undefined
    const isLit = (id: string) => !lit || lit.has(id)
    // the measurement under the cursor (only highlighted ones answer; not while measuring or dragging)
    const pv = s.preview
    const hovering = s.tool === 'idle' && !s.editPoints && !pv.points.length
    // counted objects (count by object, all such blocks): highlighted as themselves
    const counted = new Map<string, CountedObjects>()
    if (!s.viewingRevisionId) {
      const fast = this.screenMap(toS)
      for (const l of lines) {
        const world = this.store.group(l.groupId)?.kind === 'count' ? this.countedObjects(l) : null
        if (world) counted.set(l.id, { world, screen: world.map(it => (it ? this.onScreen(it, fast) ?? null : undefined)) })
      }
    }
    this.allTargets = hovering
      ? lines.flatMap((l): CalloutTarget[] => {
          const g = this.store.group(l.groupId)
          // a manual value answers on its tag and leader, like a counted object
          if (g && l.method === 'manual') {
            const pts = l.points.map(toS)
            return pts.length ? [{ id: l.id, kind: 'count' as const, pts, items: [this.manualItem(this.manualTag(l, g, pts[0]), pts[0])] }] : []
          }
          const markerR = g?.kind === 'count' ? (g.marker ?? DEFAULT_MARKER).size / 2 : undefined
          return g ? [{ id: l.id, kind: g.kind, pts: l.points.map(toS), markerR, items: counted.get(l.id)?.screen }] : []
        })
      : []
    // the callout answers only for highlighted groups
    const groupOf = new Map(lines.map(l => [l.id, l.groupId]))
    this.targets = lit ? this.allTargets.filter(tg => isLit(groupOf.get(tg.id)!)) : this.allTargets
    this.hover = this.hoverAt && hovering ? hitTarget(this.targets, this.hoverAt, this.viewSize) : null
    const hoverId = this.hover?.id
    // draw dimmed groups first, highlighted ones on top, the one under the cursor last
    const rank = (l: MeasureLine) => (l.id === hoverId ? 2 : Number(isLit(l.groupId)))
    lines.sort((a, b) => rank(a) - rank(b))
    if (wa) this.clipTo(wa, toS)
    // count markers clutter the drawing: all of them only while counting, otherwise those of the selected
    // measurements, of the highlighted groups (where no counted object stands for a point: a count by points,
    // an object not found), the one under the cursor, a count with a label over its marker and one a revision
    // touched (its ring marks where it is); an older revision is shown without objects, so by its markers
    const counting = s.tool === 'count-same' || (s.tool === 'measure' && this.store.group(s.activeGroupId ?? '')?.kind === 'count')
    const markersOf = (l: MeasureLine, g: DimensionGroup) =>
      counting ||
      !!s.viewingRevisionId ||
      selected.has(l.id) ||
      !!lit?.has(g.id) ||
      l.id === hoverId ||
      (this.labels.on && isLit(g.id)) ||
      l.review === 'check' ||
      l.review === 'invalid'
    for (const l of lines) {
      const g = this.store.group(l.groupId)
      if (!g) continue
      const state = !isLit(g.id) ? 'dim' : selected.has(l.id) ? 'selected' : l.id === hoverId ? 'hover' : lit ? 'lit' : 'normal'
      this.drawLine(l, g, state, toS, counted.get(l.id), markersOf(l, g))
    }
    if (this.labels.on && !s.viewingRevisionId) this.drawLabels(lines, isLit, selected, hoverId, toS)
    // overlapping areas found by "Check overlaps": hatched red where they overlap
    const ov = (s.overlaps ?? []).filter(o => lines.some(l => l.id === o.a))
    if (ov.length && !s.viewingRevisionId) this.drawOverlaps(ov.flatMap(o => o.shapes), toS)
    if (wa) {
      ctx.restore()
      this.drawWorkArea(wa, toS)
    }

    // handles of the one selected measurement: points (move, delete) and segment middles (insert)
    const editable = !s.viewingRevisionId && s.tool === 'idle' && s.selectedLineIds.length === 1 ? lines.find(l => l.id === s.selectedLineIds[0]) : undefined
    if (editable && isEditable(editable) && !s.editRegion) {
      const g = this.store.group(editable.groupId)
      // an area's cut-outs have handles of their own, in the cut-out colour
      if (g) for (const r of lineRings(editable, g.kind)) this.drawHandles(r.h, r.ring < 0 ? g.color : CUT_COLOR, toS)
    }
    // handles of the scale region whose frame is edited
    const er = s.editRegion && !s.viewingRevisionId ? this.store.scaleRegion(s.editRegion.id) : undefined
    if (er && er.drawingId === s.drawingId && er.layoutId === s.layoutId) this.drawHandles(editHandles(s.editRegion!.points ?? er.polygon, 'area'), REGION_COLOR, toS)

    // callout of the measurement under the cursor
    const hovered = this.hover && lines.find(l => l.id === hoverId)
    if (this.hover && hovered) this.callout(this.hover.anchor, this.fullRows(hovered))

    // in-progress measurement
    const color = pv.color ?? '#ff7a00'
    // the object under the cursor of a picking tool (never left over once the tool has stopped)
    if (pv.hover && s.tool !== 'idle') {
      const q = quantityOf(pv.hover.geometry)
      const pts = q.outline.map(toS)
      if (pts.length) {
        ctx.save()
        ctx.strokeStyle = '#ff7a00'
        ctx.lineWidth = 3
        ctx.setLineDash(pv.hover.geometry.kind === 'block' ? [6, 4] : [])
        poly(ctx, pts, q.closed)
        ctx.stroke()
        ctx.restore()
        if (pv.hoverLabel) label(ctx, pv.hoverLabel, pts.reduce((m, p) => (p.y < m.y ? p : m), pts[0]), '#ff7a00', -10)
      }
    }
    if (pv.snap && (s.tool !== 'idle' || s.editPoints)) drawSnapMarker(ctx, toS(pv.snap.p), pv.snap.kind)
    // ortho / polar: a dashed guide from the last point
    if (pv.guide && s.tool !== 'idle') {
      ctx.save()
      ctx.strokeStyle = '#00b8d4'
      ctx.lineWidth = 1
      ctx.setLineDash([6, 4])
      const a = toS(pv.guide.from)
      const b = toS(pv.guide.to)
      const dx = b.x - a.x
      const dy = b.y - a.y
      const l = Math.hypot(dx, dy) || 1
      ctx.beginPath()
      ctx.moveTo(a.x - (dx / l) * 2000, a.y - (dy / l) * 2000)
      ctx.lineTo(a.x + (dx / l) * 4000, a.y + (dy / l) * 4000)
      ctx.stroke()
      ctx.restore()
    }
    // measurements about to be pasted
    if (pv.ghost?.length && s.tool === 'paste') {
      ctx.save()
      ctx.strokeStyle = color
      ctx.fillStyle = hexA(color, 0.12)
      ctx.lineWidth = 1.5
      ctx.setLineDash([5, 3])
      for (const gh of pv.ghost) {
        poly(ctx, gh.points.map(toS), gh.closed)
        if (gh.closed) ctx.fill()
        ctx.stroke()
      }
      ctx.restore()
    }
    // the last length taken with the ruler
    const ruler = pv.ruler
    if (ruler && ruler.points.length > 1 && s.tool === 'ruler' && ruler.drawingId === s.drawingId && ruler.layoutId === s.layoutId) {
      const pts = ruler.points.map(toS)
      ctx.save()
      ctx.strokeStyle = RULER_COLOR
      ctx.lineWidth = 2
      ctx.setLineDash([8, 4])
      poly(ctx, pts, false)
      ctx.stroke()
      ctx.setLineDash([])
      for (const q of pts) dot(ctx, q, RULER_COLOR, 3)
      ctx.restore()
      const sc = this.store.scaleFor(ruler.drawingId, ruler.layoutId, ruler.points)
      label(ctx, `${fmt(polylineLength(ruler.points) * sc.mpu, 3)} ${t('unit.length')}`, pts[pts.length - 1], RULER_COLOR, -16)
    }
    if (pv.flash) {
      ctx.save()
      ctx.strokeStyle = color
      ctx.lineWidth = 2
      for (const o of pv.flash) {
        poly(ctx, o.map(toS), true)
        ctx.stroke()
      }
      ctx.restore()
    }
    if (pv.points.length) {
      const pts = [...pv.points, ...(pv.cursor ? [pv.cursor] : [])].map(toS)
      ctx.save()
      ctx.strokeStyle = color
      ctx.fillStyle = hexA(color, 0.18)
      ctx.lineWidth = 2
      if (pv.closed && pts.length > 2) {
        poly(ctx, pts, true)
        ctx.fill()
      }
      poly(ctx, pts, false)
      ctx.stroke()
      for (const q of pv.points.map(toS)) dot(ctx, q, color, 3.5)
      ctx.restore()
      const all = [...pv.points, ...(pv.cursor ? [pv.cursor] : [])]
      // the scale the measurement will be saved with: the region its points fall in, or the sheet
      const sc = s.drawingId && s.layoutId ? this.store.scaleFor(s.drawingId, s.layoutId, all) : undefined
      const mpu = sc?.mpu ?? 1
      const nts = sc?.notToScale ? t('scaleRegion.notToScale') : undefined
      if (pv.closed && all.length > 2) {
        const a = polygonArea(all) * mpu * mpu
        const text = pv.cut ? `−${fmt(a, 3)} ${t('unit.area')}` : pv.kind === 'volume' ? `${fmt(a * (pv.depth ?? 1), 3)} ${t('unit.volume')}` : `${fmt(a, 3)} ${t('unit.area')}`
        label(ctx, pv.cut ? text : (nts ?? text), toS(centroid(all)), color)
      } else if (!pv.closed && all.length > 1) {
        label(ctx, nts ?? `${fmt(polylineLength(all) * mpu, 3)} ${t('unit.length')}`, toS(all[all.length - 1]), color, -16)
      }
    }
  }

  /** Only the working area is drawn on (until the matching `restore`). */
  private clipTo(b: { minX: number; minY: number; maxX: number; maxY: number }, toS: (p: Pt) => Pt): void {
    const ctx = this.ctx
    const pts = [toS({ x: b.minX, y: b.minY }), toS({ x: b.maxX, y: b.minY }), toS({ x: b.maxX, y: b.maxY }), toS({ x: b.minX, y: b.maxY })]
    ctx.save()
    poly(ctx, pts, true)
    ctx.clip()
  }

  /** The working area: the sheet around it shaded, its frame dashed. */
  private drawWorkArea(b: { minX: number; minY: number; maxX: number; maxY: number }, toS: (p: Pt) => Pt): void {
    const ctx = this.ctx
    const pts = [toS({ x: b.minX, y: b.minY }), toS({ x: b.maxX, y: b.minY }), toS({ x: b.maxX, y: b.maxY }), toS({ x: b.minX, y: b.maxY })]
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, this.viewSize.w, this.viewSize.h)
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
    ctx.closePath()
    // grey: seen on a dark and on a light background
    ctx.fillStyle = 'rgba(120,128,140,0.38)'
    ctx.fill('evenodd')
    ctx.strokeStyle = WORK_COLOR
    ctx.lineWidth = 1.5
    ctx.setLineDash([8, 4])
    poly(ctx, pts, true)
    ctx.stroke()
    ctx.restore()
  }

  /** Where areas of one group overlap: red, hatched. */
  private drawOverlaps(shapes: Shape[], toS: (p: Pt) => Pt): void {
    const ctx = this.ctx
    ctx.save()
    ctx.beginPath()
    for (const sh of shapes) for (const ring of [sh.outer, ...sh.holes]) ring.map(toS).forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
    ctx.closePath()
    ctx.fillStyle = 'rgba(229,57,53,0.35)'
    ctx.fill('evenodd')
    ctx.clip('evenodd')
    ctx.strokeStyle = 'rgba(183,28,28,0.9)'
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let x = -this.viewSize.h; x < this.viewSize.w; x += 8) {
      ctx.moveTo(x, 0)
      ctx.lineTo(x + this.viewSize.h, this.viewSize.h)
    }
    ctx.stroke()
    ctx.restore()
  }

  /** World → screen as one affine map (the view is not rotated): fast for the linework of many objects. */
  private screenMap(toS: (p: Pt) => Pt): (p: Pt) => Pt {
    const a = this.engine.screenToWorld({ x: 0, y: 0 })
    const b = this.engine.screenToWorld({ x: this.viewSize.w, y: this.viewSize.h })
    const dx = b.x - a.x || 1
    const dy = b.y - a.y || 1
    const o = toS(a)
    const ex = toS({ x: a.x + dx, y: a.y })
    const ey = toS({ x: a.x, y: a.y + dy })
    const xx = (ex.x - o.x) / dx
    const xy = (ex.y - o.y) / dx
    const yx = (ey.x - o.x) / dy
    const yy = (ey.y - o.y) / dy
    return q => ({ x: o.x + xx * (q.x - a.x) + yx * (q.y - a.y), y: o.y + xy * (q.x - a.x) + yy * (q.y - a.y) })
  }

  /** A counted object on the screen; undefined when it is off the view. */
  private onScreen(it: WorldItem, f: (p: Pt) => Pt): CalloutItem | undefined {
    const a = f({ x: it.box.minX, y: it.box.minY })
    const c = f({ x: it.box.maxX, y: it.box.maxY })
    const box = { minX: Math.min(a.x, c.x), minY: Math.min(a.y, c.y), maxX: Math.max(a.x, c.x), maxY: Math.max(a.y, c.y) }
    const m = 20
    if (box.maxX < -m || box.maxY < -m || box.minX > this.viewSize.w + m || box.minY > this.viewSize.h + m) return undefined
    return { strokes: it.strokes.map(st => st.map(f)), box }
  }

  /**
   * The objects a count measurement counted, per point, as the drawing has them now (cached): an object
   * is kept only where it still is at its point; other points are shown by their markers.
   */
  private countedObjects(l: MeasureLine): (WorldItem | undefined)[] | null {
    const ref = l.objects?.[0]
    const geo = this.engine.objectGeometry?.bind(this.engine)
    if (!ref || !geo || this.session.state.viewingRevisionId) return null
    // the engine is still opening the drawing or switching to the sheet: nothing to look up yet, and
    // nothing to remember (a "not found" kept now would leave markers after the sheet is shown)
    if (!this.engine.isOpen || this.engine.activeLayoutId() !== l.layoutId) return null
    const known = this.objectsCache.get(l.id)
    if (known && known.points === l.points && known.objects === l.objects) return known.items
    let items: (WorldItem | undefined)[] | null = null
    try {
      if (l.method === 'count' && ref.path.length && l.points.length === 1) {
        // a non-block object was counted where it was clicked: within the pick aperture (≈ 0.3 m)
        const near = 0.3 / this.store.scaleFor(l.drawingId, l.layoutId, l.points, ref.viewport).mpu
        items = [matchObject(l.points[0], geo(ref.path, ref.viewport), near)]
      } else if (l.method === 'count-same' && ref.blockName) {
        // the points are the insertion points of the instances: matched by place, not by order
        // counted through a viewport: the model's inserts, mapped onto the sheet through their viewport
        const inst = this.engine.countBlocks(ref.blockName, !!ref.viewport, { exact: !!ref.exactBlock }).instances
        const inserts = inst.map(i => (i.geometry.kind === 'block' ? i.geometry.insert : undefined))
        items = matchInstances(l.points, inserts, i => geo(inst[i].path, inst[i].viewportId))
      }
    } catch {
      items = null
    }
    if (items && !items.some(Boolean)) items = null
    this.objectsCache.set(l.id, { points: l.points, objects: l.objects, items })
    return items
  }

  /**
   * What "Zoom to selection" shows of a measurement: its counted objects where they are found, its
   * points otherwise. Only for the sheet on the view.
   */
  extentOf(l: MeasureLine): Box | null {
    const s = this.session.state
    if (l.drawingId !== s.drawingId || l.layoutId !== s.layoutId || !this.engine.isOpen) return boxOf(l.points)
    const g = this.store.group(l.groupId)
    const items = g?.kind === 'count' ? this.countedObjects(l) : null
    if (!items) return boxOf(l.points)
    return boxOf(l.points.flatMap((p, i) => {
      const b = items[i]?.box
      return b ? [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.maxY }] : [p]
    }))
  }

  /** Everything known about a measurement: its group (with folders), quantities, zones, note, review. */
  private fullRows(l: MeasureLine): CalloutRow[] {
    const p = this.store.project
    const g = this.store.group(l.groupId)!
    const path = g.parentId ? `${folderPathText(p.groupFolders, g.parentId)} \\ ` : ''
    const rows: CalloutRow[] = [{ text: `${path}${groupName(g)}`, style: 'title', swatch: g.color }]
    const v = (x: number, unit: GroupKind) => `${fmt(x, 3)} ${t(`unit.${unit}`)}`
    rows.push({ text: `${t(`kind.${g.kind}`)}: ${v(l.value, g.kind)}` })
    // counted several times: the multiplier and the quantity it gives
    const f = this.store.factor(l)
    if (f !== 1) rows.push({ text: t('callout.factor', { m: fmt(f, 4), value: v(l.value * f, g.kind) }) })
    if (l.method === 'manual') rows.push({ text: l.manual && !isPlainManual(l.manual.input) ? t('callout.manual', { input: manualText(l.manual.input) }) : t('callout.manualPlain'), style: 'warn' })
    if (l.cutouts?.length) {
      const mpu = this.store.lineMetresPerUnit(l)
      rows.push({ text: t('callout.cutouts', { n: l.cutouts.length, value: v((l.cutArea ?? 0) * mpu * mpu * lineDepth(g, l), g.kind) }), style: 'muted' })
    }
    // height, width and what they give (multiplied as the quantity is)
    const h = lineHeight(g, l)
    const w = lineWidth(g, l)
    if (h !== undefined || w !== undefined)
      rows.push({ text: [h !== undefined ? t('callout.height', { v: fmt(h, 3) }) : '', w !== undefined ? t('callout.width', { v: fmt(w, 3) }) : ''].filter(Boolean).join(' · '), style: 'muted' })
    const d = derivedOf(this.store.project, l, g)
    for (const k of DERIVED_KINDS) if (d[k] !== undefined) rows.push({ text: `${t(`derived.${k}`)}: ${v(d[k]! * f, DERIVED_UNIT[k])}` })
    const reg = this.store.scaleRegion(l.scaleRegionId)
    if (reg?.notToScale) rows.push({ text: t('det.inNotToScale', { name: scaleRegionName(reg) }), style: 'warn' })
    for (const c of p.zoneCategories) {
      const z = c.zones.find(x => x.id === l.zones[c.id])
      if (z) rows.push({ text: `${zoneCategoryName(c)}: ${z.name}`, style: 'muted' })
    }
    if (l.note) rows.push({ text: l.note, style: 'muted' })
    if (l.excluded) rows.push({ text: t('lines.excluded.tip'), style: 'warn' })
    if (l.review) rows.push({ text: `${t(`review.${l.review}`)}${l.reviewReason ? ` — ${t(`review.reason.${l.reviewReason}`)}` : ''}`, style: 'warn' })
    return rows
  }

  private measure(rows: CalloutRow[], at: Pt) {
    const ctx = this.ctx
    ctx.save()
    let w = 0
    for (const r of rows) {
      ctx.font = font(r)
      w = Math.max(w, Math.min(CALLOUT_MAX_W, ctx.measureText(r.text).width) + (r.swatch ? SWATCH_W : 0))
    }
    ctx.restore()
    return placeCallout(at, Math.ceil(w) + 2 * PAD, rows.length * ROW_H + 2 * PAD - 2, this.viewSize)
  }

  /** A short green leader from the measurement to a box with the rows. Returns the box. */
  private callout(at: Pt, rows: CalloutRow[]) {
    const box = this.measure(rows, at)
    const ctx = this.ctx
    ctx.save()
    ctx.strokeStyle = LEADER
    ctx.fillStyle = LEADER
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(at.x, at.y)
    ctx.lineTo(box.elbow.x, box.elbow.y)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(at.x, at.y, 2.5, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = 'rgba(28,30,34,0.9)'
    ctx.strokeStyle = 'rgba(255,255,255,0.35)'
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.roundRect(box.x + 0.5, box.y + 0.5, box.w, box.h, 3)
    ctx.fill()
    ctx.stroke()
    ctx.textBaseline = 'middle'
    rows.forEach((r, i) => {
      let x = box.x + PAD
      const y = box.y + PAD + i * ROW_H + ROW_H / 2 - 1
      if (r.swatch) {
        ctx.fillStyle = r.swatch
        ctx.fillRect(x, y - 4.5, 9, 9)
        x += SWATCH_W
      }
      ctx.font = font(r)
      ctx.fillStyle = r.style === 'warn' ? '#ffd54a' : r.style === 'muted' ? '#b9c0c8' : '#f4f6f8'
      ctx.fillText(ellipsis(ctx, r.text, CALLOUT_MAX_W), x, y)
    })
    ctx.restore()
    return box
  }

  /** The measurement with its dragged points and the value they give (not saved yet). */
  private dragged(l: MeasureLine, points: Pt[], cutout?: number): MeasureLine {
    const g = this.store.group(l.groupId)
    if (cutout !== undefined && l.cutouts?.[cutout]) {
      // a cut-out dragged: the outline stays, the value is the outline less the cut-outs as they are now —
      // worked out as when it is saved (an outline from an object keeps its own exact area, arcs included)
      const cutouts = l.cutouts.map((c, k) => (k === cutout ? points : c))
      try {
        const res = cutoutsTake(l.points, cutouts)
        if ('taken' in res && l.rawValue > 0) return { ...l, cutouts, value: (l.value * Math.max(0, l.rawValue + (l.cutArea ?? 0) - res.taken)) / l.rawValue }
      } catch {
        /* an outline the polygon library cannot cut: the plain value below */
      }
      const mpu = this.store.scaleFor(l.drawingId, l.layoutId, l.points).mpu
      return { ...l, cutouts, value: netAreaRaw({ points: l.points, cutouts }) * mpu * mpu * lineDepth(g, l) }
    }
    // dragged points drop the object, so the region is found by the points alone (as when saved)
    const mpu = this.store.scaleFor(l.drawingId, l.layoutId, points).mpu
    const area = () => (l.cutouts?.length ? netAreaRaw({ points, cutouts: l.cutouts }) : polygonArea(points))
    const value = isAreaKind(g?.kind) ? area() * mpu * mpu * lineDepth(g, l) : g?.kind === 'length' ? polylineLength(points) * mpu : l.value
    return { ...l, points, value }
  }

  private drawRegions(drawingId: string, layoutId: string, toS: (p: Pt) => Pt): void {
    const regions = this.store.scaleRegionsOf(drawingId, layoutId)
    if (!regions.length) return
    const ctx = this.ctx
    ctx.save()
    ctx.font = '600 11px system-ui, sans-serif'
    ctx.textBaseline = 'middle'
    const edit = this.session.state.editRegion
    for (const r of regions) {
      if (!this.showRegions && r.id !== edit?.id) continue
      const pts = (edit?.id === r.id && edit.points ? edit.points : r.polygon).map(toS)
      ctx.strokeStyle = REGION_COLOR
      ctx.fillStyle = hexA(REGION_COLOR, 0.035)
      ctx.lineWidth = 1.25
      ctx.setLineDash([6, 4])
      poly(ctx, pts, true)
      ctx.fill()
      ctx.stroke()
      ctx.setLineDash([])
      // label inside the top left corner of the frame (screen y grows down)
      const b = boxOf(pts)
      if (!b || b.maxX - b.minX < 24 || b.maxY - b.minY < 14) continue
      const text = t('scaleRegion.label', { name: scaleRegionName(r), scale: regionScaleText(this.store, r) })
      const w = Math.min(ctx.measureText(text).width + 10, b.maxX - b.minX - 4)
      const x = b.minX + 2
      const y = b.minY + 2
      ctx.fillStyle = r.notToScale ? hexA('#d32f2f', 0.9) : hexA(REGION_COLOR, 0.88)
      ctx.fillRect(x, y, w, 16)
      ctx.fillStyle = '#fff'
      ctx.save()
      ctx.beginPath()
      ctx.rect(x, y, w, 16)
      ctx.clip()
      ctx.fillText(text, x + 5, y + 8)
      ctx.restore()
    }
    ctx.restore()
  }

  private drawHandles(h: EditHandles, color: string, toS: (p: Pt) => Pt): void {
    const ctx = this.ctx
    ctx.save()
    ctx.lineWidth = 1.5
    for (const m of h.mids) {
      const q = toS(m.p)
      ctx.beginPath()
      ctx.arc(q.x, q.y, 3.5, 0, Math.PI * 2)
      ctx.fillStyle = 'rgba(255,255,255,0.75)'
      ctx.strokeStyle = color
      ctx.fill()
      ctx.stroke()
    }
    for (const v of h.vertices) {
      const q = toS(v)
      ctx.fillStyle = '#ffffff'
      ctx.strokeStyle = color
      ctx.fillRect(q.x - 4.5, q.y - 4.5, 9, 9)
      ctx.strokeRect(q.x - 4.5, q.y - 4.5, 9, 9)
    }
    ctx.restore()
  }

  /** The tag of a manual value over its point (screen px). */
  private manualTag(l: MeasureLine, g: DimensionGroup, at: Pt): { text: string; x: number; y: number; w: number } {
    const ctx = this.ctx
    ctx.save()
    ctx.font = MANUAL_FONT
    const text = `✎ ${fmt(l.value, 3)} ${t(`unit.${g.kind}`)}`
    const w = ctx.measureText(text).width + 12
    ctx.restore()
    return { text, x: at.x - w / 2, y: at.y - 30, w }
  }

  /** The tag and its leader as a callout target: the cursor on it shows the callout. */
  private manualItem(tag: { x: number; y: number; w: number }, at: Pt): CalloutItem {
    const { x, y, w } = tag
    const rect = [{ x, y }, { x: x + w, y }, { x: x + w, y: y + 20 }, { x, y: y + 20 }, { x, y }]
    return { strokes: [rect, [{ x: at.x, y: y + 20 }, at]], box: { minX: x, minY: y, maxX: x + w, maxY: at.y } }
  }

  /**
   * A manual value placed on the sheet: a dot in the group colour where it belongs and a white tag
   * "✎ 14.4 m²" over it, outlined in that colour (it has no geometry: the tag is all there is to see).
   */
  private drawManual(l: MeasureLine, g: DimensionGroup, state: LineState, at: Pt): void {
    const ctx = this.ctx
    ctx.save()
    ctx.globalAlpha = (state === 'dim' ? 0.35 : 1) * excludedFade(l, state)
    const halo = state === 'selected' || state === 'hover'
    ctx.font = MANUAL_FONT
    const { text, x, y, w } = this.manualTag(l, g, at)
    if (state === 'lit' || halo) {
      ctx.fillStyle = hexA(g.color, halo ? 0.45 : 0.3)
      ctx.beginPath()
      ctx.roundRect(x - 4, y - 4, w + 8, 28, 7)
      ctx.fill()
    }
    // leader from the tag down to the dot
    ctx.strokeStyle = g.color
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(at.x, y + 20)
    ctx.lineTo(at.x, at.y)
    ctx.stroke()
    dot(ctx, at, halo ? '#ffffff' : g.color, halo ? 5 : 3.5)
    if (halo) dot(ctx, at, g.color, 3.5)
    ctx.fillStyle = 'rgba(255,255,255,0.95)'
    ctx.strokeStyle = halo ? '#1b1f24' : g.color
    ctx.lineWidth = halo ? 2 : 1.5
    if (l.review) ctx.setLineDash([5, 3])
    ctx.beginPath()
    ctx.roundRect(x, y, w, 20, 4)
    ctx.fill()
    ctx.stroke()
    ctx.setLineDash([])
    ctx.fillStyle = '#1b1f24'
    ctx.textBaseline = 'middle'
    ctx.fillText(text, x + 6, y + 10)
    ctx.restore()
  }

  /**
   * Labels kept on the drawing (see `labels`): after the measurements, so they are on top. Not for the
   * selected one or the one under the cursor (they show their own value or callout), manual values (their
   * tag is their label) or measurements off the view; one that would cover a label drawn before is skipped.
   */
  private drawLabels(lines: readonly MeasureLine[], isLit: (groupId: string) => boolean, selected: ReadonlySet<string>, hoverId: string | undefined, toS: (p: Pt) => Pt): void {
    const ctx = this.ctx
    const { w: vw, h: vh } = this.viewSize
    const placed: LabelBox[] = []
    const numbers = lineNumbers(this.store.project.lines)
    ctx.save()
    ctx.font = LABEL_FONT
    for (const l of lines) {
      const g = this.store.group(l.groupId)
      if (!g || !l.points.length || l.method === 'manual' || !isLit(g.id) || selected.has(l.id) || l.id === hoverId) continue
      const text = labelText(l, g, numbers.get(l.id), this.labels.names)
      const at = toS(labelAnchor(l, g))
      if (at.x < -50 || at.y < -20 || at.x > vw + 50 || at.y > vh + 20) continue
      const w = Math.min(ctx.measureText(text).width, LABEL_MAX_W) + 10
      // a count's label goes over its marker, a length's above its line, an area's in its middle
      const dy = g.kind === 'count' ? -((g.marker ?? DEFAULT_MARKER).size / 2) - 12 : g.kind === 'length' ? -14 : 0
      const box = { x: at.x - w / 2, y: at.y + dy - 10, w, h: 20 }
      if (placed.some(b => b.x < box.x + box.w && box.x < b.x + b.w && b.y < box.y + box.h && box.y < b.y + b.h)) continue
      placed.push(box)
      ctx.fillStyle = 'rgba(255,255,255,0.9)'
      ctx.strokeStyle = g.color
      ctx.lineWidth = 1
      if (l.review) ctx.setLineDash([4, 3])
      ctx.beginPath()
      ctx.roundRect(box.x, box.y, box.w, box.h, 4)
      ctx.fill()
      ctx.stroke()
      ctx.setLineDash([])
      ctx.fillStyle = '#1b1f24'
      ctx.textBaseline = 'middle'
      ctx.fillText(ellipsis(ctx, text, LABEL_MAX_W), box.x + 5, box.y + 10)
    }
    ctx.restore()
  }

  /**
   * States: `dim` — outside the selected groups; `normal` — nothing selected; `lit` — in the selected
   * group / folder (thicker, with a glow); `hover` — under the cursor; `selected` — in the table.
   * `markers` — draw a count's markers where no counted object stands for its point.
   */
  private drawLine(l: MeasureLine, g: DimensionGroup, state: LineState, toS: (p: Pt) => Pt, counted?: CountedObjects, markers = true): void {
    const { color, kind } = g
    const ctx = this.ctx
    const pts = l.points.map(toS)
    if (!pts.length) return
    if (l.method === 'manual') return this.drawManual(l, g, state, pts[0])
    ctx.save()
    ctx.globalAlpha = (state === 'dim' ? 0.3 : 1) * excludedFade(l, state)
    ctx.lineJoin = 'round'
    const width = { dim: 1.5, normal: 2.5, lit: 3.5, hover: 4.5, selected: 4.5 }[state]
    // not accepted after a revision: touched by the changes — yellow halo; untouched — dashed
    if (l.review === 'check' || l.review === 'invalid') {
      ctx.save()
      ctx.globalAlpha = state === 'dim' ? 0.5 : 0.85
      ctx.strokeStyle = l.review === 'invalid' ? '#ff5a4e' : '#ffd400'
      ctx.lineWidth = width + 8
      if (kind === 'count') for (const q of pts) (ctx.beginPath(), ctx.arc(q.x, q.y, 11, 0, Math.PI * 2), ctx.stroke())
      else (poly(ctx, pts, isAreaKind(kind)), ctx.stroke())
      ctx.restore()
    }
    // glow of a highlighted measurement: a wide translucent stroke of its colour underneath
    const glow = state === 'lit' ? 0.35 : state === 'hover' || state === 'selected' ? 0.5 : 0
    const glowW = state === 'lit' ? 7 : 10
    const halo = state === 'selected' || state === 'hover'
    if (kind === 'count' && counted) {
      // the counted objects themselves: their linework in the group colour
      const items = counted.screen.filter((it): it is CalloutItem => !!it)
      const w = { dim: 1.25, normal: 2, lit: 2.75, hover: 3.25, selected: 3.25 }[state]
      ctx.lineCap = 'round'
      const strokeAll = (style: string, lw: number) => {
        ctx.strokeStyle = style
        ctx.lineWidth = lw
        ctx.beginPath()
        for (const it of items) for (const st of it.strokes) st.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)))
        ctx.stroke()
      }
      if (glow) strokeAll(hexA(color, glow), w + glowW)
      if (halo) strokeAll('#ffffff', w + 3)
      if (l.review) ctx.setLineDash([7, 5])
      strokeAll(color, w)
      ctx.setLineDash([])
    }
    if (kind === 'count') {
      const m = g.marker ?? DEFAULT_MARKER
      const k = { dim: 0.85, normal: 1, lit: 1.15, hover: 1.35, selected: 1.3 }[state]
      // a counted object is shown by itself (also while measuring); a marker only where no object is found
      const marked = markers ? pts.filter((_, i) => !counted?.world[i]) : []
      if (glow) {
        ctx.save()
        ctx.fillStyle = hexA(color, glow)
        for (const q of marked) (ctx.beginPath(), ctx.arc(q.x, q.y, (m.size * k) / 2 + glowW / 2, 0, Math.PI * 2), ctx.fill())
        ctx.restore()
      }
      if (l.review) ctx.setLineDash([7, 5])
      for (const q of marked) drawMarker(ctx, m.shape, q, m.size * k, color, { halo })
      if (state === 'selected' && pts.length > 1 && l.id !== this.hover?.id) label(ctx, `${pts.length} ${t('unit.count')}`, pts[0], color, -12)
    } else {
      const closed = isAreaKind(kind)
      // an area with cut-outs: what is left of it (holes and notches), filled even-odd
      const shapes = closed && l.cutouts?.length ? lineShapes(l) : undefined
      const path = () => {
        if (!shapes) return poly(ctx, pts, closed)
        ctx.beginPath()
        for (const sh of shapes) for (const ring of [sh.outer, ...sh.holes]) {
          ring.map(toS).forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
          ctx.closePath()
        }
      }
      if (glow) {
        ctx.strokeStyle = hexA(color, glow)
        ctx.lineWidth = width + glowW
        path()
        ctx.stroke()
      }
      if (halo) {
        ctx.strokeStyle = '#ffffff'
        ctx.lineWidth = width + 3
        path()
        ctx.stroke()
      }
      if (l.review) ctx.setLineDash([7, 5])
      ctx.strokeStyle = color
      ctx.lineWidth = width
      path()
      if (closed) {
        ctx.fillStyle = hexA(color, { dim: 0.06, normal: 0.22, lit: 0.3, hover: 0.38, selected: 0.32 }[state])
        ctx.fill('evenodd')
      }
      ctx.stroke()
      // the outline as it was measured, where cut-outs took parts of it away: thin dashes
      if (shapes && (state === 'selected' || state === 'hover')) {
        ctx.save()
        ctx.setLineDash([3, 4])
        ctx.lineWidth = 1
        ctx.strokeStyle = CUT_COLOR
        for (const c of l.cutouts!) {
          poly(ctx, c.map(toS), true)
          ctx.stroke()
        }
        ctx.restore()
      }
      // the value of the selected measurement (the callout shows it while the cursor is on it)
      if (state === 'selected' && l.id !== this.hover?.id) {
        const at = closed ? centroid(l.points) : l.points[Math.floor(l.points.length / 2)]
        label(ctx, `${fmt(l.value, 3)} ${t(`unit.${kind}`)}`, toS(at), color)
      }
    }
    ctx.restore()
  }
}

type LineState = 'dim' | 'normal' | 'lit' | 'hover' | 'selected'

/** A label's box on the screen (px). */
interface LabelBox {
  x: number
  y: number
  w: number
  h: number
}

const MANUAL_FONT = '600 12px system-ui, sans-serif'
const LABEL_FONT = '600 11px system-ui, sans-serif'
const LABEL_MAX_W = 220

const PAD = 6
const ROW_H = 16
const SWATCH_W = 14
const CALLOUT_MAX_W = 320

function font(r: CalloutRow): string {
  return r.style === 'title' ? '600 12px system-ui, sans-serif' : '12px system-ui, sans-serif'
}

/** The text cut to `max` px with an ellipsis. */
function ellipsis(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= max) lo = mid
    else hi = mid - 1
  }
  return `${text.slice(0, lo)}…`
}

/** AutoCAD-like snap markers: square — end, triangle — middle, circle — centre, ✕ — intersection… */
function drawSnapMarker(ctx: CanvasRenderingContext2D, p: Pt, kind: string): void {
  const r = 7
  ctx.save()
  ctx.strokeStyle = '#00e676'
  ctx.lineWidth = 2
  ctx.beginPath()
  switch (kind) {
    case 'end':
      ctx.rect(p.x - r, p.y - r, 2 * r, 2 * r)
      break
    case 'mid':
      ctx.moveTo(p.x, p.y - r)
      ctx.lineTo(p.x + r, p.y + r * 0.8)
      ctx.lineTo(p.x - r, p.y + r * 0.8)
      ctx.closePath()
      break
    case 'center':
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
      break
    case 'quadrant':
      ctx.moveTo(p.x, p.y - r)
      ctx.lineTo(p.x + r, p.y)
      ctx.lineTo(p.x, p.y + r)
      ctx.lineTo(p.x - r, p.y)
      ctx.closePath()
      break
    case 'intersection':
      ctx.moveTo(p.x - r, p.y - r)
      ctx.lineTo(p.x + r, p.y + r)
      ctx.moveTo(p.x + r, p.y - r)
      ctx.lineTo(p.x - r, p.y + r)
      break
    case 'insertion':
      ctx.rect(p.x - r, p.y - r, r, r)
      ctx.rect(p.x, p.y, r, r)
      break
    case 'perpendicular':
      ctx.moveTo(p.x - r, p.y - r)
      ctx.lineTo(p.x - r, p.y + r)
      ctx.lineTo(p.x + r, p.y + r)
      ctx.moveTo(p.x - r, p.y)
      ctx.lineTo(p.x, p.y)
      ctx.lineTo(p.x, p.y + r)
      break
    case 'tangent':
      ctx.arc(p.x, p.y, r * 0.7, 0, Math.PI * 2)
      ctx.moveTo(p.x - r, p.y - r)
      ctx.lineTo(p.x + r, p.y - r)
      break
    default: // nearest: hourglass
      ctx.moveTo(p.x - r, p.y - r)
      ctx.lineTo(p.x + r, p.y - r)
      ctx.lineTo(p.x - r, p.y + r)
      ctx.lineTo(p.x + r, p.y + r)
      ctx.closePath()
  }
  ctx.stroke()
  ctx.restore()
}

function poly(ctx: CanvasRenderingContext2D, pts: Pt[], closed: boolean): void {
  ctx.beginPath()
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
  if (closed) ctx.closePath()
}

function dot(ctx: CanvasRenderingContext2D, p: Pt, color: string, r: number): void {
  ctx.beginPath()
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()
}

function label(ctx: CanvasRenderingContext2D, text: string, at: Pt, color: string, dy = 0): void {
  ctx.save()
  ctx.font = '600 12px system-ui, sans-serif'
  const w = ctx.measureText(text).width + 10
  const x = at.x - w / 2
  const y = at.y + dy - 10
  ctx.fillStyle = 'rgba(255,255,255,0.92)'
  ctx.strokeStyle = color
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.roundRect(x, y, w, 20, 4)
  ctx.fill()
  ctx.stroke()
  ctx.fillStyle = '#1b1f24'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, x + 5, y + 10)
  ctx.restore()
}

function hexA(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`
}

/** A measurement left out of the totals is drawn faint, unless it is under the cursor or selected. */
function excludedFade(l: MeasureLine, state: LineState): number {
  return l.excluded && state !== 'hover' && state !== 'selected' ? 0.45 : 1
}
