// CAD engine boundary. The application talks to drawings ONLY through this interface,
// so the engine (parser + renderer) can be replaced: mlightcad today, another
// WebAssembly engine tomorrow, a closed-source component next to the open-source app, etc.
import type { Box, BulgeVertex, RingPart } from '../core/geometry'
import type { Pt } from '../core/model'
import type { DrawingDigest } from '../core/revisions'

/**
 * What can go wrong with a file the engine opens, for the app to say in the user's language (`code`, with
 * `params` for the message). Other errors are the engine's own and carry only an English message.
 * - `pdfInvalid` — not a PDF, or damaged; `pdfPassword` — the PDF needs a password; `pdfNoPages`;
 * - `pageFailed` — a page could not be converted (`page`: its name);
 * - `pictureInvalid` — not a PNG or JPEG the engine can read; `pictureTooLarge` — more pixels than it takes
 *   (`megapixels`, `max`).
 */
export type CadErrorCode = 'pdfInvalid' | 'pdfPassword' | 'pdfNoPages' | 'pageFailed' | 'pictureInvalid' | 'pictureTooLarge'

export class CadError extends Error {
  constructor(
    readonly code: CadErrorCode,
    readonly params: Record<string, string | number> = {},
    options?: { cause?: unknown }
  ) {
    super(`${code}${Object.keys(params).length ? ` ${JSON.stringify(params)}` : ''}`, options)
    this.name = 'CadError'
  }
}

/** What `showComparison` colours: top-level object keys (DWG handles) of the open drawing and of the previous one. */
export interface ComparisonDisplay {
  prev: { name: string; data: ArrayBuffer }
  added: readonly string[]
  modified: readonly string[]
  /** Keys in the previous revision: deleted, and changed objects as they were. */
  removed: readonly string[]
}

export interface CadLayout {
  id: string
  name: string
  isModel: boolean
}

/** Geometry of a picked object in the coordinates of the active layout. */
export type CadGeometry =
  /**
   * `smooth`: the vertices sample a smooth curve (an ellipse, a spline): only its first and last are ends.
   * `sampled`: an outline with sampled curved edges (a hatch's ring): only its corners are ends.
   */
  | { kind: 'curve'; vertices: BulgeVertex[]; closed: boolean; smooth?: boolean; sampled?: boolean }
  | { kind: 'circle'; center: Pt; radius: number }
  | { kind: 'arc'; center: Pt; radius: number; start: number; end: number }
  /** A hatch or region: its rings and area (from the engine); `parts` — the rings sorted into outer rings and holes. */
  | { kind: 'region'; loops: Pt[][]; area: number; parts?: RingPart[] }
  | { kind: 'block'; insert: Pt; box: Box }
  /** A dimension: its measured value (drawing units), as shown in its text. */
  | { kind: 'dimension'; value?: number; box: Box }
  | { kind: 'other'; box: Box }

/** A piece of linework: only what lies inside `clip` (a viewport frame) is seen. */
export interface LineworkPart {
  geo: CadGeometry
  clip?: Box
}

export interface PickedObject {
  /** Object id path: inserts from outer to inner, then the object itself. */
  path: string[]
  type: string
  layer: string
  blockName?: string
  geometry: CadGeometry
  /**
   * The geometry is a part of the object, not all of it: one part of a hatch made of several, or one shown piece
   * of an object cut by a clipped block reference. Other parts of the same object have the same path.
   */
  partial?: boolean
  /** True if picked through a paper-space viewport (geometry already mapped to paper). */
  viaViewport?: boolean
  /** The viewport it was picked through (its handle). */
  viewportId?: string
  /** For blocks: chosen nesting level (1 = outermost) of the available levels. */
  level?: { index: number; total: number }
  /** For objects: which of the objects under the cursor this is (nearest first; Tab cycles). */
  choice?: { index: number; total: number }
  /** Name of the innermost block (or xref) that holds the object. */
  container?: string
}

/** Linework of one object (`CadEngine.objectGeometry`). */
export interface ObjectGeometry {
  parts: CadGeometry[]
  /** Insertion point of a block reference (layout coordinates). */
  insert?: Pt
}

export interface PickOptions {
  radiusPx?: number
  /** Pick a block reference (for counting) rather than the geometry inside it. */
  preferBlock?: boolean
  /** Levels up from the innermost block under the cursor (Tab / Shift+Tab). */
  blockUp?: number
  /** Which of the objects under the cursor to take, nearest first (Tab / Shift+Tab). */
  cycle?: number
}

/** Object snap modes. Intersection and nearest are the expensive ones. */
/** Perpendicular and tangent are measured from the last point of the figure (no last point — none). */
export type SnapMode = 'end' | 'mid' | 'center' | 'quadrant' | 'intersection' | 'nearest' | 'perpendicular' | 'tangent' | 'insertion'
export const SNAP_MODES: SnapMode[] = ['end', 'mid', 'center', 'quadrant', 'intersection', 'perpendicular', 'tangent', 'nearest', 'insertion']
export const DEFAULT_SNAP_MODES: SnapMode[] = ['end', 'mid', 'center']

export interface SnapResult {
  p: Pt
  kind: SnapMode
}

/** A viewport of a paper sheet: its frame on the sheet and how large the model looks in it. */
export interface SheetViewport {
  /** Viewport handle. */
  id: string
  frame: Box
  /** Sheet units per model unit (1:100 in millimetres on both — 0.01). */
  scale: number
  /**
   * A viewport of a PDF page (/VP with a measure): it shows no model sheet, its scale is stated by the file —
   * metres of the real object per sheet unit.
   */
  metresPerUnit?: number
}

/** A branch of a layer tree: a layer, or a label of a group of layers, with what is under it. */
export interface CadLayerNode {
  layer?: string
  label?: string
  children: CadLayerNode[]
}

export interface CadLayer {
  name: string
  visible: boolean
  /** CSS colour of the layer, if known. */
  color?: string
  /** Layer comes from an external reference (`xref|name`). */
  xref?: string
}

/** `typed`: typed in the coordinate box (exact, no snap); `tol`: how far it may be from a point it repeats. */
export type PointResult = { kind: 'point'; p: Pt; typed?: boolean; tol?: number } | { kind: 'done' } | { kind: 'cancel' }

export interface GetPointOptions {
  prompt: string
  /** The point typed relative coordinates (`@dx,dy`, `@distance<angle`) count from: the last point of the figure. */
  ref?: Pt
  /** Called on cursor move with the (snapped) world point — for rubber-band previews. */
  onMove?: (p: Pt) => void
  /** Enter / right-click finishes with `{kind:'done'}` instead of cancel. */
  allowDone?: boolean
  basePoint?: Pt
  /** Disable object snaps for this prompt. */
  noSnap?: boolean
}

/** Stages of opening a drawing, as shown to the user. */
export type OpenStage = 'read' | 'parse' | 'convert' | 'render'
export const OPEN_STAGES: OpenStage[] = ['read', 'parse', 'convert', 'render']

export interface OpenProgress {
  stage: OpenStage
  /** Share of the whole opening, 0–100, when the engine knows it. */
  percent?: number
}

export interface OpenedDrawing {
  insUnits: number
  layouts: CadLayout[]
  activeLayoutId: string
  /** External references whose geometry is not loaded (the referenced file must be provided). */
  missingXrefs: XrefRef[]
  /** External references the drawing has unloaded (AutoCAD: Unload): shown as nothing, no file wanted. */
  unloadedXrefs?: string[]
  /** Pages of a PDF beyond those offered as sheets (a very long set is cut). */
  pagesLeftOut?: number
}

export interface XrefRef {
  /** Xref name in the host drawing — normally the referenced file name without extension. */
  name: string
  /** Path stored in the drawing (may be empty). */
  path: string
}

export interface XrefAttachResult {
  entities: number
  failed: number
  /** External references inside the attached file: loaded with it, and missing (their file not found). */
  nestedLoaded?: string[]
  nestedMissing?: XrefRef[]
  /** Nested deeper than the engine follows: not loaded although their files may be here. */
  nestedTooDeep?: string[]
}

/** Finds the file of an external reference by its name (and stored path), or undefined. */
export type XrefFileSource = (name: string, path: string) => Promise<{ fileName: string; data: ArrayBuffer } | undefined>

export interface BlockCountResult {
  /** Total including nested occurrences and MINSERT arrays. */
  count: number
  /** Top-level instances on the active layout (for highlighting). */
  instances: PickedObject[]
  /** The name counted: the dynamic block an anonymous one (`*U…`) belongs to, else the name asked for. */
  name?: string
  /** References left out because their layer (or a layer of a block holding them) is switched off. */
  hidden?: number
  /** Every block name the count covered: the family and the anonymous blocks of its states. */
  names?: string[]
}

export interface BlockCountOptions {
  /** Only references of exactly this block (one state of a dynamic block), not all of its family. */
  exact?: boolean
  /** Count references on layers that are switched off as well. */
  allLayers?: boolean
  /**
   * Only the occurrences whose insertion point lies in this box of the active layout (a working area): each
   * copy of a MINSERT array and each nested occurrence by its own point; model occurrences through the viewport
   * that shows them. `count` and `hidden` are then of the box.
   */
  within?: Box
}

/**
 * `contentChanged` — the objects of the drawing changed (opened, xref attached): cached geometry is stale.
 * `busy` — the engine prepares the sheet asked for by `setActiveLayout` (a PDF page is converted): `true` while
 * it works, then `false`.
 */
export type CadEvent = 'viewChanged' | 'layoutChanged' | 'cursor' | 'fontsChanged' | 'contentChanged' | 'busy'

/** A font used by the open drawing (text styles and inline MTEXT fonts). */
export interface CadFont {
  /** Name as the drawing refers to it: file name without extension, lower case ("romans"). */
  name: string
  kind?: 'shx' | 'ttf'
  /** loaded — text is drawn with it; missing — drawn with `replacement`; waiting — not needed / loaded yet. */
  status: 'loaded' | 'missing' | 'waiting'
  /** Where a known font comes from: the font repository (internet or company server) or this browser (added by the user). */
  source?: 'repository' | 'browser'
  replacement?: string
  /** Text objects that need the missing font, if known. */
  uses?: number
}

/** A font that can be used (catalog of the repository and fonts kept in this browser). */
export interface CadFontChoice {
  name: string
  kind?: 'shx' | 'ttf'
  source: 'repository' | 'browser'
}

/** A part of the active sheet wanted as one vector PDF page (for printing). */
export interface PdfPageRequest {
  /** World box to show. The engine fits it in the page, centred, and never enlarges past 1:1 by the drawing's units. */
  box: Box
  /** Page size, PDF points. */
  widthPt: number
  heightPt: number
  /** Black lines on white paper instead of the drawing's colours. */
  mono: boolean
  title?: string
  /**
   * An exact scale, PDF points per drawing unit: the box (the page's size at this scale) fills the page, with
   * no padding. The engine may then return a larger page, `insetX` / `insetY` past each edge (cut off by the
   * caller). The returned page may also be smaller than that, in proportion: the caller draws it at the size of
   * the page asked for plus the insets (a scale past 1:1 of the drawing's units).
   */
  ptPerUnit?: number
  /** Mark each object in the page's content: handle, type, block name and layer (larger file). */
  entityMarks?: boolean
}

export interface PdfPage {
  /** A PDF file of one page, `widthPt × heightPt`. */
  data: Uint8Array
  /**
   * Where the drawing landed: a point of the page asked for (PDF points, y up from its bottom) = world × scale +
   * offset.
   */
  scale: number
  offsetX: number
  offsetY: number
  /** How far the returned page reaches past the page asked for on the left and right, and at top and bottom. */
  insetX?: number
  insetY?: number
}

export interface CadEngineInfo {
  name: string
  version: string
  /** Licence of the engine itself and of its file parsers. Shown in "About". */
  licenses: { component: string; license: string }[]
  formats: string[]
}

export interface CadEngine {
  readonly info: CadEngineInfo
  init(container: HTMLElement): Promise<void>
  /**
   * Open a drawing; `onProgress` receives the stages and the share done while it opens. `xrefs` finds the files
   * of its external references: the engine may start reading them while the drawing itself is still opening
   * (they are attached by `attachXref` all the same). The file may be a PDF (each page a sheet) or a picture
   * (one sheet) when `info.formats` lists it; `layoutId` — the sheet to show first, if the engine can start there
   * (a PDF page: only that page is imported).
   */
  open(fileName: string, data: ArrayBuffer, onProgress?: (p: OpenProgress) => void, xrefs?: XrefFileSource, layoutId?: string): Promise<OpenedDrawing>
  readonly isOpen: boolean

  layouts(): CadLayout[]
  activeLayoutId(): string
  /**
   * Show a sheet. Resolves once it is shown (`layoutChanged` has been sent): a PDF page is converted first,
   * meanwhile `busy`. Of several requests the last wins; the earlier ones resolve without showing theirs.
   * Rejects (a `CadError`) when the page cannot be shown: the sheet shown before is shown again.
   */
  setActiveLayout(id: string): Promise<void>

  /** World (active layout) → CSS pixels relative to the view element. */
  worldToScreen(p: Pt): Pt
  screenToWorld(p: Pt): Pt
  /** Element the overlay must cover. */
  viewElement(): HTMLElement

  zoomExtents(): void
  zoomToBox(b: Box): void
  /** The part of the active layout shown now (world coordinates). */
  viewBox?(): Box
  /** Show exactly this part (no margin): restoring a saved view. */
  setViewBox?(b: Box): void
  /** Extents of what is drawn on the active sheet (world); undefined when empty or unknown. */
  sheetExtents?(): Box | undefined
  /** A part of the active sheet as a vector PDF page, drawn off screen (the view does not move). For printing. */
  exportPdfPage?(r: PdfPageRequest): Promise<PdfPage | undefined>
  /**
   * The program (TTF/OTF bytes) of a font of the catalog (`fontCatalog`) or kept in this browser, for text the
   * app adds to a PDF; undefined for SHX fonts and fonts that cannot be had.
   */
  fontProgram?(name: string): Promise<Uint8Array | undefined>
  zoomBy(factor: number): void
  /**
   * Turn of the view of the active sheet in degrees (0, 90, 180, 270; counter-clockwise), for this session.
   * `setViewRotation` returns false when the sheet cannot be turned (`canRotateView`: a paper sheet with
   * viewports). Coordinates (`worldToScreen`, boxes) stay in the drawing; only the screen is turned.
   */
  viewRotation?(): number
  setViewRotation?(deg: number): boolean
  canRotateView?(): boolean

  /** Interactive point input with object snaps. */
  getPoint(opts: GetPointOptions): Promise<PointResult>
  cancelInput(): void
  /**
   * Text typed into the coordinate box (in the units of `setInputUnits`): the point in drawing units to put back in
   * the box, or null when it cannot be read. The prompt then returns it with `typed: true`.
   */
  resolveTypedPoint?(x: string, y: string, yTyped: boolean): Pt | null
  /**
   * Units of the coordinate box: `perUnit` at a world point (asked at `GetPointOptions.ref`, else under the cursor)
   * and `format` (a decimal comma makes `;` the only X/Y separator).
   */
  setInputUnits?(u: { perUnit: (at?: Pt) => number; format: (v: number) => string }): void

  /** Object under a world point: the most specific one, resolved through nested blocks. */
  pickAt(p: Pt, opts?: PickOptions): PickedObject | null

  /**
   * Geometry of the object at `path` (as `PickedObject.path`) on the active layout, in its coordinates:
   * a plain object — its own geometry; a block — the lines, arcs and circles inside it (nested blocks
   * too) — and for a block its insertion point. Null when the object is not there (another sheet, seen
   * through a viewport, deleted).
   */
  objectGeometry?(path: readonly string[], viewportId?: string): ObjectGeometry | null

  /** Viewports of the active paper sheet (none on the model sheet). */
  viewports?(): SheetViewport[]

  /**
   * Count references of a block by name on the active layout (+ model space seen through viewports): those on
   * visible layers; an anonymous block of a dynamic block counts with all the states of that block (unless
   * `exact`).
   */
  countBlocks(blockName: string, viaViewport?: boolean, opts?: BlockCountOptions): BlockCountResult
  /**
   * The visible linework (lines, polylines, arcs, circles; block contents too) of the active layout within a
   * box, in its coordinates — optionally only on some layers. For finding a room around a point. On a paper
   * sheet also the plan seen through its viewports, mapped onto the sheet: those parts carry `clip`, the
   * viewport frame they are cut at, and each frame comes as a closed outline of its own.
   */
  linework?(box: Box, opts?: { layers?: readonly string[]; max?: number }): LineworkPart[]

  on(ev: CadEvent, cb: (arg?: unknown) => void): () => void

  /**
   * Load the file of an external reference into the open drawing (display, picking, counting). References
   * inside that file are loaded too when `nested` finds their files; a nested one loaded later by its name
   * goes where it belongs.
   */
  attachXref(name: string, fileName: string, data: ArrayBuffer, nested?: XrefFileSource): Promise<XrefAttachResult>

  /**
   * Another drawing is about to be opened: a binding started before this call stops waiting for the view and
   * binds nothing (its `attachXref` resolves with no entities). Opens do this by themselves once called.
   */
  interruptWaits(): void

  /** Layers of the open drawing. */
  layers(): CadLayer[]
  /** How the file groups its layers (a PDF's layer tree), if it does: names of its layers in branches. */
  layerTree?(): CadLayerNode[]
  setLayerVisible(name: string, visible: boolean): void

  /** Navigation mode of the left mouse button when no tool is active. */
  setNavMode(mode: 'select' | 'pan'): void
  /** Object snap modes used by the engine's own getPoint snapping (when it is not disabled). */
  setSnapModes(modes: SnapMode[]): void

  /**
   * QuantLibre's own object snap: snap points of the few objects within the aperture only
   * (fast on large drawings with xrefs). Returns the point to use and its kind, or null.
   */
  snapAt(p: Pt, modes: readonly SnapMode[], radiusPx?: number, base?: Pt): SnapResult | null

  /** Move the view by a screen offset in CSS pixels (pan while a tool is active). */
  panBy(dxPx: number, dyPx: number): void

  /** Switch the view background between dark (CAD-like) and light (paper-like). */
  toggleBackground(): void

  /** Language of the engine's own messages (prompts, notifications), if it supports it. */
  /** The language of the engine's own UI, and our translations of its texts (`path` under its messages → text). */
  setUiLocale?(locale: string, texts?: Record<string, string>): void

  /**
   * A message in the engine's own notification centre (the bell on the drawing), kept with the open
   * document until the user dismisses it. A message with the `key` of an earlier one replaces it (the same
   * text again changes nothing); `dismissNotification` removes it. Engines without a centre leave both out.
   */
  notify?(n: EngineNotice): void
  dismissNotification?(key: string): void

  /**
   * Fonts of the open drawing: which are drawn with their own font and which are replaced. An engine with
   * `fonts` leaves reporting missing fonts to the app (no messages of its own per font).
   */
  fonts?(): CadFont[]
  /** Fonts that can be used as replacements. */
  fontCatalog?(): Promise<CadFontChoice[]>
  /** Load the drawing's fonts that are available (after open). Returns how many were requested. */
  prepareFonts?(): Promise<number>
  /**
   * Add font files (SHX, TTF, OTF, WOFF) kept in this browser. `aliases` — drawing font names the
   * file stands for (when its file name differs).
   */
  addFonts?(files: File[], aliases?: string[]): Promise<{ file: string; ok: boolean }[]>
  /** Replacement font per drawing font name (missing font → font to draw with). */
  setFontReplacements?(map: Record<string, string>): void

  /**
   * 3D solids, regions and surfaces (ACIS bodies) of the open drawing, its loaded xrefs included: how many, how many are
   * drawn only as their bounding box, and how many are not drawn at all.
   */
  solidStats?(): SolidStats

  /**
   * Digest of a drawing for comparing revisions: of the open drawing, or of `file` read aside
   * (a previous revision) without showing it. A PDF: every page is a sheet (all of them listed), but only the
   * pages `opts.sheets` names (layout ids, "page-3") are imported and described — each one takes seconds; their
   * object keys start with the page id and change from one import to the next (compare them by geometry). The pages
   * actually described are `comparedSheets` (a page that cannot be read is left out). A picture cannot be compared.
   */
  digest?(file?: { name: string; data: ArrayBuffer }, onProgress?: (share: number) => void, opts?: { sheets?: readonly string[] }): Promise<DrawingDigest>

  /**
   * Two revisions in colour: the open drawing grey with its added objects green and changed ones orange (by
   * top-level key); on the model sheet the previous revision `prev` is drawn over it, its deleted and changed objects
   * red. Paper sheets get the colours only (a previous revision is drawn by its model space). `undefined` turns it
   * off. Turned off by itself when another drawing is opened. Returns whether the previous revision is drawn.
   */
  showComparison?(c: ComparisonDisplay | undefined): Promise<{ overlay: boolean }>

  /** Cache of parsed drawings (opening again skips the parse): size, and clearing it. */
  cacheInfo?(): Promise<{ count: number; bytes: number }>
  clearCache?(): Promise<void>
}

/** ACIS bodies of the open drawing (`CadEngine.solidStats`). */
export interface SolidStats {
  total: number
  /** Drawn as their bounding box: no edges could be read from the ACIS data. */
  approximate: number
  /** Not drawn at all. */
  missing: number
}

/** A message for the engine's notification centre. Texts are already in the interface language. */
export interface EngineNotice {
  key?: string
  kind: 'info' | 'warning' | 'error' | 'success'
  title: string
  message?: string
  actions?: { label: string; run: () => void; primary?: boolean }[]
}
