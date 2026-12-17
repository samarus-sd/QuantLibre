// CadEngine implementation on top of mlightcad (cad-simple-viewer + data-model, MIT).
// All knowledge of the mlightcad API is confined to this folder.
import {
  acapNotificationCenter,
  AcApDocManager,
  AcApFontUtil,
  AcApI18n,
  AcApLayerService,
  AcApSettingManager,
  AcApUcsService,
  AcEdOpenMode,
  AcEdViewMode,
  AcEdPreviewJig,
  AcEdPromptPointOptions,
  AcEdPromptStatus,
  type AcTrView2d,
  eventBus
} from '@mlightcad/cad-simple-viewer'
import {
  AcDb2dPolyline,
  AcDb3dSolid,
  AcDb3PointAngularDimension,
  AcDbAlignedDimension,
  AcDbArc,
  AcDbBlockReference,
  acdbBuildSpatialClipUserData,
  AcDbCircle,
  AcDbDimension,
  AcDbDynBlockReference,
  AcDbEllipse,
  acdbIsAnonymousUserBlockName,
  AcDbRotatedDimension,
  AcDbSpline,
  type AcDbDatabase,
  type AcDbEntity,
  AcDbHatch,
  acdbHostApplicationServices,
  AcDbLine,
  AcDbMInsertBlock,
  AcDbOsnapMode,
  acdbOsnapModesToMask,
  AcDbPolyline,
  AcDbRegion,
  AcDbSurface,
  AcDbViewport,
  AcGeBox2d,
  AcGePoint3d,
  type AcDbProgressdEventArgs
} from '@mlightcad/data-model'

import { type Affine, apply, compose, fromMatrix4, IDENTITY } from '../../core/affine'
import { arcAnglesThrough, arcSweep, type Box, type BulgeVertex, circlePoints, polygonArea, regionParts, type RingPart, similarityOf, tessellateBulgePolyline, uniqueRings } from '../../core/geometry'
import type { Pt } from '../../core/model'
import type {
  BlockCountOptions,
  BlockCountResult,
  CadEngine,
  CadEngineInfo,
  CadEvent,
  CadFont,
  CadFontChoice,
  CadGeometry,
  ObjectGeometry,
  CadLayer,
  CadLayout,
  ComparisonDisplay,
  EngineNotice,
  GetPointOptions,
  LineworkPart,
  OpenedDrawing,
  OpenProgress,
  PdfPage,
  PdfPageRequest,
  PickedObject,
  PickOptions,
  PointResult,
  SheetViewport,
  CadLayerNode,
  SnapMode,
  SnapResult,
  SolidStats,
  XrefAttachResult,
  XrefFileSource
} from '../engine'
import { CadError } from '../engine'
import { exportDrawingPage } from './pdfExport'
import { addPicture, EMPTY_DXF } from './paged'
import type { PdfPageImport } from './pdfImport'
import { pdfViewportIds, type PdfViewportScale } from '../../core/pdfPage'
import { drawingKind, pdfPageName, PICTURE_SHEET_NAME } from '../../core/fileKinds'
import { dropPrefetched, prefetchParse, registerDwgParser, setParsedListener, type ParsedXref } from './parsers'
import { cacheInfo, clearParsed } from './parseCache'
import { drawingDigest, paperViewport } from './digest'
import { proximity } from './proximity'
import { clipGeometry, pickedPart } from './clipGeometry'
import { type ClipRegion, mapRegion, visibleIn } from '../../core/clip'
import type { DrawingDigest } from '../../core/revisions'
import { parseTypedPoint } from '../../core/typedPoint'
import { chooseSnap, intersectionsNear, type SnapGeom, type SnapKind, type SnapPoint, snapPointsFrom, snapPointsOf } from '../../core/snap'
import { bindXref, bindXrefInto, clearXrefDatabases, hasXrefDatabase, listXrefs, readSecondaryDatabase, readXrefDatabase } from './xref'
import { fontKey, spelledFontMapping } from '../fontNames'

export interface MlightcadOptions {
  /** Where the worker bundles are served (same origin). */
  workersUrl: string
  /** Fonts / templates repository. Fonts are only downloaded; drawings are never uploaded. */
  assetsBaseUrl: string
  /** Build the drawing geometry in web workers instead of the main thread. */
  drawInWorkers?: boolean
  /** Convert entities in portions: the page stays responsive, the view can move while the rest is drawn. */
  progressive?: boolean
}

const MAX_NESTING = 16
/** Ring points of a hatch beyond which its edges are not snapped to (a fill traced from a picture). */
const MAX_SNAP_RING_POINTS = 4000
/** Objects examined for snap points around the cursor. */
const MAX_SNAP_OBJECTS = 30

const SNAP_TO_ACDB: Record<SnapMode, AcDbOsnapMode> = {
  end: AcDbOsnapMode.EndPoint,
  mid: AcDbOsnapMode.MidPoint,
  center: AcDbOsnapMode.Center,
  quadrant: AcDbOsnapMode.Quadrant,
  intersection: AcDbOsnapMode.Intersection,
  nearest: AcDbOsnapMode.Nearest,
  perpendicular: AcDbOsnapMode.Perpendicular,
  tangent: AcDbOsnapMode.Tangent,
  insertion: AcDbOsnapMode.Insertion
}
/** External references inside external references are loaded this deep. */
const MAX_XREF_DEPTH = 8
const MAX_OUTLINES = 5000
const MAX_PICK_CHILDREN = 40
/** How often the engine checks whether a just opened drawing is ready to be framed (`AcEdConditionWaiter`). */
const OPEN_FIT_POLL_MS = 300
/** Longest wait for the view before binding an xref anyway: a stuck drawing pass must not block the queue. */
const XREF_WAIT_MS = 10 * 60000
/** Parts of one object drawn as its highlight (a block with thousands of lines is cut). */
const MAX_OBJECT_PARTS = 2000
/** Options offered by Tab under one cursor position. */
const MAX_PICK_OPTIONS = 24

/** A PDF or a picture open in place of a drawing (`MlightcadEngine.paged`). */
interface Paged {
  kind: 'pdf' | 'image'
  name: string
  data: ArrayBuffer
  /** Labels the PDF gives its pages, one per page offered (undefined: none, or the page number itself). */
  labels: (string | undefined)[]
  /** Page shown or being prepared, 1-based. */
  page: number
  /** The last attempt to show `page` failed and nothing is shown: asking for it again tries again. */
  failed?: boolean
  /** Layers the user switched off: every page is a new document, they stay off on the next page. */
  hiddenLayers: Set<string>
}

/** An object under the cursor, see collectCandidates(). */
interface Candidate {
  ent: AcDbEntity
  chain: ChainLink[]
  leaf?: AcDbEntity
  /** Pick point / leaf centre in the coordinates of the hit (model space through a viewport). */
  at: Pt
  local: Pt
  map?: (q: Pt) => Pt
  /** The viewport the object was picked through (paper sheets). */
  viewportId?: string
}

interface ChainLink {
  ref: AcDbBlockReference
  /** Maps coordinates of the referenced block definition to the space of the top-level hit. */
  xf: Affine
}

class PointJig extends AcEdPreviewJig<AcGePoint3d> {
  constructor(
    view: AcTrView2d,
    private readonly cb: (p: Pt) => void
  ) {
    super(view)
  }
  override get entity() {
    return null
  }
  update(p: AcGePoint3d): void {
    this.cb({ x: p.x, y: p.y })
  }
}

function kindOf(v: string | undefined): 'shx' | 'ttf' | undefined {
  if (!v) return undefined
  if (v === 'shx' || /\.shx$/i.test(v)) return 'shx'
  if (v === 'mesh' || /\.(ttf|ttc|otf|woff2?)$/i.test(v)) return 'ttf'
  return undefined
}

/** Engine progress event → the app's stage: file fetch, DWG parse, conversion of tables / blocks / entities, scene. */
function progressOf(e: AcDbProgressdEventArgs): OpenProgress {
  const percent = Number.isFinite(e.percentage) ? Math.max(0, Math.min(100, e.percentage)) : undefined
  if (e.stage === 'FETCH_FILE') return { stage: e.subStageStatus === 'END' && percent === 100 ? 'render' : 'read', percent }
  switch (e.subStage) {
    case undefined:
    case 'START':
    case 'PARSE':
      return { stage: 'parse', percent }
    case 'END':
      return { stage: 'render', percent }
    default:
      return { stage: 'convert', percent }
  }
}

export class MlightcadEngine implements CadEngine {
  readonly info: CadEngineInfo = {
    name: 'mlightcad cad-simple-viewer',
    version: '1.8.8',
    licenses: [
      { component: '@mlightcad/cad-simple-viewer, three-renderer, data-model', license: 'MIT' },
      { component: '@mlightcad/libredwg-web, libredwg-converter (DWG parser, LibreDWG)', license: 'GPL-3.0' },
      { component: '@mlightcad/cad-pdf-plugin (PDF import: entity builder)', license: 'MIT' },
      { component: 'PDFium (PDF reading; with FreeType, HarfBuzz, ICU, libjpeg-turbo, OpenJPEG, Little CMS, libpng, zlib and others: licenses/pdfium.txt)', license: 'BSD-3-Clause; the libraries BSD-style, MIT, FreeType, ICU, IJG, zlib, Apache-2.0' },
      { component: 'three.js', license: 'MIT' }
    ],
    formats: ['dwg', 'dxf', 'pdf', 'png', 'jpg']
  }

  private mgr!: AcApDocManager
  private listeners = new Map<CadEvent, Set<(a?: unknown) => void>>()
  private _isOpen = false
  /** Operations that use the documents or the global working database run one after another. */
  private queue: Promise<unknown> = Promise.resolve()

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => undefined)
    return run
  }
  /** Closing the previous drawing: its layout switches are not the app's business. */
  private closing = false
  /** Block definition → does it (transitively) contain the target definition; per target. */
  private reachCache?: { db: AcDbDatabase; map: Map<string, Map<string, boolean>> }
  /** Dimension block name → dimension; rebuilt for each drawing and after loading an xref. */
  private dimIndex?: { db: AcDbDatabase; map: Map<string, AcDbDimension> }

  constructor(private readonly opts: MlightcadOptions) {}

  async init(container: HTMLElement): Promise<void> {
    registerDwgParser(`${this.opts.workersUrl}libredwg-parser-worker.js`)
    // Our own UI replaces the viewer chrome.
    AcApSettingManager.instance.apply(
      {
        isShowCommandLine: false,
        isShowToolbar: false,
        isShowShortCutToolbar: false,
        isShowRibbon: false,
        isShowCoordinate: false,
        isShowEntityInfo: false,
        isShowStats: false,
        isShowLanguageSelector: false,
        // the view cube (orbiting 3D views, since 1.8.4) would cover our view toolbar; drawings are shown flat
        isShowViewCubeCompass: false,
        hideTouchPointTutorial: true
      } as never,
      { persist: false }
    )
    const mgr = AcApDocManager.createInstance({
      container,
      autoResize: true,
      baseUrl: this.opts.assetsBaseUrl,
      useMainThreadDraw: !this.opts.drawInWorkers,
      builtinOpenFileDialog: false,
      // the engine's own toolbar and dock palettes (on by default since 1.8): the app has its own
      simpleUi: false,
      webworkerFileUrls: {
        mtextRender: `${this.opts.workersUrl}mtext-renderer-worker.js`,
        dwgParser: `${this.opts.workersUrl}libredwg-parser-worker.js`
      }
    })
    if (!mgr) throw new Error('mlightcad: viewer could not be created')
    this.mgr = mgr
    const view = this.view
    // The engine's own hover highlight (after a ~0.5 s pause) and click selection: we pick and
    // highlight objects ourselves (pickAt + overlay), so they only show stray green highlights.
    view.entitySelectionEnabled = false
    view.events.viewChanged.addEventListener(() => this.emit('viewChanged'))
    view.events.mouseMove.addEventListener(a => this.emit('cursor', { x: a.x, y: a.y }))
    // fonts: missing ones found while drawing, fonts loaded or added
    for (const ev of ['missed-data-changed', 'fonts-not-found', 'fonts-not-loaded'] as const) eventBus.on(ev, () => this.emit('fontsChanged'))
    // a missing font in a spelling not seen before ("Arial Black" after "arial black"): give it the replacement
    eventBus.on('font-not-found', (a: { fontName?: string }) => {
      this.hideFontWarnings()
      this.emit('fontsChanged')
      const name = a?.fontName
      if (!name || this.fontSpellings.has(name)) return
      this.fontSpellings.add(name)
      if (Object.prototype.hasOwnProperty.call(this.fontMap, fontKey(name))) this.scheduleFontMapping()
    })
    eventBus.on('fonts-not-found', () => this.hideFontWarnings())
    try {
      acapNotificationCenter().subscribe?.(() => {
        this.hideFontWarnings()
        this.applyNoticeLabels()
      })
    } catch {
      /* no centre: nothing to hide */
    }
    acdbHostApplicationServices().layoutManager.events.layoutSwitched.addEventListener(() => {
      if (this.closing) return
      this.turnView()
      this.emit('layoutChanged')
      this.emit('viewChanged')
    })
  }

  private get view(): AcTrView2d {
    return this.mgr.curView
  }
  private get db(): AcDbDatabase {
    return this.mgr.curDocument.database
  }
  get isOpen(): boolean {
    return this._isOpen
  }

  setUiLocale(locale: string, texts: Record<string, string> = {}): void {
    try {
      AcApI18n.setCurrentLocale(locale as never)
    } catch {
      /* locale not provided by the engine: keep its current one */
    }
    // our translations of what the engine shows go over its own texts of that locale
    type Tree = { [k: string]: string | Tree }
    const tree: Tree = {}
    for (const [path, text] of Object.entries(texts)) {
      const parts = path.split('.')
      let node = tree
      for (const p of parts.slice(0, -1)) node = (typeof node[p] === 'object' ? node[p] : (node[p] = {})) as Tree
      node[parts[parts.length - 1]] = text
    }
    if (Object.keys(tree).length)
      try {
        AcApI18n.mergeLocaleMessage(locale as never, { main: tree })
      } catch {
        /* an engine without this registry: its texts stay as they are */
      }
    this.uiTexts = texts
    this.applyNoticeLabels()
  }

  /** What `setUiLocale` was last given: the notification centre may be built after it. */
  private uiTexts: Record<string, string> = {}

  /** The notification centre reads its labels only when built and when its panel opens, and its backdrop label is fixed English. */
  private applyNoticeLabels(): void {
    const title = this.uiTexts['notification.center.title']
    const close = this.uiTexts['notification.center.close']
    for (const el of document.querySelectorAll<HTMLElement>('.ml-ui-notification-center__bell, .ml-ui-notification-center__panel')) {
      if (!title) break
      if (el.classList.contains('ml-ui-notification-center__bell')) el.title = title
      el.setAttribute('aria-label', title)
    }
    if (close)
      for (const el of document.querySelectorAll('.ml-ui-notification-center__backdrop')) el.setAttribute('aria-label', close)
  }

  /** Our messages in the engine's notification centre, by key. */
  private notices = new Map<string, { id: string; text: string; doc: unknown }>()
  /** Replacements by font key, as the app chose them. */
  private fontMap: Record<string, string> = {}
  /** Every spelling of a font name met in this session; it only grows, so the engine's table does not flip back and forth. */
  private fontSpellings = new Set<string>()
  /** The table last given to the engine (JSON), to redraw only when it changes. */
  private appliedFontMapping = ''
  private fontMappingTimer?: ReturnType<typeof setTimeout>

  /**
   * The engine posts a "Font Not Found" warning per font and per spelling; the app reports missing fonts
   * in one message of its own (`notify`). Errors (a font that failed to download) stay.
   */
  private hideFontWarnings(): void {
    if (this.fontWarningsQueued) return
    this.fontWarningsQueued = true
    // after the engine's own listener has added its message, and outside the centre's change loop
    queueMicrotask(() => {
      this.fontWarningsQueued = false
      try {
        acapNotificationCenter().removeWhere(x => x.source === 'font-missed' && x.type === 'warning')
      } catch {
        /* no centre */
      }
    })
  }
  private fontWarningsQueued = false

  notify(n: EngineNotice): void {
    try {
      const center = acapNotificationCenter()
      const doc = this.mgr.curDocument
      const text = JSON.stringify([n.kind, n.title, n.message ?? '', (n.actions ?? []).map(a => a.label)])
      const had = n.key ? this.notices.get(n.key) : undefined
      // the same message for the same document: still shown, or dismissed by the user — not again
      if (had && had.text === text && had.doc === doc) return
      if (had && center.notifications.some(x => x.id === had.id)) center.remove(had.id)
      const id = center.add({
        type: n.kind,
        title: n.title,
        message: n.message,
        persistent: true,
        actions: n.actions?.map(x => ({ label: x.label, action: x.run, primary: x.primary }))
      })
      if (n.key && id) this.notices.set(n.key, { id, text, doc })
    } catch (e) {
      console.warn('notification', e)
    }
  }

  dismissNotification(key: string): void {
    const had = this.notices.get(key)
    if (!had) return
    this.notices.delete(key)
    try {
      acapNotificationCenter().remove(had.id)
    } catch {
      /* gone with its document */
    }
  }

  on(ev: CadEvent, cb: (arg?: unknown) => void): () => void {
    let s = this.listeners.get(ev)
    if (!s) this.listeners.set(ev, (s = new Set()))
    s.add(cb)
    return () => s!.delete(cb)
  }
  private emit(ev: CadEvent, arg?: unknown) {
    this.listeners.get(ev)?.forEach(cb => cb(arg))
  }

  /** Counts opens asked for and `interruptWaits` calls: binding that waits for the view gives way to them. */
  private interrupts = 0

  open(fileName: string, data: ArrayBuffer, onProgress?: (p: OpenProgress) => void, xrefs?: XrefFileSource, layoutId?: string): Promise<OpenedDrawing> {
    this.cancelInput()
    this.interrupts++
    return this.exclusive(() => this.openNow(fileName, data, onProgress, xrefs, layoutId))
  }

  // ------------------------------------------------------------------ PDF files and pictures
  private paged?: Paged
  /** What the PDF page shown brought besides its entities: layers, layer tree, viewport scales. */
  private pdfPage?: PdfPageImport

  private async openPagedNow(kind: 'pdf' | 'image', fileName: string, data: ArrayBuffer, onProgress?: (p: OpenProgress) => void, layoutId?: string): Promise<OpenedDrawing> {
    await this.closeAll()
    onProgress?.({ stage: 'read' })
    let labels: (string | undefined)[] = [undefined]
    let pagesLeftOut = 0
    if (kind === 'pdf') {
      const info = await (await pdfImporter()).readPdfPages(data)
      if (!info.count) throw new CadError('pdfNoPages')
      pagesLeftOut = info.total - info.count
      labels = Array.from({ length: info.count }, (_, i) => {
        const label = info.labels?.[i]?.trim().slice(0, 100) || undefined
        return label === String(i + 1) ? undefined : label
      })
    }
    const paged: Paged = { kind, name: fileName, data, labels, page: 1, hiddenLayers: new Set() }
    const at = this.pagedLayouts(paged).findIndex(p => p.id === layoutId)
    paged.page = at >= 0 ? at + 1 : 1
    this.paged = paged
    try {
      await this.showPaged(paged, paged.page, onProgress)
    } catch (e) {
      // nothing is shown: the sheets of this file are not offered
      if (this.paged === paged) this.paged = undefined
      throw e instanceof CadError ? e : new CadError('pageFailed', { page: this.pagedLayouts(paged)[paged.page - 1].name }, { cause: e })
    }
    const layouts = this.pagedLayouts(paged)
    return { insUnits: 4, layouts, activeLayoutId: layouts[paged.page - 1].id, missingXrefs: [], ...(pagesLeftOut > 0 ? { pagesLeftOut } : {}) }
  }

  /** The sheets of a PDF (its pages) or of a picture. */
  private pagedLayouts(paged: Paged): CadLayout[] {
    if (paged.kind === 'image') return [{ id: 'picture', name: PICTURE_SHEET_NAME, isModel: false }]
    return paged.labels.map((label, i) => ({ id: `page-${i + 1}`, name: pdfPageName(i + 1, label), isModel: false }))
  }

  /** Put a page of a PDF (or the picture) into a new empty document and show it. */
  private async showPaged(paged: Paged, page: number, onProgress?: (p: OpenProgress) => void): Promise<void> {
    await this.closeAll()
    // the empty document's own layout switches are not a change of sheet for the app
    this.closing = true
    try {
      const blank = new TextEncoder().encode(EMPTY_DXF)
      const ok = await this.mgr.openDocument('page.dxf', blank.buffer as ArrayBuffer, { mode: AcEdOpenMode.Review })
      if (!ok) throw new Error(`mlightcad: cannot open ${paged.name}`)
      onProgress?.({ stage: 'convert' })
      if (paged.kind === 'pdf') this.pdfPage = await (await pdfImporter()).importPdfPage(this.mgr.context, paged.data, page)
      else await addPicture(this.db, paged.name, paged.data)
      const svc = new AcApLayerService(this.db)
      for (const name of paged.hiddenLayers) if (this.db.tables.layerTable.getAt(name)) svc.setLayerOn(name, false)
    } finally {
      this.closing = false
    }
    if (this.paged !== paged) return
    onProgress?.({ stage: 'render', percent: 100 })
    this._isOpen = true
    // a PDF page is read in a worker and put in while the empty document is still being laid out: the view
    // misses those objects until it is drawn again
    if (paged.kind === 'pdf') void this.regenWhenIdle().then(() => this.redrawFor(3000))
    // layoutSwitched of the new document was suppressed by `closing`
    this.turnView()
    void this.trackOpenFit()
    this.emit('contentChanged')
  }

  interruptWaits(): void {
    this.interrupts++
  }

  /**
   * Parse the files of these external references in parser workers while the drawing that names them is
   * converted on the main thread: attaching them later takes the parsed result. Files already read in this
   * session and unloaded references are skipped. Fire and forget.
   */
  private readAhead(found: ParsedXref[], source: XrefFileSource): void {
    for (const x of found) {
      if (x.unloaded) continue
      void (async () => {
        const file = await source(x.name, x.path).catch(() => undefined)
        if (!file || (await hasXrefDatabase(file.fileName, file.data))) return
        await prefetchParse(file.fileName, file.data)
      })()
    }
  }

  /** One drawing at a time: otherwise every open adds a document session that stays in memory, and
   *  right after the open the current document may still be another one (layouts of an empty template). */
  private async closeAll(): Promise<void> {
    this.closing = true
    try {
      this.clearComparison()
      for (const d of [...this.mgr.documents]) await this.mgr.closeDocument(d)
    } finally {
      this.closing = false
    }
    this._isOpen = false
    this.pdfPage = undefined
  }

  private async openNow(fileName: string, data: ArrayBuffer, onProgress?: (p: OpenProgress) => void, xrefs?: XrefFileSource, layoutId?: string): Promise<OpenedDrawing> {
    dropPrefetched()
    this.missedSeen.clear() // fonts of the previous drawing
    this.turns.clear() // a new drawing is shown unrotated
    this.pendingNested.clear() // nested references waiting for a file belong to the previous drawing
    this.paged = undefined
    const kind = drawingKind(fileName)
    if (kind === 'pdf' || kind === 'image') return this.openPagedNow(kind, fileName, data, onProgress, layoutId)
    await this.closeAll()
    // progress of this open: the engine's own overlay is hidden by the app's CSS, its events drive the app's bar
    const onEvent = (e: AcDbProgressdEventArgs) => onProgress?.(progressOf(e))
    if (onProgress) eventBus.on('open-file-progress', onEvent)
    // The engine may transfer the buffer to a worker: give it a copy, keep ours intact.
    // the references named by the drawing are parsed ahead as soon as its own parse is done
    if (xrefs) setParsedListener(found => this.readAhead(found, xrefs))
    let ok: boolean
    try {
      ok = await this.mgr.openDocument(fileName, data.slice(0), { mode: AcEdOpenMode.Review, progressiveRendering: !!this.opts.progressive })
    } finally {
      setParsedListener(undefined)
      if (onProgress) eventBus.off('open-file-progress', onEvent)
    }
    if (!ok) throw new Error(`mlightcad: cannot open ${fileName}`)
    this._isOpen = true
    void this.trackOpenFit()
    this.emit('contentChanged')
    const layouts = this.dbLayouts()
    const listed = listXrefs(this.db)
    const missingXrefs = listed.filter(x => !x.resolved && !x.unloaded).map(x => ({ name: x.blockName, path: x.pathName }))
    const unloadedXrefs = listed.filter(x => x.unloaded).map(x => x.blockName)
    return { insUnits: this.db.insunits ?? 0, layouts, activeLayoutId: this.spaceId(), missingXrefs, unloadedXrefs }
  }

  /**
   * After open the engine frames the whole drawing by itself once its objects are converted
   * (`zoomToFitDrawing`, polled every 300 ms) — and would undo a view the app set meanwhile (zoom to a
   * measurement, a kept view). That view is applied again once the engine's framing is done.
   */
  private openFit?: { pending?: { box: Box; margin: number } }
  private async trackOpenFit(): Promise<void> {
    const st: { pending?: { box: Box; margin: number } } = {}
    this.openFit = st
    try {
      await this.view.waitUntilIdle(30000)
    } catch {
      /* the view went away */
    }
    await new Promise(r => setTimeout(r, OPEN_FIT_POLL_MS + 100))
    if (this.openFit !== st) return // another drawing opened meanwhile
    this.openFit = undefined
    if (!st.pending || !this._isOpen) return
    this.zoomBox(st.pending.box, st.pending.margin)
    this.emit('viewChanged')
  }

  // ------------------------------------------------------------------ xrefs
  attachXref(name: string, fileName: string, data: ArrayBuffer, nested?: XrefFileSource): Promise<XrefAttachResult> {
    const asked = this.interrupts
    return this.exclusive(async () => {
      // references inside this file are parsed ahead while it is converted
      if (nested) setParsedListener(found => this.readAhead(found, nested))
      try {
        return await this.attachXrefNow(name, fileName, data, asked, nested)
      } finally {
        setParsedListener(undefined)
      }
    })
  }

  /**
   * Nested references whose file was missing when their outer reference was loaded: their (empty) block in the
   * open drawing and the outer reference whose inserts show it, by the nested reference's name (lower case).
   */
  private pendingNested = new Map<string, { hostBlock: string; outer: string; path: string }[]>()

  private async attachXrefNow(name: string, fileName: string, data: ArrayBuffer, asked: number, nested?: XrefFileSource): Promise<XrefAttachResult> {
    const target = this.db.tables.blockTable.getAt(name)
    const waiting = this.pendingNested.get(name.toLowerCase())
    // a nested reference whose file has come: bound into the blocks that wait for it
    if (!target && waiting?.length) {
      const src = await readXrefDatabase(fileName, data)
      const outer = waiting[0].outer
      const sources = await this.readNested(src, nested, [name.toLowerCase()], 1, `${name}|`, outer)
      if (!(await this.untilDrawn(XREF_WAIT_MS, asked))) return { entities: 0, failed: 0 }
      let entities = 0
      let failed = 0
      for (const w of waiting) {
        const btr = this.db.tables.blockTable.getAt(w.hostBlock)
        if (!btr || [...btr.newIterator()].length) continue
        const res = bindXrefInto(this.db, btr, `${name}|`, src, sources.get)
        entities += res.entities
        failed += res.failed
      }
      this.pendingNested.delete(name.toLowerCase())
      this.noteMissingNested(sources.missing)
      this.afterXref([...new Set(waiting.map(w => w.outer))])
      return { entities, failed, nestedLoaded: sources.loaded, nestedMissing: sources.missing.map(m => ({ name: m.name, path: m.path })), nestedTooDeep: sources.tooDeep }
    }
    // loaded already (two requests for the same xref): binding again would double its contents
    if (target && [...target.newIterator()].length) return { entities: 0, failed: 0 }
    const src = await readXrefDatabase(fileName, data)
    const sources = await this.readNested(src, nested, [name.toLowerCase()], 1, `${name}|`, name)
    if (!(await this.untilDrawn(XREF_WAIT_MS, asked))) return { entities: 0, failed: 0 }
    const res = bindXref(this.db, name, src, sources.get)
    this.noteMissingNested(sources.missing)
    this.afterXref([name])
    return { entities: res.entities, failed: res.failed, nestedLoaded: sources.loaded, nestedMissing: sources.missing.map(m => ({ name: m.name, path: m.path })), nestedTooDeep: sources.tooDeep }
  }

  /**
   * Ask the view for frames for a while: it draws only when told to, and objects regenerated outside an open
   * reach the scene after it reports itself idle (their geometry is built asynchronously).
   */
  private redrawFor(ms: number): void {
    const db = this.db
    const end = Date.now() + ms
    const tick = () => {
      if (!this._isOpen || this.db !== db) return
      this.view.isDirty = true
      if (Date.now() < end) setTimeout(tick, 200)
    }
    tick()
  }

  /**
   * Redraws of the drawing shown: the one waiting for its turn (callers meanwhile share it) and the end of the
   * one running. Another drawing's redraws are not waited for: they end with it.
   */
  private regens?: { db: AcDbDatabase; queued?: Promise<void>; done: Promise<void> }

  /**
   * Redraw the whole drawing (new fonts) once the view is idle, and one task later: a redraw before the engine's
   * own re-conversion after an open loses the entities. Redraws run one after another, each until the database
   * has handed all its objects to the view (the view looks idle between its chunks); one asked for while another
   * waits to start is that one. Never rejects: a failed redraw is logged.
   */
  private regenWhenIdle(): Promise<void> {
    if (!this._isOpen) return Promise.resolve()
    const db = this.db
    if (this.regens?.db !== db) this.regens = { db, done: Promise.resolve() }
    const q = this.regens
    if (q.queued) return q.queued
    const run = q.done.then(async () => {
      q.queued = undefined
      if (!(await this.untilDrawn())) return
      await new Promise(r => setTimeout(r, 0))
      if (!this._isOpen || this.db !== db) return
      // as AcApDocManager.regen, but waiting for the database's regen to finish
      this.view.clearForRegen()
      try {
        await db.regen()
      } catch (e) {
        console.warn('redraw failed', e)
      }
    })
    q.queued = run
    q.done = run
    return run
  }

  /**
   * Until the view has drawn the drawing (an open resolves before its deferred geometry is done): binding an
   * xref meanwhile loses objects ("layer … doesn't exist"). False when the drawing was closed or replaced, or,
   * given the `interrupts` count of the caller's start, when an open or `interruptWaits` came since (the open
   * waits in the queue behind the caller); true once drawn or after `limitMs`.
   */
  private async untilDrawn(limitMs = Infinity, asked?: number): Promise<boolean> {
    const db = this._isOpen ? this.db : undefined
    if (!db) return false
    const same = () => this._isOpen && this.db === db && (asked === undefined || this.interrupts === asked)
    if (!same()) return false
    const end = Date.now() + limitMs
    while (!(await this.view.waitUntilIdle(1000).catch(() => true))) {
      if (!same()) return false
      if (Date.now() >= end) return true
    }
    return same()
  }

  /** Caches and graphics after blocks got contents. */
  private afterXref(outer: string[]): void {
    resetExtentsCache()
    this.dimIndex = undefined
    this.reachCache = undefined
    for (const n of outer) this.redrawInsertsOf(n)
    this.emit('contentChanged')
  }

  private noteMissingNested(list: { name: string; path: string; hostBlock?: string; outer?: string }[]): void {
    for (const m of list) {
      if (!m.hostBlock || !m.outer) continue
      const key = m.name.toLowerCase()
      const arr = this.pendingNested.get(key) ?? []
      if (!arr.some(x => x.hostBlock === m.hostBlock)) arr.push({ hostBlock: m.hostBlock, outer: m.outer, path: m.path })
      this.pendingNested.set(key, arr)
    }
  }

  /**
   * The files of the references inside an xref file (and inside those, `MAX_XREF_DEPTH` deep), read aside.
   * `get` gives the database of a nested reference by name; `missing` — the ones whose file was not found;
   * `tooDeep` — the ones deeper than that (not looked for). A reference to a file already on the way in (a
   * cycle) is left out.
   */
  private async readNested(
    src: AcDbDatabase,
    nested: XrefFileSource | undefined,
    chain: string[],
    depth: number,
    prefix: string,
    outer: string
  ): Promise<{ get: (name: string) => AcDbDatabase | undefined; loaded: string[]; missing: { name: string; path: string; hostBlock: string; outer: string }[]; tooDeep: string[] }> {
    const dbs = new Map<string, AcDbDatabase>()
    const loaded: string[] = []
    const tooDeep: string[] = []
    const missing: { name: string; path: string; hostBlock: string; outer: string }[] = []
    // `pre` — the prefix the blocks of `db` get in the open drawing (where a missing one's empty block is)
    const visit = async (db: AcDbDatabase, path: string[], d: number, pre: string) => {
      for (const x of listXrefs(db)) {
        if (x.unloaded) continue // unloaded in the drawing that refers to it: shown as nothing (`bindXrefInto`)
        const key = x.blockName.toLowerCase()
        if (path.includes(key)) continue
        if (dbs.has(key)) continue
        if (d > MAX_XREF_DEPTH) {
          if (!tooDeep.includes(x.blockName)) tooDeep.push(x.blockName)
          continue
        }
        const file = nested ? await nested(x.blockName, x.pathName).catch(() => undefined) : undefined
        if (!file) {
          missing.push({ name: x.blockName, path: x.pathName, hostBlock: pre + x.blockName, outer })
          continue
        }
        try {
          const ndb = await readXrefDatabase(file.fileName, file.data)
          dbs.set(key, ndb)
          loaded.push(x.blockName)
          await visit(ndb, [...path, key], d + 1, `${x.blockName}|`)
        } catch {
          missing.push({ name: x.blockName, path: x.pathName, hostBlock: pre + x.blockName, outer })
        }
      }
    }
    await visit(src, chain, depth, prefix)
    return { get: n => dbs.get(n.toLowerCase()), loaded, missing, tooDeep }
  }

  /**
   * INSERTs were converted while their block was empty: rebuild their graphics. Only on loaded sheets: an
   * insert drawn on a sheet not visited yet makes the view take it as loaded and skip the rest of it.
   */
  private redrawInsertsOf(blockName: string): void {
    const view = this.view
    const inserts: AcDbEntity[] = []
    for (const l of this.dbLayouts()) {
      if (!this.isSheetLoaded(l.id)) continue
      const btr = this.db.tables.blockTable.getIdAt(l.id)
      if (!btr) continue
      for (const e of btr.newIterator()) if (e instanceof AcDbBlockReference && e.blockName === blockName) inserts.push(e)
    }
    if (inserts.length) {
      view.updateEntity(inserts)
      void this.redrawMissing(inserts)
    }
    this.emit('viewChanged')
  }

  /**
   * The view drops the redraw of an insert it is converting for another pass at that moment (a viewport, an
   * open still drawing). Once it is idle, inserts not in the scene are drawn again.
   */
  private async redrawMissing(inserts: AcDbEntity[]): Promise<void> {
    const db = this.db
    for (let round = 0; round < 2; round++) {
      if (!(await this.untilDrawn()) || this.db !== db) return
      const missing = inserts.filter(e => e.objectId && this.isSheetLoaded(e.ownerId) && !this.view.hasEntity(e.objectId) && db.tables.blockTable.getEntityById(e.objectId))
      if (!missing.length) return
      this.view.updateEntity(missing)
      this.emit('viewChanged')
    }
  }

  /** Whether the view has loaded the objects of this sheet (it loads a sheet on its first visit). */
  private isSheetLoaded(btrId: string): boolean {
    const layouts = (this.view as unknown as { _scene?: { layouts?: Map<string, { isLoaded?: boolean }> } })._scene?.layouts
    return layouts ? layouts.get(btrId)?.isLoaded === true : true
  }

  solidStats(): SolidStats {
    const st: SolidStats = { total: 0, approximate: 0, missing: 0 }
    if (!this._isOpen) return st
    const blocks = this.db.tables.blockTable
    // blocks reachable from the sheets
    const queue = this.dbLayouts().map(l => blocks.getIdAt(l.id)).filter(b => !!b)
    const seen = new Set(queue.map(b => b.objectId))
    for (let i = 0; i < queue.length; i++) {
      for (const e of queue[i].newIterator()) {
        if (e instanceof AcDbBlockReference) {
          const btr = blocks.getAt(e.blockName)
          if (btr && !seen.has(btr.objectId)) {
            seen.add(btr.objectId)
            queue.push(btr)
          }
        } else if (e instanceof AcDb3dSolid || e instanceof AcDbRegion || e instanceof AcDbSurface) {
          // surfaces are objects of their own since data-model 1.16.20, before they were kept as unknown (ACIS_TYPES)
          st.total++
          // drawn as its edges, else as its bounding box (the mesh is not drawn in 2D); the fields are not public
          const g = e as unknown as { hasRenderableGeometry?: boolean; _wireframe?: ArrayLike<number> }
          if (g.hasRenderableGeometry === false) st.missing++
          else if ((g._wireframe?.length ?? 0) < 6) st.approximate++
        } else if (ACIS_TYPES.has(unknownTypeOf(e))) {
          st.total++
          st.missing++
        }
      }
    }
    return st
  }

  digest(file?: { name: string; data: ArrayBuffer }, onProgress?: (share: number) => void, opts?: { sheets?: readonly string[] }): Promise<DrawingDigest> {
    return this.exclusive(async () => {
      const kind = file ? drawingKind(file.name) : this.paged ? this.paged.kind : 'cad'
      if (kind === 'image') throw new Error('pictures are not compared')
      if (kind === 'pdf') return this.pdfDigest(file?.data ?? this.paged!.data, opts?.sheets ?? [], onProgress)
      const db = file ? await readSecondaryDatabase(file.name, file.data) : this.db
      return drawingDigest(db, e => this.geometryOf(e), onProgress)
    })
  }

  // ------------------------------------------------------------------ two revisions in colour
  private comparison?: { c: ComparisonDisplay; overlayId?: string; overlayOf?: string }

  private static readonly COMPARE_COLORS = { unchanged: 0x9ca3af, added: 0x1b9e4b, modified: 0xef8a00, deleted: 0xd32f2f }

  /** Colours off and the previous revision taken away (nothing is rendered: the documents may be closing). */
  private clearComparison(): void {
    const cmp = this.comparison
    if (!cmp) return
    this.comparison = undefined
    try {
      if (cmp.overlayId) this.mgr.removeOverlay(cmp.overlayId)
      this.mgr.setCompareDisplay({ enabled: false })
    } catch {
      /* the view is gone with its document */
    }
  }

  async showComparison(c: ComparisonDisplay | undefined): Promise<{ overlay: boolean }> {
    return this.exclusive(async () => {
      if (!c) {
        this.clearComparison()
        this.view.isDirty = true
        return { overlay: false }
      }
      const prevKeep = this.comparison?.c === c ? this.comparison : undefined
      if (!prevKeep) this.clearComparison()
      const colors = MlightcadEngine.COMPARE_COLORS
      const cmp = prevKeep ?? { c }
      this.comparison = cmp
      // the previous revision is drawn by its model space: on the model sheet only
      const onModel = !this.paged && !!this.layouts().find(l => l.id === this.activeLayoutId())?.isModel
      const sheet = this.activeLayoutId()
      if (onModel && cmp.overlayOf !== sheet) {
        if (cmp.overlayId) this.mgr.removeOverlay(cmp.overlayId)
        const db = await readSecondaryDatabase(c.prev.name, c.prev.data)
        if (this.comparison !== cmp) return { overlay: false }
        cmp.overlayId = await this.mgr.registerOverlayDatabase(db)
        cmp.overlayOf = sheet
      } else if (!onModel && cmp.overlayId) {
        this.mgr.removeOverlay(cmp.overlayId)
        cmp.overlayId = undefined
        cmp.overlayOf = undefined
      }
      // role colours bind to geometry already built: wait until the view has converted everything (the overlay too)
      await this.view.waitUntilIdle(8000)
      if (this.comparison !== cmp) return { overlay: false }
      const base = { enabled: true, baseColor: colors.unchanged, colors }
      this.mgr.setCompareDisplay({ enabled: false })
      this.mgr.setCompareDisplay({ ...base, overrides: [...c.added.map(objectId => ({ objectId, role: 'added' as const })), ...c.modified.map(objectId => ({ objectId, role: 'modified' as const }))] })
      if (cmp.overlayId) {
        this.mgr.setOverlayCompareDisplay(cmp.overlayId, { enabled: false })
        this.mgr.setOverlayCompareDisplay(cmp.overlayId, { ...base, overrides: c.removed.map(objectId => ({ objectId, role: 'deleted' as const })) })
      }
      this.view.isDirty = true
      return { overlay: !!cmp.overlayId }
    })
  }

  /**
   * Digest of the pages of a PDF: each page named in `sheets` is imported into a database of its own (as it is
   * shown: millimetres, lower left corner at the origin) and described as one sheet; every page is listed.
   */
  private async pdfDigest(data: ArrayBuffer, sheets: readonly string[], onProgress?: (share: number) => void): Promise<DrawingDigest> {
    const info = await (await pdfImporter()).readPdfPages(data)
    const out: DrawingDigest = { objects: [], viewports: [], sheets: {}, modelSheet: '', xrefs: [], comparedSheets: [] }
    const pages: { n: number; name: string; id: string }[] = []
    for (let i = 0; i < info.count; i++) {
      const raw = info.labels?.[i]?.trim().slice(0, 100) || undefined
      const name = pdfPageName(i + 1, raw === String(i + 1) ? undefined : raw)
      const id = `page-${i + 1}`
      out.sheets[name] = id
      if (sheets.includes(id)) pages.push({ n: i + 1, name, id })
    }
    let done = 0
    for (const p of pages) {
      try {
        const blank = new TextEncoder().encode(EMPTY_DXF)
        const db = await readSecondaryDatabase('page.dxf', blank.buffer as ArrayBuffer)
        // the importer only needs the database and its layers here (no view: nothing is shown)
        const pdf = await pdfImporter()
        const context = { doc: { database: db, layerService: new AcApLayerService(db) }, view: undefined } as unknown as Parameters<typeof pdf.importPdfPage>[0]
        await pdf.importPdfPage(context, data, p.n, { images: false })
        const d = await drawingDigest(db, e => this.geometryOf(e))
        for (const o of d.objects) out.objects.push({ ...o, h: `${p.id}:${o.h}`, space: p.name })
        out.comparedSheets!.push(p.id)
      } catch {
      }
      onProgress?.(++done / pages.length)
    }
    return out
  }

  cacheInfo(): Promise<{ count: number; bytes: number }> {
    return cacheInfo()
  }
  clearCache(): Promise<void> {
    clearXrefDatabases()
    return clearParsed()
  }

  // ------------------------------------------------------------------ fonts
  /**
   * Missing fonts met since the drawing was opened (spelling → most texts seen). A redraw clears the
   * engine's own counts and fills them again while it draws; a font missing once stays missing until it
   * is loaded, so the list (and the app's message about it) does not flicker with redraws.
   */
  private missedSeen = new Map<string, number>()

  fonts(): CadFont[] {
    if (!this._isOpen) return []
    const catalog = this.mgr.avaiableFonts ?? []
    const infoOf = (n: string) => catalog.find(f => f.name.some(x => fontKey(x) === n))
    // font file names of the text styles keep their extension: SHX or TrueType
    const styleRaw = new Map<string, string>()
    for (const st of this.db.tables.textStyleTable.newIterator()) {
      const ext = st.textStyle.extendedFont
      for (const raw of [st.fileName, st.bigFontFileName, ext]) {
        const name = fontKey(raw)
        if (raw && name && !styleRaw.has(name)) styleRaw.set(name, raw)
      }
    }
    const kind = (name: string, raw?: string) => kindOf(AcApFontUtil.getFontType(name) ?? infoOf(name)?.type ?? styleRaw.get(name) ?? raw)
    const out = new Map<string, CadFont>()
    for (const [raw, uses] of Object.entries(this.view.missedData.fonts ?? {}))
      this.missedSeen.set(raw, Math.max(uses, this.missedSeen.get(raw) ?? 0))
    for (const [raw, uses] of this.missedSeen) {
      const name = fontKey(raw)
      if (!name || AcApFontUtil.isFontLoaded(name)) continue
      // one row for all spellings of a font ("Arial Black", "arial black")
      const prev = out.get(name)
      if (prev) {
        prev.uses = (prev.uses ?? 0) + uses
        continue
      }
      // Never ask the engine (`getReplacementFontName` records one more use per call, so counts and the
      // notice text would change on every refresh): without our replacement the engine's fallback draws it.
      const replacement = Object.prototype.hasOwnProperty.call(this.fontMap, name) ? this.fontMap[name] : undefined
      out.set(name, { name, status: 'missing', replacement, uses, kind: kind(name, raw) })
    }
    for (const [name, raw] of styleRaw) {
      if (out.has(name)) continue
      const info = infoOf(name)
      const loaded = AcApFontUtil.isFontLoaded(name)
      out.set(name, {
        name,
        status: loaded ? 'loaded' : 'waiting',
        kind: kind(name, raw),
        source: info ? (info.source === 'cache' ? 'browser' : 'repository') : loaded ? 'browser' : undefined
      })
    }
    return [...out.values()].sort((a, b) => Number(b.status === 'missing') - Number(a.status === 'missing') || a.name.localeCompare(b.name))
  }

  /**
   * Load every font of the drawing that the repository (or this browser) has: on open the engine
   * loads fonts lazily and draws the ones not ready yet with its fallback. Redraws when any loaded.
   */
  async prepareFonts(): Promise<number> {
    if (!this._isOpen) return 0
    // Spellings of this drawing's styles get the session's replacements now: a drawing opened after
    // another one would otherwise learn them only from missing-font events — one more full redraw.
    const mappingChanged = await this.applyFontMapping(false)
    const catalog = await this.mgr.getAvaiableFonts().catch(() => [])
    const known = new Set(catalog.flatMap(f => f.name.map(fontKey)))
    const wanted = this.fonts()
      .filter(f => f.status !== 'loaded' && known.has(f.name))
      .map(f => f.name)
    if (wanted.length) await this.mgr.loadFonts(wanted).catch(() => undefined)
    if (!wanted.length && !mappingChanged) return 0
    await this.regenWhenIdle()
    this.emit('fontsChanged')
    return wanted.length
  }

  async fontCatalog(): Promise<CadFontChoice[]> {
    const list = await this.mgr.getAvaiableFonts().catch(() => [])
    const seen = new Set<string>()
    const out: CadFontChoice[] = []
    for (const f of list) {
      const name = fontKey(f.name[0] ?? f.file)
      if (!name || seen.has(name)) continue
      seen.add(name)
      out.push({ name, kind: kindOf(f.type), source: f.source === 'cache' ? 'browser' : 'repository' })
    }
    return out.sort((a, b) => a.name.localeCompare(b.name))
  }

  async addFonts(files: File[], aliases?: string[]): Promise<{ file: string; ok: boolean }[]> {
    const out: { file: string; ok: boolean }[] = []
    for (const f of files) {
      try {
        const st = await AcApFontUtil.cacheFont(f, f.name, aliases)
        out.push({ file: f.name, ok: st.status === 'Success' })
      } catch {
        out.push({ file: f.name, ok: false })
      }
    }
    await this.regenWhenIdle()
    this.emit('fontsChanged')
    return out
  }

  setFontReplacements(map: Record<string, string>): void {
    this.fontMap = { ...map }
    void this.applyFontMapping()
  }

  private scheduleFontMapping(): void {
    // spellings arrive one by one while the drawing is drawn: one redraw for all of them
    if (this.fontMappingTimer) clearTimeout(this.fontMappingTimer)
    this.fontMappingTimer = setTimeout(() => {
      this.fontMappingTimer = undefined
      if (this._isOpen) void this.applyFontMapping()
    }, 200)
  }

  /**
   * Give the engine the replacements for every spelling of the fonts. When the table changed, the
   * replacement fonts are loaded and (with `redraw`) the drawing is redrawn. Resolves to whether it changed.
   */
  private applyFontMapping(redraw = true): Promise<boolean> {
    for (const raw of Object.keys(this.view.missedData.fonts ?? {})) this.fontSpellings.add(raw)
    for (const st of this.db.tables.textStyleTable.newIterator()) {
      const ext = st.textStyle.extendedFont
      for (const raw of [st.fileName, st.bigFontFileName, ext]) if (raw) this.fontSpellings.add(raw)
    }
    const map = spelledFontMapping(this.fontMap, this.fontSpellings)
    const json = JSON.stringify(Object.entries(map).sort())
    if (json === this.appliedFontMapping) return Promise.resolve(false)
    this.appliedFontMapping = json
    // the settings feed new views; the view's renderer (font manager) takes the mapping now
    AcApSettingManager.instance.apply({ fontMapping: map } as never, { persist: false })
    this.view.renderer.setFontMapping(map)
    // the replacement fonts must be loaded before the texts are redrawn with them
    const targets = [...new Set(Object.values(map))].filter(n => !AcApFontUtil.isFontLoaded(n))
    return (targets.length ? this.mgr.loadFonts(targets).catch(() => undefined) : Promise.resolve()).then(async () => {
      if (redraw) {
        await this.regenWhenIdle()
        this.emit('fontsChanged')
      }
      return true
    })
  }

  // ------------------------------------------------------------------ layers and view
  layers(): CadLayer[] {
    const out: CadLayer[] = []
    for (const l of this.db.tables.layerTable.newIterator()) {
      const bar = l.name.indexOf('|')
      let color: string | undefined
      try {
        color = (l.color as unknown as { cssColor?: string })?.cssColor
      } catch {
        /* no colour */
      }
      out.push({ name: l.name, visible: !l.isOff && !l.isFrozen, color, xref: bar > 0 ? l.name.slice(0, bar) : undefined })
    }
    return out.sort((a, b) => a.name.localeCompare(b.name))
  }

  setLayerVisible(name: string, visible: boolean): void {
    const svc = new AcApLayerService(this.db)
    svc.setLayerOn(name, visible)
    if (visible) this.paged?.hiddenLayers.delete(name)
    else this.paged?.hiddenLayers.add(name)
    if (visible) {
      const l = this.db.tables.layerTable.getAt(name)
      if (l?.isFrozen) svc.setLayerFrozen(name, false)
    }
    this.emit('viewChanged')
  }

  setNavMode(mode: 'select' | 'pan'): void {
    this.view.mode = mode === 'pan' ? AcEdViewMode.PAN : AcEdViewMode.SELECTION
  }

  setSnapModes(modes: SnapMode[]): void {
    const mask = acdbOsnapModesToMask(modes.map(m => SNAP_TO_ACDB[m]))
    AcApSettingManager.instance.apply({ osnapModes: mask } as never, { persist: false })
  }

  snapAt(p: Pt, modes: readonly SnapMode[], radiusPx = 10, base?: Pt): SnapResult | null {
    // perpendicular and tangent are measured from the last point: without one there is none
    const kinds = new Set<SnapKind>(modes.filter(m => base || (m !== 'perpendicular' && m !== 'tangent')) as SnapKind[])
    if (!kinds.size) return null
    const tol = radiusPx * this.worldPerPixel()
    const cands = this.collectCandidates(p, radiusPx, false).slice(0, MAX_SNAP_OBJECTS)
    const points: SnapPoint[] = []
    const geoms: SnapGeom[] = []
    const seen = new Set<string>()
    for (const c of cands) {
      const key = [...c.chain.map(l => l.ref.objectId), c.leaf?.objectId ?? ''].join('/')
      if (seen.has(key)) continue
      seen.add(key)
      // insertion point of the innermost block holding the object
      if (kinds.has('insertion') && c.chain.length) {
        const i = c.chain.length - 1
        const parentXf = i > 0 ? c.chain[i - 1].xf : IDENTITY
        const ins = apply(parentXf, c.chain[i].ref.position)
        points.push({ kind: 'insertion', p: c.map ? c.map(ins) : ins })
      }
      if (!c.leaf || c.leaf instanceof AcDbBlockReference) continue
      const xf = c.chain.length ? c.chain[c.chain.length - 1].xf : undefined
      // geometry in the coordinates of the active layout (mapped through the viewport if needed)
      const whole = this.geometryOf(c.leaf, xf ? q => apply(xf, q) : undefined, c.map)
      if (!whole) continue
      // a hatch or fill (a PDF's fills are hatches): the edges of its own rings, not of its box; its arcs are
      // sampled, so only the corners of a ring are ends
      const lines: CadGeometry[] =
        whole.kind === 'region'
          ? whole.parts && whole.loops.reduce((n, l) => n + l.length, 0) <= MAX_SNAP_RING_POINTS
            ? whole.loops.filter(l => l.length > 2).map(l => ({ kind: 'curve', vertices: l.map(q => ({ x: q.x, y: q.y })), closed: true, sampled: true }))
            : []
          : [whole]
      // only what is shown of it inside clipped block references (XCLIP)
      for (const g of lines.flatMap(w => (w.kind === 'curve' || w.kind === 'circle' || w.kind === 'arc' ? clipGeometry(w, regionsOf(c.chain, c.map)) : []))) {
        if (g.kind !== 'curve' && g.kind !== 'circle' && g.kind !== 'arc') continue
        geoms.push(g)
        points.push(...snapPointsOf(g, kinds, p))
        if (base) points.push(...snapPointsFrom(g, base, kinds))
      }
    }
    if (kinds.has('intersection') && geoms.length > 1) points.push(...intersectionsNear(geoms, p, tol))
    const best = chooseSnap(points, p, tol)
    return best ? { p: best.p, kind: best.kind } : null
  }

  panBy(dxPx: number, dyPx: number): void {
    // Shift the visible rectangle and zoom to it with no margin: same scale, moved view.
    // (Setting view.center does not move the camera of the active layout view.)
    const view = this.view
    const r = view.canvas.getBoundingClientRect()
    const tl = view.screenToWorld({ x: 0, y: 0 })
    const br = view.screenToWorld({ x: r.width, y: r.height })
    const a = view.screenToWorld({ x: 0, y: 0 })
    const b = view.screenToWorld({ x: dxPx, y: dyPx })
    const wx = b.x - a.x
    const wy = b.y - a.y
    // a new box: the engine's drawing extents are undefined for a while after a redraw (font changes)
    this.fitView({ minX: Math.min(tl.x, br.x) - wx, minY: Math.min(tl.y, br.y) - wy, maxX: Math.max(tl.x, br.x) - wx, maxY: Math.max(tl.y, br.y) - wy }, 1)
    this.emit('viewChanged')
  }

  // ------------------------------------------------------------------ view rotation
  /**
   * Quarter turns of the view per layout (this session; a new drawing starts unrotated). The camera of the
   * layout view is turned about the view axis the way mlightcad turns the camera of a twisted viewport
   * (`up` and the Euler angle); its `flyTo` resets the rotation on every zoom, so the layout view gets a
   * `flyTo` that turns it back. Paper sheets with viewports are not turned: the viewports draw the model with
   * cameras of their own, placed by unrotated screen rectangles.
   */
  private turns = new Map<string, number>()

  canRotateView(): boolean {
    return this._isOpen && this.paperViewports().length === 0
  }

  viewRotation(): number {
    return (this.turns.get(this.turnKey()) ?? 0) * 90
  }

  /** Key of the quarter turns: the layout, or the PDF page (all pages share one model space id). */
  private turnKey(btrId = this.spaceId()): string {
    return this.paged ? this.activeLayoutId() : btrId
  }

  setViewRotation(deg: number): boolean {
    if (!this.canRotateView()) return false
    const q = (((Math.round(deg / 90) % 4) + 4) % 4) as 0 | 1 | 2 | 3
    const id = this.turnKey()
    if (q) this.turns.set(id, q)
    else this.turns.delete(id)
    this.turnView()
    this.emit('viewChanged')
    return true
  }

  /** Turn the camera of the active layout view as `turns` says (about the view centre: what is shown stays). */
  private turnView(): void {
    const lv = this.view.activeLayoutView as unknown as LayoutViewLike | undefined
    if (!lv) return
    if (!lv.__qlTurn) {
      const fly = lv.flyTo.bind(lv)
      lv.flyTo = (point, scale) => {
        fly(point, scale)
        lv.__qlTurn?.()
      }
    }
    lv.__qlTurn = () => {
      const a = ((this.turns.get(this.turnKey(lv.layoutBtrId)) ?? 0) * Math.PI) / 2
      const cam = lv.internalCamera
      cam.up.set(-Math.sin(a), Math.cos(a), 0)
      cam.rotation.set(0, 0, a)
      cam.updateProjectionMatrix()
      // worldToScreen projects with the world matrix: bring it up to date before the next frame
      cam.updateMatrixWorld()
    }
    lv.__qlTurn()
    this.view.isDirty = true
  }

  /** Odd quarter turns: the screen's width runs along the world's Y axis. */
  private turnedSideways(): boolean {
    return (this.turns.get(this.turnKey()) ?? 0) % 2 === 1
  }

  /**
   * Show a world box with a margin. The engine fits the box's width to the screen's width; turned by a
   * quarter, the world's width runs up the screen, so the box is given to it turned (same centre).
   */
  private fitView(b: Box, margin: number): void {
    const cx = (b.minX + b.maxX) / 2
    const cy = (b.minY + b.maxY) / 2
    const [w, hh] = this.turnedSideways() ? [b.maxY - b.minY, b.maxX - b.minX] : [b.maxX - b.minX, b.maxY - b.minY]
    const box = new AcGeBox2d()
    box.expandByPoint({ x: cx - w / 2, y: cy - hh / 2 })
    box.expandByPoint({ x: cx + w / 2, y: cy + hh / 2 })
    this.view.zoomTo(box, margin)
  }

  toggleBackground(): void {
    this.mgr.sendStringToExecute('switchbg')
  }

  layerTree(): CadLayerNode[] {
    return this.pdfPage?.tree ?? []
  }

  viewports(): SheetViewport[] {
    if (!this.isOpen) return []
    if (this.pdfPage) return pdfSheetViewports(this.pdfPage.viewports)
    return this.paperViewports()
  }

  /** Viewports of the paper sheet shown (they have cameras of their own). */
  private paperViewports(): SheetViewport[] {
    const btr = this.db.tables.blockTable.getIdAt(this.spaceId())
    if (!btr || btr.isModelSapce) return []
    const out: SheetViewport[] = []
    for (const e of btr.newIterator()) {
      if (!(e instanceof AcDbViewport)) continue
      const vp = paperViewport(e)
      if (vp) out.push({ id: String(e.objectId), frame: vp.frame, scale: vp.scale })
    }
    return out
  }

  layouts(): CadLayout[] {
    return this.paged ? this.pagedLayouts(this.paged) : this.dbLayouts()
  }

  /** Sheets of the open document itself (a PDF page or a picture: its model space). */
  private dbLayouts(): CadLayout[] {
    const db = this.db
    const seen = new Set<string>()
    const out: (CadLayout & { order: number })[] = []
    for (const l of db.objects.layout.newIterator()) {
      const id = l.blockTableRecordId
      if (!id || seen.has(id)) continue
      seen.add(id)
      const btr = db.tables.blockTable.getIdAt(id)
      out.push({ id, name: l.layoutName, isModel: !!btr?.isModelSapce, order: l.tabOrder })
    }
    return out.sort((a, b) => Number(b.isModel) - Number(a.isModel) || a.order - b.order).map(({ order: _o, ...l }) => l)
  }

  activeLayoutId(): string {
    return this.paged ? this.pagedLayouts(this.paged)[this.paged.page - 1].id : this.spaceId()
  }

  /** Block table record shown: the model space or a paper sheet of the open document. */
  private spaceId(): string {
    return this.view.activeLayoutBtrId || this.db.currentSpaceId
  }

  async setActiveLayout(id: string): Promise<void> {
    if (this.paged) return this.showPage(this.paged, id)
    if (id === this.spaceId()) return
    this.cancelInput()
    // the engine switches at once and says so (layoutSwitched → layoutChanged)
    acdbHostApplicationServices().layoutManager.setCurrentLayoutBtrId(id, this.db)
  }

  /** Show another page of a PDF: it is converted into a new document (see `setActiveLayout`). */
  private showPage(paged: Paged, id: string): Promise<void> {
    const sheets = this.pagedLayouts(paged)
    const page = sheets.findIndex(p => p.id === id) + 1
    if (page < 1 || (page === paged.page && !paged.failed)) return Promise.resolve()
    this.cancelInput()
    const before = paged.failed ? undefined : paged.page
    paged.page = page
    paged.failed = false
    return this.exclusive(async () => {
      // another page asked for meanwhile, or another file opened: that one is shown instead
      if (this.paged !== paged || paged.page !== page) return
      this.emit('busy', true)
      let error: unknown
      try {
        await this.showPaged(paged, page)
      } catch (e) {
        if (this.paged === paged && paged.page === page) {
          error = e
          // show the previous page again
          if (before && before !== page) {
            paged.page = before
            await this.showPaged(paged, before).catch(() => (paged.failed = true))
          } else paged.failed = true
        }
      } finally {
        this.emit('busy', false)
      }
      if (this.paged !== paged) return
      if (error) {
        if (paged.page === before || paged.failed) {
          this.emit('layoutChanged')
          this.emit('viewChanged')
        }
        throw error instanceof CadError ? error : new CadError('pageFailed', { page: sheets[page - 1].name }, { cause: error })
      }
      if (paged.page !== page) return
      this.emit('layoutChanged')
      this.emit('viewChanged')
    })
  }

  worldToScreen(p: Pt): Pt {
    const s = this.view.worldToScreen(p)
    return { x: s.x, y: s.y }
  }
  screenToWorld(p: Pt): Pt {
    const w = this.view.screenToWorld(p)
    return { x: w.x, y: w.y }
  }
  /** Size of one screen pixel in world units of the active layout. */
  private worldPerPixel(): number {
    const a = this.view.screenToWorld({ x: 0, y: 0 })
    const b = this.view.screenToWorld({ x: 1, y: 0 })
    return Math.hypot(b.x - a.x, b.y - a.y) || 1
  }

  viewElement(): HTMLElement {
    return this.view.canvas
  }

  zoomExtents(): void {
    // On paper layouts the engine's drawing extents cover only part of the sheet: fit the union of
    // the extents of the layout's own entities (viewports, title block, texts) instead.
    const box = this.layoutExtents()
    const ext = this.view.getDrawingExtents()
    if (box) this.zoomBox(box, 1.05)
    // the engine's own fit does not know the view is turned
    else if (ext && this.turnedSideways()) this.zoomBox({ minX: ext.min.x, minY: ext.min.y, maxX: ext.max.x, maxY: ext.max.y }, 1.05)
    else if (ext) this.view.zoomToFitDrawing()
    else {
      // model space right after a redraw: the engine has no extents yet — use the entities'
      const b = this.layoutExtents(true)
      if (b) this.zoomBox(b, 1.05)
    }
    this.emit('viewChanged')
  }

  /** Extents of the entities of the active paper layout shown (on a layer that is on and not frozen); undefined
   *  for model space or an empty sheet. Hidden objects are left out: far-away rubbish on a switched-off layer
   *  would otherwise shrink the sheet to a dot (fit, print of the whole sheet). */
  private layoutExtents(model = false): Box | undefined {
    const id = this.spaceId()
    const btr = this.db.tables.blockTable.getIdAt(id)
    if (!btr || (btr.isModelSapce && !model)) return undefined
    const shown = this.layerShown()
    const b: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
    for (const e of btr.newIterator()) {
      if (!e.visibility || !shown(e.layer)) continue
      try {
        const x = e.geometricExtents
        if (!x || ![x.min.x, x.min.y, x.max.x, x.max.y].every(Number.isFinite)) continue
        b.minX = Math.min(b.minX, x.min.x)
        b.minY = Math.min(b.minY, x.min.y)
        b.maxX = Math.max(b.maxX, x.max.x)
        b.maxY = Math.max(b.maxY, x.max.y)
      } catch {
        /* entity without extents */
      }
    }
    return b.maxX > b.minX && b.maxY > b.minY ? b : undefined
  }

  zoomToBox(b: Box): void {
    this.zoomBox(b, 1.2)
  }
  viewBox(): Box {
    const r = this.view.canvas.getBoundingClientRect()
    const a = this.screenToWorld({ x: 0, y: 0 })
    const b = this.screenToWorld({ x: r.width, y: r.height })
    return { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) }
  }
  setViewBox(b: Box): void {
    this.zoomBox(b, 1)
    this.emit('viewChanged')
  }
  sheetExtents(): Box | undefined {
    return this._isOpen ? this.layoutExtents(true) : undefined
  }

  exportPdfPage(r: PdfPageRequest): Promise<PdfPage | undefined> {
    return this.exclusive(async () => {
      if (!this._isOpen) return undefined
      return exportDrawingPage(this.db, r, {
        blockId: this.spaceId(),
        fontMapping: spelledFontMapping(this.fontMap, this.fontSpellings),
        textFontResolver: name => this.cadTextFont(name)
      })
    })
  }

  fontProgram(name: string): Promise<Uint8Array | undefined> {
    return this.embeddableFont(name)
  }

  /**
   * Font program for a text of the drawing printed as PDF text: the font itself, else the replacement the
   * app chose for it. Not the engine's `getReplacementFontName` (it records a missing use and posts a
   * notice); a font without a program is printed as vector glyphs.
   */
  private cadTextFont(name: string): Promise<Uint8Array | undefined> {
    const key = fontKey(name)
    const replacement = key && Object.prototype.hasOwnProperty.call(this.fontMap, key) ? this.fontMap[key] : undefined
    return this.embeddableFont(name).then(p => p ?? (replacement ? this.embeddableFont(replacement) : undefined))
  }

  /** TTF/OTF bytes of a catalog font: kept in this browser, else fetched from the catalog's place (and kept). */
  private async embeddableFont(name: string): Promise<Uint8Array | undefined> {
    const info = AcApFontUtil.findFontInfoByName(name)
    if (!info || info.type !== 'mesh') return undefined
    try {
      const cached = await AcApFontUtil.getCachedMeshFontProgram(name)
      if (cached?.byteLength) return cached
      if (!info.url) return undefined
      const res = await fetch(info.url)
      if (!res.ok) return undefined
      const buffer = await res.arrayBuffer()
      if (!buffer.byteLength) return undefined
      await AcApFontUtil.persistMeshFontProgram(buffer, info.file, [name, ...(info.name ?? [])].filter(Boolean)).catch(() => undefined)
      return new Uint8Array(buffer)
    } catch {
      return undefined
    }
  }
  /** Zoom to a box; `margin` > 1 leaves space around it. */
  private zoomBox(b: Box, margin: number): void {
    // the engine's own first framing of a just opened drawing is still to come: do this again after it
    if (this.openFit) this.openFit.pending = { box: b, margin }
    // a new box (in fitView): the engine's drawing extents are undefined for a while after a redraw (font changes)
    this.fitView(b, margin)
  }
  zoomBy(factor: number): void {
    const el = this.view.canvas
    const r = el.getBoundingClientRect()
    const c = this.screenToWorld({ x: r.width / 2, y: r.height / 2 })
    // the screen's size in world units (along the screen, whatever the turn of the view)
    let w = (r.width * this.worldPerPixel()) / factor
    let h = (r.height * this.worldPerPixel()) / factor
    if (this.turnedSideways()) [w, h] = [h, w]
    // no margin: zoom in and zoom out by the same factor are exact inverses
    this.zoomBox({ minX: c.x - w / 2, maxX: c.x + w / 2, minY: c.y - h / 2, maxY: c.y + h / 2 }, 1)
    this.emit('viewChanged')
  }

  // ------------------------------------------------------------------ input
  /** The reference of typed relative coordinates in the current point prompt (world). */
  private inputRef?: Pt
  /** The point `resolveTypedPoint` gave in this prompt: the result is `typed` only when it is this one. */
  private typedAt?: { p: Pt; tol: number }

  private inputUnits?: { perUnit: (at?: Pt) => number; format: (v: number) => string }

  setInputUnits(u: { perUnit: (at?: Pt) => number; format: (v: number) => string }): void {
    this.inputUnits = u
  }

  /** The world point under the mouse, as the engine's point prompt sees it (`curMousePos` is already on the canvas). */
  private cursorWorld(): Pt | undefined {
    try {
      const v = this.view
      const w = v.screenToWorld(v.curMousePos)
      return Number.isFinite(w.x) && Number.isFinite(w.y) ? { x: w.x, y: w.y } : undefined
    } catch {
      return undefined
    }
  }

  /** Box units per drawing unit: at the figure's last point (typed distances go from it), else under the cursor. */
  private inputPerUnit(): number {
    const k = this.inputUnits?.perUnit(this.inputRef ?? this.cursorWorld()) ?? 1
    return Number.isFinite(k) && k > 0 ? k : 1
  }

  /** The box writes a decimal comma: then only `;` separates X from Y. */
  private inputDecimalComma(): boolean {
    return !!this.inputUnits && this.inputUnits.format(1.5).includes(',')
  }

  /**
   * The box shows the units of `setInputUnits` instead of drawing units in the drawing's format (maybe feet and
   * inches): the engine fills it through its input manager's `formatNumber(v, 'point')`, wrapped here once.
   */
  private wrapInputFormat(): void {
    const im = this.view.editor.inputManager as unknown as { formatNumber(v: number, type: string): string; qlUnits?: boolean }
    if (!this.inputUnits || im.qlUnits || typeof im.formatNumber !== 'function') return
    const own = im.formatNumber.bind(im)
    im.formatNumber = (v: number, type: string) => (type === 'point' && this.inputUnits ? this.inputUnits.format(v * this.inputPerUnit()) : own(v, type))
    im.qlUnits = true
  }

  resolveTypedPoint(x: string, y: string, yTyped: boolean): Pt | null {
    // the box is in the current UCS and in box units: the reference goes there, the result back to drawing units
    const k = this.inputPerUnit()
    const ref = this.inputRef && AcApUcsService.wcsToUcs({ x: this.inputRef.x, y: this.inputRef.y, z: 0 })
    const p = parseTypedPoint(x, y, yTyped, ref && { x: ref.x * k, y: ref.y * k }, { decimalComma: this.inputDecimalComma() })
    if (!p) {
      this.typedAt = undefined
      return null
    }
    const u = { x: p.x / k, y: p.y / k }
    // half of the last of the 3 decimals the box shows
    this.typedAt = { p: u, tol: 0.0005 / k }
    return u
  }

  async getPoint(o: GetPointOptions): Promise<PointResult> {
    const editor = this.view.editor
    this.wrapInputFormat()
    this.inputRef = o.ref
    this.typedAt = undefined
    const opt = new AcEdPromptPointOptions(o.prompt)
    opt.allowNone = !!o.allowDone
    if (o.noSnap) opt.disableOSnap = true
    if (o.basePoint) {
      opt.basePoint = new AcGePoint3d(o.basePoint.x, o.basePoint.y, 0)
      opt.useBasePoint = true
    }
    if (o.onMove) opt.jig = new PointJig(this.view, o.onMove)
    const r = await editor.getPoint(opt)
    // set meanwhile by resolveTypedPoint
    const typedAt = this.typedAt as { p: Pt; tol: number } | undefined
    this.typedAt = undefined
    if (r.status === AcEdPromptStatus.OK && r.value) {
      const p = { x: r.value.x, y: r.value.y }
      if (typedAt) {
        const u = AcApUcsService.wcsToUcs({ x: p.x, y: p.y, z: 0 })
        const eps = 1e-9 * Math.max(1, Math.abs(typedAt.p.x), Math.abs(typedAt.p.y))
        if (Math.abs(u.x - typedAt.p.x) <= eps && Math.abs(u.y - typedAt.p.y) <= eps) return { kind: 'point', p, typed: true, tol: typedAt.tol }
      }
      return { kind: 'point', p }
    }
    if (r.status === AcEdPromptStatus.None) return { kind: 'done' }
    return { kind: 'cancel' }
  }

  cancelInput(): void {
    try {
      this.mgr?.curView.editor.cancelActiveInput()
    } catch {
      /* no active input */
    }
  }

  // ------------------------------------------------------------------ picking
  pickAt(p: Pt, opts: PickOptions = {}): PickedObject | null {
    const cands = this.collectCandidates(p, opts.radiusPx ?? 6, true)
    if (!cands.length) return null
    return this.rankAndChoose(cands, p, opts)
  }

  /**
   * Every object under the cursor: a top-level entity, or a leaf inside a block with the chain of
   * inserts leading to it. Identical inserts may be drawn instanced and then report their leaves
   * without ids: those are located geometrically by the leaf's box.
   */
  private collectCandidates(p: Pt, radiusPx: number, dimensionsAsObjects: boolean): Candidate[] {
    const view = this.view
    const bt = this.db.tables.blockTable
    const hits = view.pick(p, radiusPx, false)
    if (!hits.length) return []
    // Most specific object first: the smallest hit box.
    const size = (a: { minX: number; minY: number; maxX: number; maxY: number }) => (a.maxX - a.minX) * (a.maxY - a.minY)
    const sorted = [...hits].sort((a, b) => size(a) - size(b))
    const cands: Candidate[] = []
    for (const h of sorted) {
      const ent = bt.getEntityById(h.id)
      if (!ent) continue
      const mapper = h.viewportId ? view.getViewportCoordinateMapper(h.viewportId) : undefined
      const local = mapper ? mapper.paperToModel(p) : p
      const map = mapper ? (q: Pt) => mapper.modelToPaper(q) : undefined
      const viewportId = mapper ? String(h.viewportId) : undefined
      if (!(ent instanceof AcDbBlockReference)) {
        cands.push({ ent, chain: [], leaf: ent, at: local, local, map, viewportId })
        continue
      }
      const top: ChainLink = { ref: ent, xf: fromMatrix4(ent.blockTransform.elements) }
      const children = (h.children ?? []).slice(0, MAX_PICK_CHILDREN)
      for (const c of children) {
        const at = { x: (c.minX + c.maxX) / 2, y: (c.minY + c.maxY) / 2 }
        let leaf = c.id ? bt.getEntityById(c.id) : undefined
        // a line / arrow / text of a dimension's anonymous block stands for the dimension itself
        if (leaf && dimensionsAsObjects) leaf = this.dimensionOwning(leaf) ?? leaf
        if (leaf) {
          cands.push({ ent, chain: [top, ...(this.findChain(ent, leaf.ownerId, top.xf, at) ?? [])], leaf, at, local, map, viewportId })
        } else {
          const chain = [top, ...this.chainAtPoint(top, at)]
          const last = chain[chain.length - 1]
          cands.push({ ent, chain, leaf: this.leafAtPoint(last, at), at, local, map, viewportId })
        }
      }
      if (!children.length) cands.push({ ent, chain: [top], at: local, local, map, viewportId })
    }
    // a clipped block reference (XCLIP) shows nothing outside its boundary: what lies there is not under the cursor
    return cands.filter(c => shownThrough(c.chain, c.local))
  }

  private rankAndChoose(cands: Candidate[], _p: Pt, opts: PickOptions): PickedObject | null {

    // Rank the objects by their real geometry, not by bounding boxes: a line / arc / dimension
    // within the pick aperture beats a large hatch or outline that merely contains the cursor.
    const wpp = this.worldPerPixel()
    const scored: { c: Candidate; leaf: AcDbEntity; xf?: Affine; tier: number; d: number; a: number }[] = []
    const seen = new Set<string>()
    for (const c of cands) {
      if (!c.leaf || c.leaf instanceof AcDbBlockReference) continue
      const key = [...c.chain.map(l => l.ref.objectId), c.leaf.objectId].join('/')
      if (seen.has(key)) continue
      seen.add(key)
      const xf = c.chain.length ? c.chain[c.chain.length - 1].xf : undefined
      const whole = this.geometryOf(c.leaf, xf ? q => apply(xf, q) : undefined, undefined)
      if (!whole) continue
      // aperture in the coordinates of the hit (model space when picked through a viewport)
      const k = c.map ? Math.hypot(c.map({ x: c.local.x + 1, y: c.local.y }).x - c.map(c.local).x, c.map({ x: c.local.x + 1, y: c.local.y }).y - c.map(c.local).y) : 1
      const tol = ((opts.radiusPx ?? 6) * wpp) / (k || 1)
      // ranked by what is shown of it (a clipped block reference) and by the part of a hatch under the cursor
      const geo = pickedPart(whole, regionsOf(c.chain), c.local, tol)
      if (!geo) continue
      const solid = c.leaf instanceof AcDb3dSolid || c.leaf instanceof AcDbRegion || c.leaf instanceof AcDbSurface
      scored.push({ c, leaf: c.leaf, xf, ...proximity(geo, c.local, tol, solid) })
    }
    scored.sort((x, y) => x.tier - y.tier || x.d - y.d || x.a - y.a)

    // Options under the cursor, in the order Tab walks them:
    // - counting (preferBlock): for each object nearest first, its block and then the enclosing
    //   blocks (xrefs themselves skipped); after all blocks — the plain objects;
    // - by object: the objects, nearest first.
    // Only descriptors are collected; geometry is built for the chosen option alone.
    type Opt =
      | { kind: 'block'; s: (typeof scored)[number]; at: number; level: number; levels: number }
      | { kind: 'leaf'; s: (typeof scored)[number] }
    const options: Opt[] = []
    const seenOpt = new Set<string>()
    if (opts.preferBlock) {
      for (const s of scored) {
        const levels = s.c.chain.map((l, i) => ({ l, i })).filter(x => !x.l.ref.blockTableRecord?.isXref)
        for (let k = levels.length - 1; k >= 0; k--) {
          const key = s.c.chain.slice(0, levels[k].i + 1).map(l => l.ref.objectId).join('/')
          if (seenOpt.has(key)) continue
          seenOpt.add(key)
          options.push({ kind: 'block', s, at: levels[k].i, level: k + 1, levels: levels.length })
        }
        if (options.length >= MAX_PICK_OPTIONS) break
      }
    }
    for (const s of scored) {
      if (options.length >= MAX_PICK_OPTIONS) break
      options.push({ kind: 'leaf', s })
    }
    if (options.length) {
      const n = options.length
      const i = (((opts.cycle ?? opts.blockUp ?? 0) % n) + n) % n
      const o = options[i]
      const c = o.s.c
      const choice = { index: i + 1, total: n }
      if (o.kind === 'block') {
        const ref = c.chain[o.at].ref
        const parentXf = o.at > 0 ? c.chain[o.at - 1].xf : IDENTITY
        const geo = this.blockGeometry(ref, parentXf, c.map)
        if (geo)
          return {
            path: c.chain.slice(0, o.at + 1).map(l => l.ref.objectId),
            type: ref.type,
            layer: ref.layer,
            blockName: ref.blockName,
            geometry: geo,
            viaViewport: !!c.map,
            viewportId: c.viewportId,
            level: { index: o.level, total: o.levels },
            container: o.at > 0 ? c.chain[o.at - 1].ref.blockName : undefined,
            choice
          }
      } else {
        const s = o.s
        const whole = this.geometryOf(s.leaf, s.xf ? q => apply(s.xf!, q) : undefined, c.map)
        // what a click takes: the shown piece under the cursor, the part of a hatch under it
        const geo = whole && pickedPart(whole, regionsOf(c.chain, c.map), c.map ? c.map(c.local) : c.local, (opts.radiusPx ?? 6) * wpp)
        if (geo) {
          const blocks = c.chain.map(l => l.ref.blockName)
          return {
            path: [...c.chain.map(l => l.ref.objectId), s.leaf.objectId],
            type: s.leaf.type,
            layer: s.leaf.layer,
            geometry: geo,
            ...(geo !== whole ? { partial: true } : {}),
            viaViewport: !!c.map,
            viewportId: c.viewportId,
            container: blocks.length ? blocks[blocks.length - 1] : undefined,
            choice
          }
        }
      }
    }

    // nothing but blocks under the cursor: the smallest block itself
    const b = cands.find(c => c.ent instanceof AcDbBlockReference)
    if (b && b.ent instanceof AcDbBlockReference) {
      const geo = this.blockGeometry(b.ent, IDENTITY, b.map)
      if (geo) return { path: [b.ent.objectId], type: b.ent.type, layer: b.ent.layer, blockName: b.ent.blockName, geometry: geo, viaViewport: !!b.map, viewportId: b.viewportId }
    }
    return null
  }

  /** Dimension whose anonymous block owns `e`, if any (dimensions are drawn from such blocks). */
  private dimensionOwning(e: AcDbEntity): AcDbDimension | undefined {
    const owner = this.db.tables.blockTable.getIdAt(e.ownerId)
    if (!owner || owner.isModelSapce || owner.isPaperSapce) return undefined
    if (!this.dimIndex || this.dimIndex.db !== this.db) {
      const map = new Map<string, AcDbDimension>()
      for (const btr of this.db.tables.blockTable.newIterator())
        for (const x of btr.newIterator()) if (x instanceof AcDbDimension && x.dimBlockId) map.set(x.dimBlockId, x)
      this.dimIndex = { db: this.db, map }
    }
    return this.dimIndex.map.get(owner.name)
  }

  /** Nested inserts under point `p` (deepest, smallest first at each level), below `top`. */
  private chainAtPoint(top: ChainLink, p: Pt): ChainLink[] {
    const out: ChainLink[] = []
    let cur = top
    for (let depth = 0; depth < MAX_NESTING; depth++) {
      const btr = cur.ref.blockTableRecord
      if (!btr) break
      let best: { link: ChainLink; a: number } | undefined
      for (const e of btr.newIterator()) {
        if (!(e instanceof AcDbBlockReference)) continue
        const box = boxFrom(e, q => apply(cur.xf, q))
        if (!box || !inBox(p, box)) continue
        const a = (box.maxX - box.minX) * (box.maxY - box.minY)
        if (!best || a < best.a) best = { link: { ref: e, xf: compose(cur.xf, fromMatrix4(e.blockTransform.elements)) }, a }
      }
      if (!best) break
      out.push(best.link)
      cur = best.link
    }
    return out
  }

  /** The smallest non-block entity of the innermost insert whose box contains `p`. */
  private leafAtPoint(link: ChainLink, p: Pt): AcDbEntity | undefined {
    const btr = link.ref.blockTableRecord
    if (!btr) return undefined
    let best: { e: AcDbEntity; a: number } | undefined
    for (const e of btr.newIterator()) {
      if (e instanceof AcDbBlockReference) continue
      const box = boxFrom(e, q => apply(link.xf, q))
      if (!box || !inBox(p, box)) continue
      const a = (box.maxX - box.minX) * (box.maxY - box.minY)
      if (!best || a < best.a) best = { e, a }
    }
    return best?.e
  }

  /** Chain of nested inserts from `top` down to the block definition `targetBtrId`, preferring the one under `p`. */
  private findChain(top: AcDbBlockReference, targetBtrId: string, topXf: Affine, p: Pt): ChainLink[] | null {
    const start = top.blockTableRecord
    if (!start) return null
    if (start.objectId === targetBtrId) return []
    // which block definitions lead to the target: cached per drawing (picking runs on every mouse move)
    if (!this.reachCache || this.reachCache.db !== this.db) this.reachCache = { db: this.db, map: new Map() }
    let reach = this.reachCache.map.get(targetBtrId)
    if (!reach) this.reachCache.map.set(targetBtrId, (reach = new Map<string, boolean>()))
    const reaches = (btrId: string, depth: number): boolean => {
      if (btrId === targetBtrId) return true
      if (depth > MAX_NESTING) return false
      const known = reach.get(btrId)
      if (known !== undefined) return known
      reach.set(btrId, false) // cycle guard
      const btr = this.db.tables.blockTable.getIdAt(btrId)
      let ok = false
      if (btr)
        for (const e of btr.newIterator())
          if (e instanceof AcDbBlockReference && e.blockTableRecord && reaches(e.blockTableRecord.objectId, depth + 1)) {
            ok = true
            break
          }
      reach.set(btrId, ok)
      return ok
    }
    const walk = (btrId: string, xf: Affine, depth: number): ChainLink[] | null => {
      if (btrId === targetBtrId) return []
      if (depth > MAX_NESTING) return null
      const btr = this.db.tables.blockTable.getIdAt(btrId)
      if (!btr) return null
      let fallback: ChainLink[] | null = null
      for (const e of btr.newIterator()) {
        if (!(e instanceof AcDbBlockReference) || !e.blockTableRecord) continue
        const childId = e.blockTableRecord.objectId
        if (!reaches(childId, depth + 1)) continue
        const box = boxFrom(e, q => apply(xf, q))
        const under = !!box && inBox(p, box)
        if (!under && fallback) continue
        const cxf = compose(xf, fromMatrix4(e.blockTransform.elements))
        const rest = walk(childId, cxf, depth + 1)
        if (!rest) continue
        const link = [{ ref: e, xf: cxf }, ...rest]
        if (under) return link // the insert under the cursor
        fallback = link
      }
      return fallback
    }
    return walk(start.objectId, topXf, 1)
  }

  private blockGeometry(ref: AcDbBlockReference, parentXf: Affine, map?: (p: Pt) => Pt): CadGeometry | null {
    const T = (q: Pt) => {
      const w = apply(parentXf, q)
      return map ? map(w) : w
    }
    const box = boxFrom(ref, T)
    if (!box) return null
    return { kind: 'block', insert: T(ref.position), box }
  }

  /** Extract planar geometry; `xf` maps block-definition coords to world, `map` world → paper. */
  private geometryOf(e: AcDbEntity, xf?: (p: Pt) => Pt, map?: (p: Pt) => Pt): CadGeometry | null {
    const T = (p: Pt): Pt => {
      let q = { x: p.x, y: p.y }
      if (xf) q = xf(q)
      if (map) q = map(q)
      return { x: q.x, y: q.y }
    }
    const simple = !xf && !map
    // Under a similarity (uniform scale, rotation, mirror) circles and arcs stay exact; under a
    // non-uniform one (a block scaled differently in X and Y) they become ellipses: finely tessellated.
    const sim = simple ? { scale: 1, rot: 0, mirror: false } : similarityOf(T)
    const curve = (verts: BulgeVertex[], closed: boolean): CadGeometry =>
      sim
        ? { kind: 'curve', vertices: verts.map(v => ({ ...T(v), bulge: sim.mirror ? -(v.bulge ?? 0) : v.bulge ?? 0 })), closed }
        : { kind: 'curve', vertices: tessellateBulgePolyline(verts, closed, FINE_STEP).map(T), closed }
    if (e instanceof AcDbLine) return { kind: 'curve', vertices: [T(e.startPoint), T(e.endPoint)], closed: false }
    if (e instanceof AcDbPolyline) return curve(polylineVertices(e), e.closed)
    if (e instanceof AcDb2dPolyline) {
      const n = e.numberOfVertices
      const v: BulgeVertex[] = []
      for (let i = 0; i < n; i++) {
        const p = e.getPointAt(i)
        v.push({ x: p.x, y: p.y, bulge: e.getBulgeAt(i) })
      }
      return curve(v, e.closed)
    }
    if (e instanceof AcDbCircle) {
      if (sim) return { kind: 'circle', center: T(e.center), radius: e.radius * sim.scale }
      const pts = circlePoints({ x: e.center.x, y: e.center.y }, e.radius, FINE_SEGMENTS).map(T)
      return { kind: 'curve', vertices: pts, closed: true }
    }
    if (e instanceof AcDbArc) {
      if (sim) {
        const a = arcAnglesThrough(e.startAngle, e.endAngle, sim)
        return { kind: 'arc', center: T(e.center), radius: e.radius * sim.scale, start: a.start, end: a.end }
      }
      const pts: Pt[] = []
      const sweep = arcSweep(e.startAngle, e.endAngle)
      const n = Math.max(8, Math.ceil((sweep / (2 * Math.PI)) * FINE_SEGMENTS))
      for (let i = 0; i <= n; i++) {
        const t = e.startAngle + (sweep * i) / n
        pts.push(T({ x: e.center.x + e.radius * Math.cos(t), y: e.center.y + e.radius * Math.sin(t) }))
      }
      return { kind: 'curve', vertices: pts, closed: false }
    }
    if (e instanceof AcDbEllipse || e instanceof AcDbSpline) {
      const pts = smoothCurvePoints(e)
      if (pts) return { kind: 'curve', vertices: pts.points.map(T), closed: pts.closed, smooth: true }
    }
    if (e instanceof AcDbHatch) {
      const scale = xf || map ? areaScale(T) : 1
      const own = hatchLoops(e)
      if (own) return { kind: 'region', loops: own.loops.map(l => l.map(T)), area: e.area * scale, parts: own.parts }
      const box = boxFrom(e, T)
      return { kind: 'region', loops: box ? [boxLoop(box)] : [], area: e.area * scale }
    }
    if (e instanceof AcDbBlockReference) {
      const box = boxFrom(e, T)
      if (!box) return null
      return { kind: 'block', insert: T(e.position), box }
    }
    if (e instanceof AcDbDimension) {
      // extents of a dimension may be empty: fall back to the box of its anonymous block
      let box = boxFrom(e, T)
      const blk = e.dimBlockId ? this.db.tables.blockTable.getAt(e.dimBlockId) : undefined
      if (!box && blk) for (const x of blk.newIterator()) box = unionBox(box, boxFrom(x, T))
      if (!box) return null
      let value: number | undefined
      try {
        value = e.measurement
      } catch {
        value = undefined
      }
      if (value !== undefined && (xf || map)) value = dimensionThrough(e, value, T, sim)
      return { kind: 'dimension', value, box }
    }
    const box = boxFrom(e, T)
    return box ? { kind: 'other', box } : null
  }

  /** Model → sheet through a viewport of the active sheet; undefined when there is no such viewport. */
  private viewportMapper(viewportId: string): { map: (p: Pt) => Pt; contains: (p: Pt) => boolean } | undefined {
    try {
      const m = this.view.getViewportCoordinateMapper(viewportId as never)
      if (!m) return undefined
      return {
        map: q => {
          const r = m.modelToPaper(q)
          return { x: r.x, y: r.y }
        },
        contains: q => m.containsPaperPoint(q)
      }
    } catch {
      return undefined
    }
  }

  objectGeometry(path: readonly string[], viewportId?: string): ObjectGeometry | null {
    if (!this.isOpen || !path.length) return null
    const bt = this.db.tables.blockTable
    let ent = bt.getEntityById(path[0])
    // an object of the model counted through a viewport of this sheet: its geometry mapped onto the sheet
    const vp = viewportId ? this.viewportMapper(viewportId) : undefined
    if (viewportId && !vp) return null
    const owner = vp ? this.view.modelSpaceBtrId : this.spaceId()
    if (!ent || ent.ownerId !== owner) return null
    const map = vp?.map
    // down the chain of inserts: the transform of the parent of the last object
    let xf: Affine = IDENTITY
    // clip boundaries of the clipped block references on the way (XCLIP), on the active layout
    const M = (a: Affine) => (q: Pt) => (map ? map(apply(a, q)) : apply(a, q))
    const regions: ClipRegion[] = []
    for (let i = 1; i < path.length; i++) {
      if (!(ent instanceof AcDbBlockReference)) return null
      xf = compose(xf, fromMatrix4(ent.blockTransform.elements))
      const r = clipOf(ent)
      if (r) regions.push(mapRegion(r, M(xf)))
      const next = bt.getEntityById(path[i])
      if (!next) return null
      ent = next
    }
    const out: CadGeometry[] = []
    const add = (e: AcDbEntity, exf: Affine, depth: number, regs: readonly ClipRegion[]) => {
      if (out.length >= MAX_OBJECT_PARTS || depth > MAX_NESTING) return
      if (e instanceof AcDbBlockReference) {
        const btr = e.blockTableRecord
        if (!btr) return
        const bxf = fromMatrix4(e.blockTransform.elements)
        const own = clipOf(e)
        // a MINSERT is all its copies (rows × columns, offsets in the parent's coordinates)
        for (const off of arrayOffsets(e)) {
          const cxf = compose(exf, compose([1, 0, 0, 1, off.x, off.y], bxf))
          const inner = own ? [...regs, mapRegion(own, M(cxf))] : regs
          for (const x of btr.newIterator()) add(x, cxf, depth + 1, inner)
        }
        return
      }
      const g = this.geometryOf(e, exf === IDENTITY ? undefined : q => apply(exf, q), map)
      // inside a block only the linework: texts, hatches and the like would show as boxes
      if (g && (depth === 0 || g.kind === 'curve' || g.kind === 'circle' || g.kind === 'arc')) out.push(...clipGeometry(g, regs))
    }
    add(ent, xf, 0, regions)
    if (!out.length) return null
    if (!(ent instanceof AcDbBlockReference)) return { parts: out }
    const insert = apply(xf, ent.position)
    return { parts: out, insert: map ? map(insert) : insert }
  }

  // ------------------------------------------------------------------ counting
  /** Is a layer shown (on and not frozen)? Unknown layers are. */
  private layerShown(): (name: string) => boolean {
    const cache = new Map<string, boolean>()
    const lt = this.db.tables.layerTable
    return name => {
      let v = cache.get(name)
      if (v === undefined) {
        const l = lt.getAt(name)
        v = !l || (!l.isOff && !l.isFrozen)
        cache.set(name, v)
      }
      return v
    }
  }

  /** The dynamic block an anonymous block reference (`*U…`) shows a state of; else its own block name. */
  private familyResolver(): (e: AcDbBlockReference) => string {
    const db = this.db
    const cache = new Map<string, string>()
    return e => {
      const n = e.blockName
      if (!acdbIsAnonymousUserBlockName(n)) return n
      let fam = cache.get(n)
      if (fam !== undefined) return fam
      fam = n
      try {
        const id = new AcDbDynBlockReference(e).dynamicBlockTableRecord(db)
        const btr = id ? db.tables.blockTable.getIdAt(id) : undefined
        if (btr?.name) fam = btr.name
      } catch {
        /* not a dynamic block: counted by its own name */
      }
      cache.set(n, fam)
      return fam
    }
  }

  /** A reference of the block `name` anywhere in the drawing (the active layout first). */
  private someReferenceOf(name: string): AcDbBlockReference | undefined {
    const bt = this.db.tables.blockTable
    const first = bt.getIdAt(this.spaceId())
    const records = [...(first ? [first] : []), ...bt.newIterator()]
    for (const btr of records) for (const e of btr.newIterator()) if (e instanceof AcDbBlockReference && e.blockName === name) return e
    return undefined
  }

  countBlocks(blockName: string, viaViewport = false, opts: BlockCountOptions = {}): BlockCountResult {
    const db = this.db
    const layoutId = this.spaceId()
    const spaces = [layoutId]
    const modelId = this.view.modelSpaceBtrId
    if (viaViewport && modelId && modelId !== layoutId) spaces.push(modelId)
    // what is counted: the block itself (exact), or every state of the dynamic block it belongs to
    const familyOf = this.familyResolver()
    let target = blockName
    if (!opts.exact) {
      const sample = acdbIsAnonymousUserBlockName(blockName) ? this.someReferenceOf(blockName) : undefined
      if (sample) target = familyOf(sample)
    }
    const names = new Set<string>([target])
    const matches = (e: AcDbBlockReference) => {
      const hit = opts.exact ? e.blockName === blockName : e.blockName === target || familyOf(e) === target
      if (hit) names.add(e.blockName)
      return hit
    }
    // layers switched off: their references do not count (objects on layer 0 in a block take the layer of the insert)
    const shown = this.layerShown()
    const effLayer = (e: AcDbEntity, parent: string | undefined) => (e.layer === '0' && parent !== undefined ? parent : e.layer)
    // occurrences inside one insert of a block definition (memoised per layer of the insert, cycle-safe)
    const memo = new Map<string, number>()
    const inside = (btrId: string, depth: number, parent: string, visibleOnly: boolean): number => {
      if (depth > MAX_NESTING) return 0
      const key = `${btrId}|${parent}|${visibleOnly ? 1 : 0}`
      const cached = memo.get(key)
      if (cached !== undefined) return cached
      memo.set(key, 0)
      const btr = db.tables.blockTable.getIdAt(btrId)
      let n = 0
      if (btr)
        for (const e of btr.newIterator()) {
          if (!(e instanceof AcDbBlockReference)) continue
          const eff = effLayer(e, parent)
          if (visibleOnly && !shown(eff)) continue
          if (matches(e)) n += arrayMultiplier(e)
          else n += within(e, depth + 1, eff, visibleOnly)
        }
      memo.set(key, n)
      return n
    }
    // occurrences inside one reference `e` (all its copies), through its clip (XCLIP) and those around it (`outer`:
    // the transform from the coordinates of the block holding `e` to the boundaries, and the boundaries): a clipped
    // reference counts what its boundary shows, by insertion point, so it is walked, not taken from the memo
    const within = (e: AcDbBlockReference, depth: number, parent: string, visibleOnly: boolean, outer?: { xf: Affine; regs: ClipRegion[] }): number => {
      const child = e.blockTableRecord
      if (!child) return 0
      const own = clipOf(e)
      if (!own && !outer) return arrayMultiplier(e) * inside(child.objectId, depth, parent, visibleOnly)
      const bxf = fromMatrix4(e.blockTransform.elements)
      let n = 0
      for (const off of arrayOffsets(e)) {
        const local = compose([1, 0, 0, 1, off.x, off.y], bxf)
        const xf = outer ? compose(outer.xf, local) : local
        const regs = own ? [...(outer?.regs ?? []), mapRegion(own, q => apply(xf, q))] : outer!.regs
        n += insideClipped(child.objectId, depth, parent, visibleOnly, xf, regs)
      }
      return n
    }
    const insideClipped = (btrId: string, depth: number, parent: string, visibleOnly: boolean, xf: Affine, regs: ClipRegion[]): number => {
      if (depth > MAX_NESTING) return 0
      const btr = db.tables.blockTable.getIdAt(btrId)
      let n = 0
      if (btr)
        for (const e of btr.newIterator()) {
          if (!(e instanceof AcDbBlockReference)) continue
          const eff = effLayer(e, parent)
          if (visibleOnly && !shown(eff)) continue
          if (matches(e)) {
            for (const off of arrayOffsets(e)) if (visibleIn(apply(xf, { x: e.position.x + off.x, y: e.position.y + off.y }), regs)) n++
          } else n += within(e, depth + 1, eff, visibleOnly, { xf, regs })
        }
      return n
    }
    const visibleOnly = !opts.allLayers
    let count = 0
    let all = 0
    const instances: PickedObject[] = []
    // occurrences in the model are outlined on the sheet through the viewport that shows them (the first one)
    const mappers = viaViewport && modelId && modelId !== layoutId ? this.viewports().map(v => ({ id: v.id, m: this.viewportMapper(v.id) })).filter(x => !!x.m) : []
    const outlineOf = (e: AcDbBlockReference, xf: Affine, inModel: boolean): { geo: CadGeometry | null; viewportId?: string } | null => {
      if (!inModel) return { geo: this.blockGeometry(e, xf) }
      const ins = apply(xf, e.position)
      for (const { id, m } of mappers) if (m!.contains(m!.map(ins))) return { geo: this.blockGeometry(e, xf, m!.map), viewportId: id }
      return null
    }
    // walk with composed transforms to outline every occurrence on the active layout
    const walk = (btrId: string, xf: Affine, path: string[], depth: number, outline: boolean, parent: string | undefined, inModel = false, regs: readonly ClipRegion[] = []) => {
      const btr = db.tables.blockTable.getIdAt(btrId)
      if (!btr || depth > MAX_NESTING) return
      for (const e of btr.newIterator()) {
        if (!(e instanceof AcDbBlockReference)) continue
        const eff = effLayer(e, parent)
        const visible = !visibleOnly || shown(eff)
        if (matches(e)) {
          if (depth === 0) {
            all += arrayMultiplier(e)
            if (visible) count += arrayMultiplier(e)
          }
          if (visible && outline && instances.length < MAX_OUTLINES && arrayOffsets(e).some(off => visibleIn(apply(xf, { x: e.position.x + off.x, y: e.position.y + off.y }), regs))) {
            const o = outlineOf(e, xf, inModel)
            if (o?.geo)
              instances.push({ path: [...path, e.objectId], type: e.type, layer: e.layer, blockName: e.blockName, geometry: o.geo, ...(o.viewportId ? { viaViewport: true, viewportId: o.viewportId } : {}) })
          }
        } else if (e.blockTableRecord) {
          const childId = e.blockTableRecord.objectId
          if (depth === 0) {
            all += within(e, 1, eff, false)
            if (!visible) continue
          } else if (!visible) continue
          const n = within(e, depth + 1, eff, visibleOnly)
          if (!n) continue
          if (depth === 0) count += n
          if (outline && instances.length < MAX_OUTLINES) {
            const cxf = compose(xf, fromMatrix4(e.blockTransform.elements))
            const own = clipOf(e)
            walk(childId, cxf, [...path, e.objectId], depth + 1, outline, eff, inModel, own ? [...regs, mapRegion(own, q => apply(cxf, q))] : regs)
          }
        }
      }
    }
    for (const spaceId of spaces) {
      const inModel = spaceId !== layoutId
      walk(spaceId, IDENTITY, [], 0, !inModel || mappers.length > 0, undefined, inModel)
    }
    if (opts.within) {
      // in a box: every occurrence by its own insertion point — each copy of an array, each nested one
      const W = opts.within
      const inBox = (q: Pt) => q.x >= W.minX && q.x <= W.maxX && q.y >= W.minY && q.y <= W.maxY
      const onSheet = (q: Pt): Pt | undefined => q
      const throughViewport = (q: Pt): Pt | undefined => {
        for (const { m } of mappers) {
          const s = m!.map(q)
          if (m!.contains(s)) return s
        }
        return undefined
      }
      count = 0
      all = 0
      const walkIn = (btrId: string, xf: Affine, depth: number, parent: string | undefined, visible: boolean, place: (q: Pt) => Pt | undefined, regs: readonly ClipRegion[] = []) => {
        const btr = db.tables.blockTable.getIdAt(btrId)
        if (!btr || depth > MAX_NESTING) return
        for (const e of btr.newIterator()) {
          if (!(e instanceof AcDbBlockReference)) continue
          const eff = effLayer(e, parent)
          const vis = visible && (!visibleOnly || shown(eff))
          const hit = matches(e)
          const childId = hit ? undefined : e.blockTableRecord?.objectId
          // a block with no occurrence inside is not walked
          if (!hit && (!childId || !inside(childId, depth + 1, eff, false))) continue
          const bt = hit ? undefined : fromMatrix4(e.blockTransform.elements)
          for (const off of arrayOffsets(e)) {
            if (hit) {
              const w = apply(xf, { x: e.position.x + off.x, y: e.position.y + off.y })
              const q = visibleIn(w, regs) ? place(w) : undefined
              if (q && inBox(q)) {
                all++
                if (vis) count++
              }
            } else {
              const cxf = compose(xf, compose([1, 0, 0, 1, off.x, off.y], bt!))
              const own = clipOf(e)
              walkIn(childId!, cxf, depth + 1, eff, vis, place, own ? [...regs, mapRegion(own, q => apply(cxf, q))] : regs)
            }
          }
        }
      }
      for (const spaceId of spaces) {
        const inModel = spaceId !== layoutId
        if (inModel && !mappers.length) continue
        walkIn(spaceId, IDENTITY, 0, undefined, true, inModel ? throughViewport : onSheet)
      }
    }
    return { count, instances, name: target, hidden: Math.max(0, all - count), names: [...names] }
  }

  // ------------------------------------------------------------------ linework (room by click)
  linework(box: Box, opts: { layers?: readonly string[]; max?: number } = {}): LineworkPart[] {
    if (!this._isOpen) return []
    const bt = this.db.tables.blockTable
    const layoutId = this.spaceId()
    const space = bt.getIdAt(layoutId)
    if (!space) return []
    const max = opts.max ?? 60000
    const only = opts.layers?.length ? new Set(opts.layers.map(l => l.toLowerCase())) : undefined
    const shown = this.layerShown()
    const out: LineworkPart[] = []
    const touches = (b: Box | null) => !!b && b.minX <= box.maxX && b.maxX >= box.minX && b.minY <= box.maxY && b.maxY >= box.minY
    // `map` — model → sheet through a viewport, whose frame `clip` is
    const walk = (btr: NonNullable<typeof space>, xf: Affine | undefined, depth: number, parent: string | undefined, map?: (q: Pt) => Pt, clip?: Box, regs: readonly ClipRegion[] = []) => {
      if (depth > MAX_NESTING) return
      const X = xf ? (q: Pt) => apply(xf, q) : undefined
      const T = X && map ? (q: Pt) => map(X(q)) : (X ?? map ?? ((q: Pt) => q))
      for (const e of btr.newIterator()) {
        if (out.length >= max) return
        const eff = e.layer === '0' && parent !== undefined ? parent : e.layer
        if (!shown(eff)) continue
        if (e instanceof AcDbBlockReference) {
          const child = e.blockTableRecord
          if (!child || !touches(boxFrom(e, T))) continue
          const cxf = compose(xf ?? IDENTITY, fromMatrix4(e.blockTransform.elements))
          // a clipped block reference (XCLIP) bounds only the part of its block that is shown
          const own = clipOf(e)
          const inner = own ? [...regs, mapRegion(own, q => (map ? map(apply(cxf, q)) : apply(cxf, q)))] : regs
          walk(child, cxf, depth + 1, eff, map, clip, inner)
          continue
        }
        if (only && !only.has(eff.toLowerCase())) continue
        if (!(e instanceof AcDbLine || e instanceof AcDbPolyline || e instanceof AcDb2dPolyline || e instanceof AcDbArc || e instanceof AcDbCircle)) continue
        if (!touches(boxFrom(e, T))) continue
        const g = this.geometryOf(e, X, map)
        if (g && (g.kind === 'curve' || g.kind === 'arc' || g.kind === 'circle')) for (const piece of clipGeometry(g, regs)) out.push(clip ? { geo: piece, clip } : { geo: piece })
      }
    }
    walk(space, undefined, 0, undefined)
    // a paper sheet: the plan seen through its viewports, cut at their frames — which bound it as well
    const modelId = this.view.modelSpaceBtrId
    const model = modelId && modelId !== layoutId ? bt.getIdAt(modelId) : undefined
    if (model)
      for (const v of this.viewports()) {
        if (out.length >= max) break
        if (!touches(v.frame)) continue
        const m = this.viewportMapper(v.id)
        if (!m) continue
        out.push({ geo: { kind: 'curve', vertices: boxLoop(v.frame).map(q => ({ ...q, bulge: 0 })), closed: true } })
        walk(model, undefined, 0, undefined, m.map, v.frame)
      }
    return out
  }
}

// ---------------------------------------------------------------- helpers

/** The PDF importer, loaded on the first PDF (it costs nothing until then). */
function pdfImporter(): Promise<typeof import('./pdfImport')> {
  return import('./pdfImport')
}

/** Viewports of a PDF page with their stated scales, as sheet viewports (ids by their frames). */
function pdfSheetViewports(list: readonly PdfViewportScale[]): SheetViewport[] {
  const ids = pdfViewportIds(list)
  return list.map((v, i) => {
    const xs = v.polygon.map(p => p.x)
    const ys = v.polygon.map(p => p.y)
    return { id: ids[i], frame: { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) }, scale: 0.001 / v.metresPerUnit, metresPerUnit: v.metresPerUnit }
  })
}

/**
 * Clip boundary of a block reference (XCLIP: an enabled spatial filter) in the coordinates of its block, or
 * undefined. Cached: the viewer does not edit drawings.
 */
let clipCache = new WeakMap<AcDbBlockReference, ClipRegion | null>()
function clipOf(e: AcDbBlockReference): ClipRegion | undefined {
  let c = clipCache.get(e)
  if (c === undefined) {
    c = null
    try {
      const u = acdbBuildSpatialClipUserData(e)
      if (u && u.points.length >= 3) c = { polygon: u.points.map(q => ({ x: q.x, y: q.y })), inverted: !!u.inverted }
    } catch {
      c = null
    }
    clipCache.set(e, c)
  }
  return c ?? undefined
}

/** Clip boundaries of a chain of block references, in the coordinates of its top (or through `map`). */
function regionsOf(chain: readonly ChainLink[], map?: (q: Pt) => Pt): ClipRegion[] {
  const out: ClipRegion[] = []
  for (const l of chain) {
    const r = clipOf(l.ref)
    if (r) out.push(mapRegion(r, q => (map ? map(apply(l.xf, q)) : apply(l.xf, q))))
  }
  return out
}

/** Is point `p` (in the coordinates of the chain's top) shown through the clips of a chain of block references? */
function shownThrough(chain: readonly ChainLink[], p: Pt): boolean {
  for (const l of chain) {
    const r = clipOf(l.ref)
    if (r && !visibleIn(p, [mapRegion(r, q => apply(l.xf, q))])) return false
  }
  return true
}

/** MINSERT (`AcDbMInsertBlock` since data-model 1.16): a block reference with rows × columns stands for that many copies. */
function arrayMultiplier(e: AcDbBlockReference): number {
  return e instanceof AcDbMInsertBlock ? Math.max(1, e.columns || 1) * Math.max(1, e.rows || 1) : 1
}

/** MINSERT: where its copies are, as offsets from its insertion point in the space holding it ([0,0] for one insert). */
function arrayOffsets(e: AcDbBlockReference): Pt[] {
  if (!(e instanceof AcDbMInsertBlock)) return [{ x: 0, y: 0 }]
  const cols = Math.max(1, e.columns || 1)
  const rows = Math.max(1, e.rows || 1)
  if (cols * rows === 1) return [{ x: 0, y: 0 }]
  const c = Math.cos(e.rotation || 0)
  const s = Math.sin(e.rotation || 0)
  const out: Pt[] = []
  for (let r = 0; r < rows; r++)
    for (let k = 0; k < cols; k++) {
      const dx = k * (e.columnSpacing || 0)
      const dy = r * (e.rowSpacing || 0)
      out.push({ x: c * dx - s * dy, y: s * dx + c * dy })
    }
  return out
}

/** LWPOLYLINE vertices with bulges. mlightcad keeps them in the geometry object. */
function polylineVertices(pl: AcDbPolyline): BulgeVertex[] {
  const geo = (pl as unknown as { _geo?: { vertices?: { x: number; y: number; bulge?: number }[] } })._geo
  if (geo?.vertices?.length) return geo.vertices.map(v => ({ x: v.x, y: v.y, bulge: v.bulge ?? 0 }))
  const out: BulgeVertex[] = []
  for (let i = 0; i < pl.numberOfVertices; i++) {
    const p = pl.getPoint2dAt(i)
    out.push({ x: p.x, y: p.y, bulge: 0 })
  }
  return out
}

/**
 * The value of a dimension seen through a transform (block insert, xref, sheet viewport). Angles do not
 * change; a length scales with a uniform scale, and under a non-uniform one along the dimension's own
 * direction (aligned: between its definition points; rotated: along its rotation). Other dimensions
 * under a non-uniform scale: the mean scale (an approximation).
 */
function dimensionThrough(e: AcDbDimension, value: number, T: (p: Pt) => Pt, sim: { scale: number } | null): number {
  if (e instanceof AcDb3PointAngularDimension) return value
  if (sim) return value * sim.scale
  if (e instanceof AcDbAlignedDimension) {
    const p1 = e.xLine1Point
    const p2 = e.xLine2Point
    const dir =
      e instanceof AcDbRotatedDimension ? { x: Math.cos(e.rotation), y: Math.sin(e.rotation) } : { x: p2.x - p1.x, y: p2.y - p1.y }
    const len = Math.hypot(dir.x, dir.y)
    if (len > 0) {
      const u = { x: dir.x / len, y: dir.y / len }
      // the measured span along the direction, before and after the transform
      const before = Math.abs((p2.x - p1.x) * u.x + (p2.y - p1.y) * u.y)
      const a = T(p1)
      const b = T(p2)
      const o = T({ x: 0, y: 0 })
      const d = T(u)
      const du = { x: d.x - o.x, y: d.y - o.y }
      const dl = Math.hypot(du.x, du.y)
      const after = dl > 0 ? Math.abs(((b.x - a.x) * du.x + (b.y - a.y) * du.y) / dl) : 0
      if (before > 0 && after > 0) return (value * after) / before
    }
  }
  return value * Math.sqrt(areaScale(T))
}

/** Tessellation of ellipses (circles and arcs under a non-uniform scale): area error below 0.01 %. */
const FINE_SEGMENTS = 256
const FINE_STEP = Math.PI / 128

function areaScale(T: (p: Pt) => Pt): number {
  const o = T({ x: 0, y: 0 })
  const ex = T({ x: 1, y: 0 })
  const ey = T({ x: 0, y: 1 })
  return Math.abs((ex.x - o.x) * (ey.y - o.y) - (ex.y - o.y) * (ey.x - o.x))
}

function inBox(p: Pt, b: Box): boolean {
  const tx = (b.maxX - b.minX) * 0.01 + 1e-9
  const ty = (b.maxY - b.minY) * 0.01 + 1e-9
  return p.x >= b.minX - tx && p.x <= b.maxX + tx && p.y >= b.minY - ty && p.y <= b.maxY + ty
}

/**
 * Extents of an entity in its own block coordinates. Computing them for a block reference walks
 * its whole definition, so they are cached: the viewer does not edit drawings.
 */
let extentsCache = new WeakMap<AcDbEntity, { min: Pt; max: Pt } | null>()
/** DXF type of an object kept as unknown (its tags only, not drawn); '' for any other. Not exported by mlightcad. */
function unknownTypeOf(e: AcDbEntity): string {
  const u = e as unknown as { dxfTypeName?: unknown; rawTags?: unknown }
  return u.rawTags !== undefined && typeof u.dxfTypeName === 'string' ? u.dxfTypeName.toUpperCase() : ''
}

/** Object types holding ACIS modeler data. */
const ACIS_TYPES = new Set(['3DSOLID', 'REGION', 'BODY', 'SURFACE', 'PLANESURFACE', 'EXTRUDEDSURFACE', 'LOFTEDSURFACE', 'REVOLVEDSURFACE', 'SWEPTSURFACE'])

/** Block contents changed (an xref was loaded): extents of inserts must be recomputed. */
function resetExtentsCache(): void {
  extentsCache = new WeakMap()
}
function localExtents(e: AcDbEntity): { min: Pt; max: Pt } | null {
  if (extentsCache.has(e)) return extentsCache.get(e)!
  let res: { min: Pt; max: Pt } | null = null
  try {
    const ext = (e as unknown as { geometricExtents?: { min: Pt; max: Pt; isEmpty?: () => boolean } }).geometricExtents
    if (ext && !ext.isEmpty?.() && Number.isFinite(ext.min.x)) res = { min: { x: ext.min.x, y: ext.min.y }, max: { x: ext.max.x, y: ext.max.y } }
  } catch {
    res = null
  }
  extentsCache.set(e, res)
  return res
}

function boxFrom(e: AcDbEntity, T: (p: Pt) => Pt): Box | null {
  const ext = localExtents(e)
  if (!ext) return null
  const pts = [
    T({ x: ext.min.x, y: ext.min.y }),
    T({ x: ext.max.x, y: ext.min.y }),
    T({ x: ext.max.x, y: ext.max.y }),
    T({ x: ext.min.x, y: ext.max.y })
  ]
  return {
    minX: Math.min(...pts.map(p => p.x)),
    minY: Math.min(...pts.map(p => p.y)),
    maxX: Math.max(...pts.map(p => p.x)),
    maxY: Math.max(...pts.map(p => p.y))
  }
}

/** Most points of a hatch outline taken; a heavier one (a fill traced from a PDF, say) keeps its box. */
const MAX_HATCH_POINTS = 20_000
/** Points per arc or ellipse edge of a hatch boundary. */
const HATCH_ARC_POINTS = 32

/** Points along an ellipse or a spline (its own coordinates), closed ones without the repeated first point. */
function smoothCurvePoints(e: AcDbEllipse | AcDbSpline): { points: Pt[]; closed: boolean } | undefined {
  try {
    const a = e.startParam
    const b = e.endParam
    if (!Number.isFinite(a) || !Number.isFinite(b) || b === a) return undefined
    const closed = e.closed
    const n = e instanceof AcDbEllipse ? Math.max(16, Math.ceil((Math.abs(b - a) / (2 * Math.PI)) * 128)) : 128
    const points: Pt[] = []
    for (let i = 0; i <= (closed ? n - 1 : n); i++) {
      const p = e.getPointAtParam(a + ((b - a) * i) / n)
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) points.push({ x: p.x, y: p.y })
    }
    return points.length > 1 ? { points, closed } : undefined
  } catch {
    return undefined
  }
}

/**
 * Boundary loops of a hatch in layout coordinates, the largest first (the outline a measurement takes);
 * empty when they cannot be read, the hatch is not in the drawing plane or has too many points.
 */
function hatchLoops(e: AcDbHatch): { loops: Pt[][]; parts: RingPart[] } | undefined {
  let c = hatchCache.get(e)
  if (c === undefined) hatchCache.set(e, (c = readHatchLoops(e) ?? null))
  return c ?? undefined
}
/** Rings of hatches in their own coordinates, sorted, with their parts: read once (picking runs on every mouse move). */
let hatchCache = new WeakMap<AcDbHatch, { loops: Pt[][]; parts: RingPart[] } | null>()
function readHatchLoops(e: AcDbHatch): { loops: Pt[][]; parts: RingPart[] } | undefined {
  // loops are in the hatch's object coordinates: in the plane they are world x, y; seen from below x is mirrored
  let nz = 1
  try {
    nz = e.normal.z
  } catch {
    nz = 1
  }
  const flip = nz < 0 ? -1 : 1
  if (Math.abs(Math.abs(nz) - 1) > 1e-9) return undefined
  const out: Pt[][] = []
  let total = 0
  try {
    for (const l of e.loops) {
      const pts = l.getPoints(HATCH_ARC_POINTS).map(q => ({ x: flip * q.x, y: q.y }))
      const last = pts[pts.length - 1]
      if (pts.length > 1 && Math.hypot(last.x - pts[0].x, last.y - pts[0].y) < 1e-9) pts.pop()
      if (pts.length < 3 || !pts.every(q => Number.isFinite(q.x) && Number.isFinite(q.y))) continue
      total += pts.length
      if (total > MAX_HATCH_POINTS) return undefined
      out.push(pts)
    }
  } catch {
    return undefined
  }
  if (!out.length) return undefined
  // a boundary written twice is one (otherwise even-odd takes its inside as outside)
  const loops = uniqueRings(out.map(l => ({ l, a: polygonArea(l) })).sort((a, b) => b.a - a.a).map(x => x.l))
  return { loops, parts: regionParts(loops) }
}

function boxLoop(b: Box): Pt[] {
  return [
    { x: b.minX, y: b.minY },
    { x: b.maxX, y: b.minY },
    { x: b.maxX, y: b.maxY },
    { x: b.minX, y: b.maxY }
  ]
}

function unionBox(a: Box | null, b: Box | null): Box | null {
  if (!a) return b
  if (!b) return a
  return { minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) }
}

/** What the view rotation needs of mlightcad's layout view (its camera, flyTo) and the hook it adds. */
interface LayoutViewLike {
  layoutBtrId: string
  internalCamera: {
    up: { set(x: number, y: number, z: number): unknown }
    rotation: { set(x: number, y: number, z: number): unknown }
    updateProjectionMatrix(): void
    updateMatrixWorld(): void
  }
  flyTo(point: { x: number; y: number }, scale?: number): void
  __qlTurn?: () => void
}
