// Domain model of QuantLibre. Pure data: no DOM, no CAD engine types.
// Everything here is serialisable to JSON and is what a project file stores.

/**
 * 2 — markers for app-generated names (autoName, builtin).
 * 3 — folders of drawings and of measurement groups; count markers.
 * 4 — revisions of drawings; review status of measurements.
 * 5 — measurements not accepted after a new revision (`pending`, `origin`); project releases;
 *     default / locked zones of a drawing; required zone categories.
 * 6 — scale regions of a sheet (`scaleRegions`, `MeasureLine.scaleRegionId`, `DrawingRef.viewportSheets`,
 *     `ObjectRef.viewport`); scale checks (`SheetScale.checked`, `ScaleRegion.checked`) and the scale a
 *     measurement was taken with (`MeasureLine.takenScale`); the input of a manual measurement
 *     (`MeasureLine.manual`, `LineOrigin.manual`); multipliers of a measurement, a drawing and a sheet
 *     (`MeasureLine.multiplier`, `DrawingRef.multiplier`, `DrawingRef.sheetMultipliers`); who and when changed
 *     a measurement (`MeasureLine.author`, `updatedAt`, `updatedBy`); rounding of the project (`Project.rounding`).
 * 7 — cut-outs of areas (`MeasureLine.cutouts`, `cutArea`, also in `LineOrigin`); height and width of a group and
 *     of a measurement (`DimensionGroup.height` / `width`, `MeasureLine.height` / `width`); the volume group kind.
 * 8 — the workbook (`Project.workbook`, `Project.currency`), project variables (`Project.variables`), a group's own
 *     quantity by a formula (`DimensionGroup.formula`), cost plans from Excel filled from the project (`Project.boqs`).
 * 9 — check statuses of measurements (`Project.statuses`, `MeasureLine.status`); the totals of a drawing before
 *     each of its revisions (`Revision.before`); a measurement flagged by a new revision of an external reference
 *     (`reviewReason: 'xref'`), a page of a PDF that was not compared (`'notCompared'`); how a revision was compared (`Revision.summary.method`);
 *     a measurement left out of the totals by the user (`MeasureLine.excluded`); print templates (`Project.printTemplates`).
 */
export const SCHEMA_VERSION = 9

export interface Pt {
  x: number
  y: number
}

/**
 * Kind of a dimension group: what one line of the group measures. A volume is measured as an area on the
 * drawing times a height (depth) — the group's, or the measurement's own.
 */
export type GroupKind = 'area' | 'length' | 'count' | 'volume'

/** How a measurement line was taken. Extensible: tools register new methods. */
export type MeasureMethod =
  | 'points' // polygon / polyline by points
  | 'object' // length or area of a picked CAD object
  | 'count' // one click = one item
  | 'count-same' // all identical block references of a sheet
  | 'manual' // value typed by the user

/** A drawing file known to the project. The file bytes live in local storage keyed by `fileId`. */
export interface DrawingRef {
  id: string
  /** File name ("A-101 GA PLAN rev C.dwg"). */
  name: string
  /** Short name shown in the trees and tables ("A-101"); absent — the file name. */
  title?: string
  /**
   * SHA-256 of the file content. Copies in the browser are stored under it; for a file of the
   * project folder it is the version last opened ('' until first opened) — a change means a new revision.
   */
  fileId: string
  /** Path inside the linked project folder ("ARCH/CAD/A-101.dwg"); absent for copies in the browser. */
  relPath?: string
  /** File modification time seen in the folder (ms). */
  lastModified?: number
  size: number
  addedAt: string
  /** INSUNITS read on open (0 = unitless). */
  insUnits?: number
  /** `xref` — a file added to resolve external references of other drawings (listed apart). */
  role?: 'xref'
  /** Folder of the drawings tree (`Project.drawingFolders`); absent — at the root. */
  folderId?: string
  /**
   * Versions of the drawing, oldest first; absent — one version (the file above). The fields `fileId`,
   * `name`, `size`, `insUnits` above always describe the current revision.
   */
  revisions?: Revision[]
  currentRevisionId?: string
  /** Zones of the drawing per zone category: the default for new measurements, optionally locked. */
  zones?: Record<string, DrawingZone>
  /** Paper sheets (layout ids) whose viewports were already turned into scale regions. */
  viewportSheets?: string[]
  /** Every measurement of the drawing counts this many times (identical floors); absent — 1. */
  multiplier?: number
  /** Multiplier per sheet (layout id) of the drawing, on top of the drawing's own; absent — 1. */
  sheetMultipliers?: Record<string, number>
}

/**
 * Zone of a drawing in one category. `zoneId` — the zone the zone bar is set to when the drawing is
 * opened; `locked` — every measurement of the drawing is in this zone and cannot be moved to another.
 */
export interface DrawingZone {
  zoneId?: string
  locked?: boolean
}

/** One version (issue) of a drawing file. */
export interface Revision {
  id: string
  /** "A", "B", … or the user's label. */
  label: string
  fileId: string
  name: string
  size: number
  insUnits?: number
  addedAt: string
  note?: string
  /**
   * Comparison with the previous revision. `method` — `geometry` when the objects were matched by their content
   * and place (a redrawn sheet, a PDF), not by their handles.
   */
  summary?: { added: number; modified: number; deleted: number; handleMatch: number; check: number; invalid: number; method?: 'geometry' }
  /**
   * The group totals of this drawing's measurements just before this revision was added — what the previous
   * revision gave (for the report "revision A → B"). Absent on the first revision.
   */
  before?: GroupTotal[]
}

/** The total of a group at some moment (a release, the state before a revision): accepted and not yet accepted. */
export interface GroupTotal {
  groupId: string
  /** The group's name and kind then (the group may be renamed or deleted since). */
  name: string
  kind: GroupKind
  value: number
  pending: number
}

/**
 * A measurement after a new revision of its drawing, until it is accepted: pending — the changes did not
 * touch it; check — changes in its area; invalid — its object changed or is gone, or its sheet is gone.
 * A measurement not accepted does not count in the totals.
 */
export type LineReviewStatus = 'pending' | 'check' | 'invalid'
export const LINE_REVIEW_STATUSES = ['pending', 'check', 'invalid'] as const

/** A measurement as it was before the last revision of its drawing (to restore it and to show the previous revision). */
export interface LineOrigin {
  revisionId: string
  layoutId: string
  layoutName: string
  points: Pt[]
  rawValue: number
  value: number
  objects?: ObjectRef[]
  manual?: ManualInput
  cutouts?: Pt[][]
  cutArea?: number
  review?: LineReviewStatus
  reviewReason?: LineReviewReason
}

export type LineReviewReason = (typeof LINE_REVIEW_REASONS)[number]
export const LINE_REVIEW_REASONS = ['deleted', 'modified', 'area', 'sheet', 'xref', 'notCompared'] as const

/** A release of the project: a label with a snapshot of the group totals at that moment. */
export interface Release {
  id: string
  label: string
  note?: string
  createdAt: string
  totals: GroupTotal[]
}

/**
 * A step of checking measurements, e.g. Draft → Checked → Approved (the project keeps its own list; the first one
 * is the status of a new measurement). A status that `locks` freezes its measurements: they are not changed or
 * deleted until their status is changed back.
 */
export interface LineStatus {
  id: string
  name: string
  /** Standard status made with the project: its name is shown in the UI language until renamed. */
  builtin?: 'draft' | 'checked' | 'approved'
  color: string
  locks?: boolean
}
export const MAX_LINE_STATUSES = 20

/** A folder of a tree (drawings or measurement groups); folders nest. */
export interface Folder {
  id: string
  name: string
  /** Parent folder; absent — at the root. */
  parentId?: string
  createdAt: string
}

/** Which tree a folder belongs to. */
export type FolderTree = 'drawing' | 'group'

/** Symbol drawn for each item of a count group. */
export type MarkerShape = 'circle' | 'square' | 'triangle' | 'diamond' | 'cross' | 'x' | 'star' | 'hexagon'
export const MARKER_SHAPES: MarkerShape[] = ['circle', 'square', 'triangle', 'diamond', 'cross', 'x', 'star', 'hexagon']

export interface CountMarker {
  shape: MarkerShape
  /** Size on screen, CSS pixels. */
  size: number
}
export const MARKER_SIZE = { min: 6, max: 40, default: 12 } as const
export const DEFAULT_MARKER: CountMarker = { shape: 'circle', size: MARKER_SIZE.default }

/** A sheet = one layout of a drawing (Model or a paper layout). */
export interface SheetRef {
  drawingId: string
  /** Layout block-table-record id from the engine; stable for a given file. */
  layoutId: string
  layoutName: string
}

/**
 * Scale of a sheet: drawing units → metres. Calibrated or entered; `insunits` — the record only holds a check
 * of the scale that comes from the drawing units (its `metresPerUnit` is not used: INSUNITS is).
 */
export interface SheetScale {
  drawingId: string
  layoutId: string
  metresPerUnit: number
  source: 'insunits' | 'calibration' | 'manual'
  /** Checked against a known distance; holds while the scale is the one it was checked at. */
  checked?: ScaleCheck
}

/** A scale checked by measuring a known distance ("Check scale"). */
export interface ScaleCheck {
  at: string
  /** The scale that was checked: the check holds only while the scale stays the same. */
  metresPerUnit: number
  /** The known distance and what the scale measured between the two points, m. */
  known: number
  measured: number
}

/**
 * The scale a measurement was taken with (set when it is measured or its points are edited, kept by later
 * recalculations): with its points and raw value it explains any later change of its value.
 */
export interface TakenScale {
  metresPerUnit: number
  /** The scale region it was computed by (absent — the sheet scale). */
  regionId?: string
  at: string
}

/**
 * A part of a sheet with its own scale: a detail drawn at another scale, or a viewport of a paper sheet.
 * A measurement whose points lie in it is computed by its scale instead of the sheet's.
 */
export interface ScaleRegion {
  id: string
  drawingId: string
  layoutId: string
  /** Number in the default name ("Region 3", "Viewport 2"), shown in the UI language until renamed. */
  n: number
  name?: string
  /** Closed outline in sheet coordinates. */
  polygon: Pt[]
  /**
   * calibration / manual — `metresPerUnit` set by the user; viewport — follows the viewport:
   * metres per unit of the model sheet `modelLayoutId` divided by `viewportScale`.
   */
  source: 'calibration' | 'manual' | 'viewport'
  metresPerUnit?: number
  /** Not to scale: measuring lengths and areas in it is refused. */
  notToScale?: boolean
  /** Viewport handle (paper sheets): the region was made from that viewport. */
  viewportId?: string
  /** Sheet units per model unit of the viewport. */
  viewportScale?: number
  /** The model sheet the viewport shows. */
  modelLayoutId?: string
  /** Checked against a known distance; holds while the region's scale is the one it was checked at. */
  checked?: ScaleCheck
  createdAt: string
}

/** Reference from a line to the CAD object it was taken from. */
export interface ObjectRef {
  /** Handle / object id path; for a nested object — insert ids from outer to inner. */
  path: string[]
  type: string
  layer?: string
  blockName?: string
  /** Picked through this viewport of a paper sheet (its handle). */
  viewport?: string
  /** "All such blocks" of this block only, not of all the states of its dynamic block. */
  exactBlock?: boolean
}

/**
 * What the user typed for a manual measurement: a value ("12.5") or dimensions ("3.2 × 4.5", "2.1 + 3.6").
 * The value of the line is computed from it (`core/manualInput.ts`) and does not depend on any scale.
 */
export interface ManualInput {
  input: string
}

export interface MeasureLine {
  id: string
  groupId: string
  drawingId: string
  layoutId: string
  /** Layout name for display / export (the id is not human-readable). */
  layoutName: string
  method: MeasureMethod
  /**
   * Geometry in drawing (layout) coordinates. For area: closed polygon; length: polyline; count: points;
   * manual: where it was placed on the sheet (one point) or nothing.
   */
  points: Pt[]
  /** Exact value in project units (m, m², pcs); never rounded. */
  value: number
  /** Value in raw drawing units (before scale), to recompute after calibration. */
  rawValue: number
  objects?: ObjectRef[]
  /** Zone per zone category: categoryId → zoneId. */
  zones: Record<string, string>
  note?: string
  createdAt: string
  /** Revision the measurement belongs to (absent — the first one). */
  revisionId?: string
  /** Set by a new revision until the measurement is accepted. */
  review?: LineReviewStatus
  /** Why it needs review: its object deleted / changed, changes in its area, its sheet is gone. */
  reviewReason?: LineReviewReason
  /** The measurement before the last revision of its drawing. */
  origin?: LineOrigin
  /** Scale region its value was computed by (absent — the sheet scale). */
  scaleRegionId?: string
  /** The scale it was measured with (lengths and areas by the drawing; absent in older projects). */
  takenScale?: TakenScale
  /** Manual measurement (`method: 'manual'`): the value or dimensions as typed. */
  manual?: ManualInput
  /**
   * The measurement counts this many times (absent — 1). Its quantity is `value` × this × the multipliers
   * of its drawing and sheet (`core/multiplier.ts`); `value` stays what was measured.
   */
  multiplier?: number
  /**
   * Areas and volumes: polygons cut out of the outline (`points`) — holes, or notches reaching over its edge.
   * The value is the outline less them; `cutArea` is what they take away, in drawing units² (so that the
   * outline's own exact area, e.g. of an object with arcs, is `rawValue + cutArea`).
   */
  cutouts?: Pt[][]
  cutArea?: number
  /** Its own height (m), over the group's: lengths × height, areas × height (volume), counts × height. */
  height?: number
  /** Its own width (m), over the group's: lengths × width. */
  width?: number
  /**
   * Left out of the totals by the user: kept, shown and exported (marked), but its quantity is not added up
   * anywhere until it is included again. Absent — it counts (when accepted after revisions).
   */
  excluded?: boolean
  /** Check status (`Project.statuses`); absent — the first one (a new measurement's). */
  status?: string
  /** Who measured it: the name set in this browser's settings when it was made (there is no sign-in). */
  author?: string
  /** When it was last changed, and by whom (absent — never changed since it was made). */
  updatedAt?: string
  updatedBy?: string
}

export interface DimensionGroup {
  id: string
  name: string
  kind: GroupKind
  color: string
  /** Name generated by the app ("Area 3"): shown in the UI language until the user renames the group. */
  autoName?: { n: number }
  /** Folder of the groups tree (`Project.groupFolders`); absent — at the root. */
  parentId?: string
  /** Count groups: the symbol drawn for each item. */
  marker?: CountMarker
  /**
   * Default height (m) of its measurements: gives derived quantities (length × height = wall area, area ×
   * height = volume, count × height = length); for a volume group it is the depth of every measurement.
   */
  height?: number
  /** Default width (m) of its measurements (lengths: length × width = area). */
  width?: number
  /**
   * The group's own quantity: a formula of its measured total (`qty`, `n`, the derived quantities), variables and
   * other groups — "qty × 0.888" kg of bars from their length — with its own unit. Absent — the measured total.
   */
  formula?: GroupFormula
  createdAt: string
}

export interface GroupFormula {
  expr: string
  /** Unit of the result ("kg", "t"); absent — the unit of the group kind. */
  unit?: string
}

/**
 * A line of the workbook (bill of quantities / cost plan): a heading (it has sub-lines: its amount is theirs)
 * or an item whose quantity comes from measurement groups and is computed again on every change.
 */
export interface WorkbookRow {
  id: string
  /** The row it is a sub-line of; absent — at the top level. Order among siblings is the order of the list. */
  parentId?: string
  code?: string
  description: string
  /** Unit shown; absent — the unit of its groups. */
  unit?: string
  /** Groups whose quantities (their own formula applied) add up to the row's `qty`. */
  groupIds?: string[]
  /** Only the measurements in these zones: category → zones (any of them); as the zone filter of the table. */
  zones?: Record<string, string[]>
  /** Quantity formula ("qty × 1.05", "12.5", "{Walls} − {Openings}"); absent — the sum of the groups. */
  qty?: string
  /** Rate per unit: a number or a formula of variables. */
  rate?: string
  note?: string
}

/** A named value of the project used by formulas: a number or a formula of other variables and groups. */
export interface Variable {
  id: string
  name: string
  expr: string
  unit?: string
  note?: string
}

/**
 * A cost plan (bill of quantities) from Excel: the file is kept in this browser by its SHA-256 like a drawing;
 * its rows are linked to workbook rows or groups, and a copy of it is written with their quantities.
 */
export interface BoqTemplate {
  id: string
  /** File name, as it was added. */
  name: string
  fileId: string
  size: number
  addedAt: string
  /** Worksheet (its name) and columns ("A", "B", …) of the codes, descriptions, quantities and rates. */
  sheet: string
  codeCol?: string
  descCol?: string
  qtyCol: string
  rateCol?: string
  /** Spreadsheet row (1-based) → where its quantity comes from. */
  links: BoqLink[]
}

/** Fields of print template texts, written `{name}`: each printed sheet puts its own value in. */
export const PRINT_FIELDS = ['project', 'drawing', 'file', 'sheet', 'revision', 'scale', 'date', 'page', 'pages', 'paper'] as const
export type PrintField = (typeof PRINT_FIELDS)[number]

/** Paper sizes of print templates (millimetres in `core/printLayout.ts`). */
export const PRINT_PAPERS = ['A4', 'A3', 'A2', 'A1', 'A0', 'Letter', 'Tabloid'] as const
export type PrintPaper = (typeof PRINT_PAPERS)[number]

/** A cell of the title block: a caption and a value, both texts with fields. */
export interface PrintCell {
  label: string
  value: string
  /** Share of the title block width (1 — the same as a cell without it). */
  width?: number
}

/** A file of a print template (a logo, a blank), kept in this browser by its SHA-256 like a drawing. */
export interface PrintFile {
  fileId: string
  name: string
  size: number
}

/** A rectangle on paper, millimetres from the page's top left corner. */
export interface PaperRect {
  x: number
  y: number
  w: number
  h: number
}

/** A text written on a blank: from its corner (top left, top centre or top right by `align`), mm. */
export interface BlankText {
  x: number
  y: number
  /** Height of the letters, pt. */
  size: number
  text: string
  align?: 'left' | 'center' | 'right'
  bold?: boolean
}

/**
 * A blank: a page of the company's own PDF (frame and title block) printed under the sheet. The drawing goes
 * into its window, the legend into its legend box, and its texts are written where they were placed.
 */
export interface PrintBlank extends PrintFile {
  /** Page of the PDF, from 0. */
  page: number
  /** Size of that page, mm: the paper of the print. */
  widthMm: number
  heightMm: number
  drawing: PaperRect
  /** Where the legend goes; absent — no legend. */
  legend?: PaperRect
  texts: BlankText[]
}

/**
 * How a sheet is laid out on paper when printed: paper, margins, where the legend goes, the title block,
 * header and footer — or a blank of the company's own.
 */
export interface PrintTemplate {
  id: string
  name: string
  paper: PrintPaper
  landscape: boolean
  /** Margin around the page, mm. */
  margin: number
  legend: 'bottom' | 'right' | 'none'
  /** Title block cells, left to right; none — no title block. */
  cells: PrintCell[]
  /** Height of the title block, mm. */
  titleHeight: number
  /** A picture at the left of the title block (PNG or JPEG). */
  logo?: PrintFile
  /** One line over the drawing and one under the title block; texts with fields. */
  header?: string
  footer?: string
  /** A blank of the company's own: its page is the paper, the settings above apart from the name are not used. */
  blank?: PrintBlank
  createdAt: string
}

export interface BoqLink {
  row: number
  rowId?: string
  groupId?: string
}

export interface Zone {
  id: string
  name: string
}

/** Zone category, e.g. "Floor", "Room". One zone per category on each line. */
export interface ZoneCategory {
  id: string
  name: string
  /** Standard category created with the project: its name is shown in the UI language. */
  builtin?: 'floor' | 'room'
  /** Every measurement must have a zone of this category. */
  required?: boolean
  zones: Zone[]
}

export interface HistoryEntry {
  at: string
  action: string
}

export interface Project {
  schema: number
  id: string
  name: string
  /** The default project name: shown in the UI language until the user renames the project. */
  autoName?: boolean
  /** Name of the linked project folder on disk (the folder handle itself is kept by the browser). */
  folderName?: string
  createdAt: string
  updatedAt: string
  /** Change counter: grows with every change (ties the saved undo history to this exact state). */
  rev?: number
  drawings: DrawingRef[]
  drawingFolders: Folder[]
  scales: SheetScale[]
  /** Parts of sheets with their own scale. */
  scaleRegions?: ScaleRegion[]
  groups: DimensionGroup[]
  groupFolders: Folder[]
  lines: MeasureLine[]
  zoneCategories: ZoneCategory[]
  /** Current zone per category: inherited by new lines. */
  currentZones: Record<string, string>
  /** Saved views: a named zoom and layer state of a sheet. */
  views?: SavedView[]
  /** Releases of the project, oldest first. */
  releases?: Release[]
  /** Check statuses of measurements, in order; the first is the status of a new measurement. */
  statuses?: LineStatus[]
  /** How the "rounded" column rounds quantities (`core/units.ts`); absent — up to a whole number. */
  rounding?: 'integer' | 'cent' | 'none'
  /** The workbook: headings and items, in order (a sub-line names its parent). */
  workbook?: WorkbookRow[]
  /** Variables used by formulas. */
  variables?: Variable[]
  /** Currency of the rates and amounts, as shown ("€", "USD"); absent — none shown. */
  currency?: string
  /** Cost plans from Excel linked to the project. */
  boqs?: BoqTemplate[]
  /** Print templates of the project, in order. */
  printTemplates?: PrintTemplate[]
  history: HistoryEntry[]
}

/** A named view of a sheet: what part is shown and which layers are off. */
export interface SavedView {
  id: string
  name: string
  drawingId: string
  layoutId: string
  box: { minX: number; minY: number; maxX: number; maxY: number }
  /** Layers switched off in this view (others on); absent — layers are not changed. */
  hiddenLayers?: string[]
  /** Turn of the view in degrees (90, 180, 270); absent — not turned. */
  rotation?: number
  createdAt: string
}

/** Dimension of a group kind: 0 — count, 1 — length, 2 — area, 3 — volume. Labels and units come from i18n. */
export const GROUP_DIM: Record<GroupKind, 0 | 1 | 2 | 3> = { area: 2, length: 1, count: 0, volume: 3 }

export const GROUP_KIND_LIST: GroupKind[] = ['area', 'length', 'count', 'volume']

/** Kinds measured on the drawing as a closed outline (an area; a volume is an area times a height). */
export function isAreaKind(k: GroupKind | undefined): k is 'area' | 'volume' {
  return k === 'area' || k === 'volume'
}

/** Does a measurement count in the totals: accepted after revisions and not excluded by the user. */
export function isCounted(l: Pick<MeasureLine, 'review' | 'excluded'>): boolean {
  return !l.review && !l.excluded
}

/** Is a measurement held back until accepted after a revision (and would count then: not excluded)? */
export function isPending(l: Pick<MeasureLine, 'review' | 'excluded'>): boolean {
  return !!l.review && !l.excluded
}

/** The largest height or width accepted, metres. */
export const DIM_MAX = 10_000

export const MEASURE_METHODS: MeasureMethod[] = ['points', 'object', 'count', 'count-same', 'manual']

export const GROUP_COLORS = [
  '#0b6bcb',
  '#c0392b',
  '#1b9e4b',
  '#8e44ad',
  '#d35400',
  '#16a085',
  '#b7950b',
  '#2c3e50',
  '#e84393',
  '#00838f'
]
