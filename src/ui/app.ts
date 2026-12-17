// Application shell: title bar with the quick access toolbar and the ribbon tabs, a command
// ribbon (every button is a registered command: one handler, one "enabled" rule, shortcut and
// tooltip), resizable left column with the drawings and measurement-group trees (folders and
// sub-folders), the drawing view, measurements / zones and details at the bottom, status bar.
// Every visible string goes through i18n (English first; Spanish, Russian).
import { type Box, boxOf, isSelfIntersecting } from '../core/geometry'
import { DRAWING_EXTENSIONS, drawingKind } from '../core/fileKinds'
import { projectFromJson, projectToJson, quantitiesCsv } from '../core/exchange'
import {
  DEFAULT_MARKER,
  type DimensionGroup,
  type DrawingRef,
  type Folder,
  type CountMarker,
  type FolderTree,
  GROUP_COLORS,
  GROUP_KIND_LIST,
  type GroupKind,
  MARKER_SHAPES,
  MARKER_SIZE,
  type MarkerShape,
  MAX_LINE_STATUSES,
  type MeasureLine,
  type Project,
  type Pt,
  type Revision,
  type SavedView,
  type ZoneCategory
} from '../core/model'
import { drawingTitle, groupName, projectName, scaleRegionName, sheetName, zoneCategoryName } from '../core/names'
import { newId } from '../core/ids'
import { totalsDialog } from './totalsDialog'
import { editHandles, handleAt, handleAtRings, type HandleHit, isEditable, lineRings, minPoints } from '../app/edit'
import { OpenQueue } from '../app/openQueue'
import { AUTHOR_MAX, emptyProject, LockedError, matchesZones, NO_ZONE, ProjectStore, RefusedError, type UndoLog, type ZoneFilter } from '../core/project'
import { isLocked, statusesOf, statusName, statusOf, usesStatuses } from '../core/lineStatus'
import { factorOf, parseMultiplier, quantityOf } from '../core/multiplier'
import { ProjectLock } from '../storage/projectLock'
import { buildTree, folderPathText, type TreeNode, wouldCycle } from '../core/tree'
import { compareDigests, diffByGeometry, type DrawingDigest, insertsOfXref, LOW_HANDLE_MATCH, nextRevisionLabel, reviewByXref, reviewLines, sheetMap, sheetTolerance, xrefBaseName, xrefChangesIn, type XrefInsert } from '../core/revisions'
import { fmt, fmtFixed, fmtInput, insUnitsName, isKnownInsUnits, metresPerUnitFromInsUnits, roundQty, type Rounding, ROUNDINGS } from '../core/units'
import { CadError, type CadEngine, type CadFont, type CadLayer, type CadLayerNode, type ComparisonDisplay, DEFAULT_SNAP_MODES, type EngineNotice, SNAP_MODES, type SnapMode, type XrefRef } from '../cad/engine'
import { Overlay } from '../app/overlay'
import { type MeasureMode, type RevisionView, Session, type SessionState } from '../app/session'
import { calibrateTool, checkScaleTool, countSameTool, layerPickTool, manualTool, measureTool, refreshHover, type RegionScaleChoice, scaleRegionTool, type Sheet, targetRegionNext, type ToolContext, ToolManager, zoomWindowTool } from '../app/tools'
import { mpuText, regionScaleText, significant } from '../app/scaleText'
import type { Release, ScaleCheck, ScaleRegion } from '../core/model'
import type { SheetFilter } from '../app/session'
import { regionCheck, regionScaleTrust, sameScale, type ScaleTrust, type SheetScaleStatus, sheetCheck, sheetScaleStatus, totalChanges, type ValueChange, valueChanges } from '../core/scaleCheck'
import { decimalSeparator, detectLocale, engineTexts, getLocale, intlLocale, isLocale, LOCALES, type MessageKey, onLocaleChange, setLocale, t } from '../i18n'
import { buildPackage, PACKAGE_EXT, readPackage } from '../core/package'
import { autosaver, LocalStore, sha256Hex, sheetViewsKey } from '../storage/localStore'
import { type Command, Commands, installTooltips } from './commands'
import { askColor, askText, askValue, confirmDlg, confirmRows, fieldRow, infoDlg, infoRow, modal, type PickItem, pickList, valueDialog } from './dialogs'
import { askManual } from './manualDialog'
import { isPlainManual, manualText } from '../core/manualInput'
import { type AddCandidate, type AddChoice, addDrawingsDialog, otherVersionDialog, pickFolderFiles } from './drawingDialogs'
import { $, download, h, replace, safeFileName } from './dom'
import { icon, type IconName, installIconDefs, markerIcon } from './icons'
import { closeMenu, type MenuEntry, openMenu } from './menu'
import { openPopover } from './popover'
import { applyLayout, clampLayout, DEFAULT_LAYOUT, type LayoutSizes, loadLayout, saveLayout, splitter } from './splitters'
import { ProgressPanel } from './progress'
import { fontsDialog } from './fontsDialog'
import { type FontSettings, loadFontSettings, replacementMap, saveFontSettings } from '../app/fonts'
import { flattenTree, renderTree, type TreeRow } from './tree'
import { DIM_MAX, isAreaKind, isCounted, isPending } from '../core/model'
import { type Clip, makeClip } from '../core/clipboard'
import { findOverlaps, type Overlap } from '../core/overlaps'
import { DERIVED_KINDS, DERIVED_UNIT, type DerivedKind, derivedOf, isDim, lineHeight, lineWidth, normDim } from '../core/derived'
import { parseGroupsCsv, type Template, validateTemplates } from '../core/templates'
import { templatesDialog } from './templatesDialog'
import { WorkbookPane } from './workbook'
import { groupFormulaDialog, variablesDialog } from './formulaDialogs'
import { issueText, renderChecks } from './checks'
import { boqDialog } from './boqDialog'
import { printDialog } from './printDialog'
import { templateFiles } from '../core/printTemplate'
import { reportDialog } from './reportDialog'
import { errorLogDialog } from './errorLogDialog'
import { ErrorLog, type LogArea } from '../app/errorLog'
import { calcFor } from '../core/workbook'
import { checkCounts, type CheckIssue, projectChecks } from '../core/checks'
import { projectXlsx, type ReportKind } from '../core/report'
import { folderKindTotals, quantitiesJson } from '../core/quantities'
import { installRibbonFit, ribbonButton, ribbonGroup } from './ribbon'
import { cutoutTool, pasteTool, pointTool, requestPoint, roomTool, rulerTool, setPasteSource, workAreaTool } from '../app/tools'
import type { XrefFileSource } from '../cad/engine'

export const APP_VERSION = '0.3.0'
/** The demo project, in `public/demo/` (made outside the repository from the demo drawings). */
const DEMO_PACKAGE = 'demo-office.quantlibre'
/** Complete source code of the application (GPL: shown next to the application in About). */
/** Copyright holder (legal notice, not translated). */
export const COPYRIGHT = 'Copyright © 2026 Sergei Sorvenkov'
export const SOURCE_URL = 'https://github.com/samarus-sd/QuantLibre'
const GPL_URL = 'https://www.gnu.org/licenses/gpl-3.0.html'
const MAX_FILE_MB = 512
/** Files that can be a drawing: DWG, DXF, PDF, pictures. */
const ACCEPT = DRAWING_EXTENSIONS
/** Files that can be an external reference. */
const XREF_ACCEPT = ['.dwg', '.dxf']

/** An error for the user: the engine's own (coded) errors in the user's language, others as they come. */
function errorText(e: unknown): string {
  if (e instanceof CadError) return t(`cadError.${e.code}` as MessageKey, e.params)
  return e instanceof Error ? e.message : String(e)
}
const LOCALE_KEY = 'quantlibre.locale'
const KIND_ICON: Record<GroupKind, IconName> = { area: 'area', length: 'length', count: 'count', volume: 'volume' }
const SNAP_ICON: Record<SnapMode, IconName> = {
  end: 'snapEnd',
  mid: 'snapMid',
  center: 'snapCenter',
  quadrant: 'snapQuadrant',
  intersection: 'snapIntersection',
  perpendicular: 'snapPerpendicular',
  tangent: 'snapTangent',
  nearest: 'snapNearest',
  insertion: 'snapInsertion'
}
const MARKER_SIZES = [8, 12, 16, 22, 30]
/** Names of the base group colours (keys `color.<name>`), in the order of GROUP_COLORS. */
const BASE_COLOR_NAMES: Record<string, 'blue' | 'red' | 'green' | 'purple' | 'orange' | 'teal' | 'mustard' | 'slate' | 'pink' | 'cyan'> = {
  '#0b6bcb': 'blue',
  '#c0392b': 'red',
  '#1b9e4b': 'green',
  '#8e44ad': 'purple',
  '#d35400': 'orange',
  '#16a085': 'teal',
  '#b7950b': 'mustard',
  '#2c3e50': 'slate',
  '#e84393': 'pink',
  '#00838f': 'cyan'
}
/** Drag type of measurement rows (dropped onto a group of the tree). */
const LINES_DRAG = 'application/x-ql-lines'
/** Snap modes offered in the UI (perpendicular and tangent work from the last point of a figure). */
const UI_SNAP_MODES: SnapMode[] = SNAP_MODES
/** Tools that draw a figure point by point: Enter, a right click and Backspace act on them. */
const FIGURE_TOOLS = new Set(['measure', 'cutout', 'ruler', 'scale-region'])
const MODE_LABEL = { points: 'cmd.byPoints', rect: 'cmd.byRect', object: 'cmd.byObject' } as const
const MODE_TIP = { points: 'cmd.byPoints.tip', rect: 'cmd.byRect.tip', object: 'cmd.byObject.tip' } as const
/** Room by click: the widest opening closed (m), per viewer. */
const ROOM_GAP_KEY = 'quantlibre.roomGap'
/** Monochrome drawing, per viewer. */
const MONO_KEY = 'quantlibre.monochrome'
/** Most pages of a PDF read again for comparing two revisions (each one takes a few seconds). */
const MAX_PDF_COMPARE = 60
/** Templates of groups and zones, kept in this browser (IndexedDB meta). */
const TEMPLATES_META = 'templates'
/** Sub-folder of the drawing tree for xref files, inside the folder of the drawing that refers to them (a name, not translated). */
const XREF_SUBFOLDER = 'xref'
/** Key of the virtual folder holding xref files (not a project folder). */
const XREF_FOLDER = 'virt:xref'
/** Scale regions drawn on the sheet (per viewer). */
const SHOW_REGIONS_KEY = 'quantlibre.showScaleRegions'
/** Labels kept on the drawing: `{ on, names }`. */
const LABELS_KEY = 'quantlibre.labels'
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
/** Tabs of the bottom panel. */
type BottomTab = 'lines' | 'zones' | 'checks'
const BOTTOM_TABS: BottomTab[] = ['lines', 'zones', 'checks']
/** What the main area shows: the drawing (with the bottom panel) or the workbook over both. */
type MainView = 'drawing' | 'workbook'

// ------------------------------------------------------------------ per-viewer settings (storage may be unavailable)
function readLs<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null
  } catch {
    return null
  }
}
function writeLs(key: string, v: unknown): void {
  try {
    localStorage.setItem(key, typeof v === 'string' ? v : JSON.stringify(v))
  } catch {
    /* private mode: keep for this session only */
  }
}
function savedLocale(): string | null {
  try {
    return localStorage.getItem(LOCALE_KEY)
  } catch {
    return null
  }
}

/** How long a tab taking over a project waits for the last change of the tab that edited it (ms). */
const TAKEOVER_WAIT_MS = 5000

/** Name kept with the measurements made in this browser (there is no sign-in). */
const AUTHOR_KEY = 'quantlibre.author'
function savedAuthor(): string {
  try {
    return (localStorage.getItem(AUTHOR_KEY) ?? '').slice(0, AUTHOR_MAX)
  } catch {
    return ''
  }
}

/** A number as the user types it: no grouping, the decimal separator of the interface language. */
function numText(v: number): string {
  return String(v).replace('.', decimalSeparator())
}

const SNAP_KEY = 'quantlibre.snap'
function loadSnapSettings(): { on: boolean; modes: SnapMode[]; ortho: boolean; polar: boolean; polarStep: number } {
  const raw = readLs<{ on?: unknown; modes?: unknown; ortho?: unknown; polar?: unknown; polarStep?: unknown }>(SNAP_KEY)
  const modes = Array.isArray(raw?.modes) ? (raw!.modes as unknown[]).filter((m): m is SnapMode => UI_SNAP_MODES.includes(m as SnapMode)) : DEFAULT_SNAP_MODES
  const step = typeof raw?.polarStep === 'number' && raw.polarStep > 0 && raw.polarStep <= 90 ? raw.polarStep : 15
  return { on: raw?.on !== false, modes, ortho: raw?.ortho === true, polar: raw?.polar === true && raw?.ortho !== true, polarStep: step }
}

export async function startApp(root: HTMLElement, engine: CadEngine): Promise<void> {
  setLocale(detectLocale(savedLocale()))
  document.documentElement.lang = getLocale()
  installIconDefs()
  installTooltips()

  const local = new LocalStore()
  await local.open()
  const store = new ProjectStore(emptyProject())
  store.author = savedAuthor()
  /**
   * A project is open. Without one (the first start, or after "Close") the store holds an empty project that is
   * neither saved nor named: the start screen, where a project is opened or started (adding drawings starts one).
   */
  let projectOpen = true
  const session = new Session()
  /** What went wrong (import, export, calculation, drawings, storage), kept for the user to read later. */
  const errorLog = new ErrorLog()
  const logError = (area: LogArea, msg: string, detail?: unknown, level: 'error' | 'warn' = 'error') =>
    errorLog.add(area, msg, { detail, level, project: projectName(store.project) })

  // ------------------------------------------------------------------ status
  let statusTimer: ReturnType<typeof setTimeout> | undefined
  /** The message shown last (a warning added right after it keeps it: see `overlapsAfter`). */
  let lastStatus = ''
  /** A message in the status bar; an error (or a warning with an `area`) also goes to the error log. */
  const status = (msg: string, kind: 'info' | 'warn' | 'error' = 'info', action?: { label: string; run: () => void }, area?: LogArea) => {
    lastStatus = msg
    if (kind === 'error' || (kind === 'warn' && area)) logError(area ?? 'app', msg, undefined, kind === 'error' ? 'error' : 'warn')
    const el = $('#sMsg')
    el.textContent = msg
    el.className = kind
    el.title = msg
    const act = $<HTMLButtonElement>('#sAct')
    act.hidden = !action
    act.textContent = action?.label ?? ''
    act.onclick = action
      ? () => {
          act.hidden = true
          action.run()
        }
      : null
    if (statusTimer) clearTimeout(statusTimer)
    statusTimer = setTimeout(() => {
      el.className = ''
      act.hidden = true
    }, action ? 12000 : 6000)
  }
  /** "Undo" button next to a status message about a deletion. */
  const undoAction = () => ({ label: t('status.undo'), run: () => undo() })
  const hint = (msg: string) => {
    const el = $('#hint')
    el.textContent = msg
    el.hidden = !msg
  }

  const sheet = (): Sheet | null => {
    const s = session.state
    if (!s.drawingId || !s.layoutId || !engine.isOpen) return null
    const l = engine.layouts().find(x => x.id === s.layoutId)
    if (!l) return null // the engine is still switching drawings
    return { drawingId: s.drawingId, layoutId: s.layoutId, layoutName: l.name }
  }

  const snap = loadSnapSettings()
  let snapModes = snap.modes
  session.set({ snapOn: snap.on, ortho: snap.ortho, polar: snap.polar, polarStep: snap.polarStep, monochrome: readLs<boolean>(MONO_KEY) === true })
  /** What was copied last (this tab; kept when another project is opened, to paste into it). */
  let clipboard: Clip | null = null
  let roomGap = (() => {
    const v = readLs<number>(ROOM_GAP_KEY)
    return typeof v === 'number' && v > 0 && v <= 10 ? v : 1
  })()
  /** Labels kept on the drawing (the overlay draws them; kept in this browser). */
  let labels = (() => {
    const v = readLs<{ on?: unknown; names?: unknown }>(LABELS_KEY)
    return { on: v?.on === true, names: v?.names === true }
  })()
  /** Shift is held down (from the last key or pointer event): a first point clicked with it starts a rectangle. */
  let shiftDown = false
  for (const type of ['keydown', 'keyup', 'pointerdown', 'pointermove'] as const) addEventListener(type, e => (shiftDown = e.shiftKey), true)
  addEventListener('blur', () => (shiftDown = false))
  const ctx: ToolContext = {
    engine,
    store,
    session,
    status,
    hint,
    askValue,
    confirmRows,
    askManual,
    confirm: confirmDlg,
    changeScale,
    askRegionScale,
    sheet,
    snapModes: () => snapModes,
    overlapsAfter: ids => overlapsAfter(ids),
    roomGap: () => roomGap,
    shiftHeld: () => shiftDown
  }
  const tools = new ToolManager(ctx)
  /** Tools that change the project: refused while it is only shown here. */
  const EDIT_TOOLS = new Set(['measure', 'count-same', 'manual', 'calibrate', 'check-scale', 'scale-region', 'cutout', 'paste', 'room'])
  /** Tools that make measurements: the required zones must be set first. */
  const MEASURING_TOOLS = new Set(['measure', 'count-same', 'manual', 'paste', 'room'])
  tools.guard = id => {
    if (store.readOnly && EDIT_TOOLS.has(id)) {
      status(t('err.readOnly'), 'warn')
      return false
    }
    if (!MEASURING_TOOLS.has(id)) return true
    if (!zonesReady()) return false
    if (id === 'measure' || id === 'room') nudgeUncheckedScale()
    return true
  }
  const layersChanged = () => {
    renderLayers()
    cmds.refresh()
  }
  for (const tool of [
    measureTool,
    manualTool,
    countSameTool,
    calibrateTool,
    checkScaleTool,
    scaleRegionTool,
    zoomWindowTool,
    layerPickTool('layer-off', layersChanged),
    layerPickTool('layer-isolate', layersChanged),
    cutoutTool,
    pasteTool,
    pointTool,
    workAreaTool,
    roomTool,
    rulerTool
  ])
    tools.register(tool)

  // ------------------------------------------------------------------ local UI state
  let navMode: 'select' | 'pan' = 'select'
  let layersOpen = false
  let layout: LayoutSizes = loadLayout()
  let bottomTab: BottomTab = 'lines'
  let mainView: MainView = 'drawing'
  /** Multi-selection in the trees (row keys "f:<id>" folder, "i:<id>" item). */
  const treeSel: Record<FolderTree, Set<string>> = { drawing: new Set(), group: new Set() }
  const treeAnchor: Record<FolderTree, string | undefined> = { drawing: undefined, group: undefined }
  const treeRows: Record<FolderTree, TreeRow[]> = { drawing: [], group: [] }
  /** Font settings (per viewer); the source applies from the next start of the page. */
  let fontCfg: FontSettings = loadFontSettings()
  const startedFontSource = fontCfg.source
  /** Font names that can be used (repository catalog and fonts kept in this browser), for replacements. */
  let fontNames = new Set<string>()
  let appliedFontMap = ''
  /** Default replacements decided in this session (reset when the font settings change). */
  let replacedFonts = new Map<string, string>()
  /** Drawings whose file is neither in this browser nor in a linked project folder (a project brought from another computer). */
  let missingDrawings: DrawingRef[] = []
  let missingBannerHidden = false
  const open = () => engine.isOpen && !!session.state.drawingId
  const activeGroup = () => store.group(session.state.activeGroupId)
  const isCount = () => activeGroup()?.kind === 'count'

  // ------------------------------------------------------------------ commands
  const cmds = new Commands()
  const needDrawing = () => (open() ? undefined : ('why.openDrawing' as MessageKey))
  const nav = (c: Omit<Command, 'enabled' | 'disabledTip'>): Command => ({ ...c, enabled: open, disabledTip: needDrawing })
  /** "More" drop-down: other commands of a ribbon group ('-' — a separator). */
  const more = (id: string, tip: MessageKey, ids: string[]): Command => ({
    id,
    label: 'cmd.more',
    tip,
    icon: 'more',
    menu: () => ids.map(x => (x === '-' ? 'sep' : cmds.item(x)))
  })
  const toggleTool = (id: string) => void (tools.activeId === id ? tools.stop() : tools.start(id))

  cmds.add(
    // navigation
    nav({ id: 'nav.select', label: 'cmd.select', tip: 'cmd.select.tip', icon: 'pointer', keys: 'Esc', run: () => { void tools.stop(); setNav('select') }, checked: () => navMode === 'select' && tools.activeId === 'idle' }),
    nav({ id: 'nav.pan', label: 'cmd.pan', tip: 'cmd.pan.tip', icon: 'pan', keys: 'P', run: () => setNav(navMode === 'pan' ? 'select' : 'pan'), checked: () => navMode === 'pan' }),
    nav({ id: 'nav.window', label: 'cmd.window', tip: 'cmd.window.tip', icon: 'window', keys: 'Z', run: () => toggleTool('zoom-window'), checked: () => tools.activeId === 'zoom-window' }),
    nav({ id: 'nav.fit', label: 'cmd.extents', tip: 'cmd.extents.tip', icon: 'extents', keys: 'F', run: () => engine.zoomExtents() }),
    nav({ id: 'nav.zoomIn', label: 'cmd.zoomIn', icon: 'zoomIn', keys: '+', run: () => engine.zoomBy(1.5) }),
    nav({ id: 'nav.zoomOut', label: 'cmd.zoomOut', icon: 'zoomOut', keys: '−', run: () => engine.zoomBy(1 / 1.5) }),
    {
      id: 'nav.zoomSel',
      label: 'cmd.zoomSel',
      tip: 'cmd.zoomSel.tip',
      icon: 'zoomSelection',
      run: () => zoomToLines(selectionLines()),
      enabled: () => open() && selectionLines().some(l => l.drawingId === session.state.drawingId && l.layoutId === session.state.layoutId),
      disabledTip: () => needDrawing() ?? 'why.noSelection'
    },
    // drawings
    { id: 'drw.add', edits: true, label: 'cmd.addDrawing', tip: 'cmd.addDrawing.tip', icon: 'addDrawing', run: () => $<HTMLInputElement>('#fileInput').click() },
    {
      id: 'drw.rename', edits: true,
      label: 'cmd.renameDrawing',
      tip: 'cmd.renameDrawing.tip',
      icon: 'rename',
      run: () => {
        const d = store.drawing(session.state.drawingId)
        if (d) void renameDrawing(d)
      },
      enabled: () => !!store.drawing(session.state.drawingId),
      disabledTip: () => 'why.openDrawing'
    },
    { id: 'drw.missing', edits: true, label: 'missing.find', tip: 'missing.find.tip', icon: 'search', run: () => void findMissingInFolder(), enabled: () => missingDrawings.length > 0, disabledTip: () => 'why.noMissing' },
    { id: 'drw.newFolder', edits: true, label: 'cmd.newFolder', tip: 'cmd.newDrawingFolder.tip', icon: 'folderPlus', run: () => void newFolder('drawing', session.state.drawingFolderId) },
    { id: 'prj.exportPackage', label: 'pkg.cmd.export', tip: 'pkg.cmd.export.tip', icon: 'export', run: () => void exportPackage() },
    { id: 'prj.importPackage', label: 'pkg.cmd.import', tip: 'pkg.cmd.import.tip', icon: 'import', run: () => pickPackage() },
    nav({ id: 'drw.calibrate', edits: true, label: 'cmd.calibrate', tip: 'cmd.calibrate.tip', icon: 'calibrate', run: () => toggleTool('calibrate'), checked: () => tools.activeId === 'calibrate' }),
    nav({ id: 'drw.checkScale', edits: true, label: 'cmd.checkScale', tip: 'cmd.checkScale.tip', icon: 'checkScale', run: () => toggleTool('check-scale'), checked: () => tools.activeId === 'check-scale' }),
    nav({ id: 'drw.scale', edits: true, label: 'cmd.scale', tip: 'cmd.scale.tip', icon: 'scale', run: () => void manualScale() }),
    {
      id: 'drw.scaleRegion', edits: true,
      label: 'cmd.scaleRegion',
      tip: 'cmd.scaleRegion.tip',
      icon: 'scaleRegion',
      run: () => toggleTool('scale-region'),
      checked: () => tools.activeId === 'scale-region',
      enabled: () => open() && !session.state.viewingRevisionId,
      disabledTip: () => needDrawing() ?? 'why.oldRevision'
    },
    {
      id: 'drw.scaleRegions', edits: true,
      label: 'cmd.scaleRegions',
      tip: 'cmd.scaleRegions.tip',
      icon: 'properties',
      run: () => scaleRegionsPopup(),
      enabled: () => open() && !session.state.viewingRevisionId,
      disabledTip: () => needDrawing() ?? 'why.oldRevision'
    },
    {
      id: 'drw.viewportRegions', edits: true,
      label: 'cmd.viewportRegions',
      tip: 'cmd.viewportRegions.tip',
      icon: 'viewportRegions',
      run: () => void viewportRegionsCommand(),
      enabled: () => open() && !session.state.viewingRevisionId && (engine.viewports?.().length ?? 0) > 0,
      disabledTip: () => needDrawing() ?? (session.state.viewingRevisionId ? 'why.oldRevision' : 'why.noViewports')
    },
    {
      id: 'drw.zones', edits: true,
      label: 'cmd.drawingZones',
      tip: 'cmd.drawingZones.tip',
      icon: 'zones',
      run: () => {
        const d = store.drawing(session.state.drawingId)
        if (d) drawingZonesPopup(d)
      },
      enabled: () => !!store.drawing(session.state.drawingId) && !session.state.viewingRevisionId,
      disabledTip: () => (session.state.viewingRevisionId ? 'why.oldRevision' : 'why.openDrawing')
    },
    // layers
    nav({ id: 'lay.panel', label: 'cmd.layers', tip: 'cmd.layers.tip', icon: 'layers', keys: 'L', run: () => setLayersOpen(!layersOpen), checked: () => layersOpen }),
    nav({ id: 'lay.showAll', label: 'layers.showAll', tip: 'cmd.layersShowAll.tip', icon: 'eye', run: () => layersBulk(() => true) }),
    nav({ id: 'lay.hideAll', label: 'layers.hideAll', tip: 'cmd.layersHideAll.tip', icon: 'eyeOff', run: () => layersBulk(() => false) }),
    nav({ id: 'lay.invert', label: 'layers.invert', tip: 'cmd.layersInvert.tip', icon: 'invert', run: () => layersBulk(v => !v) }),
    nav({ id: 'lay.hideClick', label: 'cmd.layerOff', tip: 'cmd.layerOff.tip', icon: 'layerOff', run: () => toggleTool('layer-off'), checked: () => tools.activeId === 'layer-off' }),
    nav({ id: 'lay.isolateClick', label: 'cmd.layerIsolate', tip: 'cmd.layerIsolate.tip', icon: 'layerIsolate', run: () => toggleTool('layer-isolate'), checked: () => tools.activeId === 'layer-isolate' }),
    // groups
    ...GROUP_KIND_LIST.map(
      (k): Command => ({ id: `grp.new.${k}`, edits: true, label: `kind.${k}`, tip: `cmd.newGroup.${k}.tip`, icon: KIND_ICON[k], run: () => newGroup(k) })
    ),
    { id: 'grp.newFolder', edits: true, label: 'cmd.newFolder', tip: 'cmd.newGroupFolder.tip', icon: 'folderPlus', run: () => void newFolder('group', currentGroupFolder()) },
    {
      id: 'grp.rename', edits: true,
      label: 'cmd.renameItem',
      tip: 'cmd.renameGroup.tip',
      icon: 'rename',
      keys: 'F2',
      run: () => void renameSelectedGroupItem(),
      enabled: () => !!activeGroup() || !!session.state.activeGroupFolderId,
      disabledTip: () => 'why.noGroup'
    },
    {
      id: 'grp.delete', edits: true,
      label: 'cmd.deleteItem',
      tip: 'cmd.deleteGroup.tip',
      icon: 'trash',
      run: () => void deleteSelectedGroupItem(),
      enabled: () => !!activeGroup() || !!session.state.activeGroupFolderId,
      disabledTip: () => 'why.noGroup'
    },
    { id: 'grp.color', edits: true, label: 'cmd.color', tip: 'cmd.color.tip', icon: 'palette', menu: () => colorMenu(activeGroup()!), enabled: () => !!activeGroup(), disabledTip: () => 'why.noGroup' },
    {
      id: 'grp.marker', edits: true,
      label: 'cmd.marker',
      tip: 'cmd.marker.tip',
      icon: () => markerIcon(activeGroup()?.marker?.shape ?? DEFAULT_MARKER.shape, activeGroup()?.color ?? '#5B48D9', 'ico lg'),
      menu: () => markerMenu(activeGroup()!),
      enabled: isCount,
      disabledTip: () => 'why.notCount'
    },
    // measuring
    {
      id: 'ms.measure', edits: true,
      label: 'cmd.measure',
      tip: 'cmd.measure.tip',
      icon: 'measure',
      keys: 'M',
      run: () => toggleTool('measure'),
      checked: () => tools.activeId === 'measure',
      enabled: () => open() && !!activeGroup() && !session.state.viewingRevisionId,
      disabledTip: () => needDrawing() ?? (session.state.viewingRevisionId ? 'why.oldRevision' : 'why.noGroup')
    },
    {
      id: 'ms.manual', edits: true,
      label: 'cmd.manual',
      tip: 'cmd.manual.tip',
      icon: 'manual',
      keys: 'N',
      run: () => toggleTool('manual'),
      checked: () => tools.activeId === 'manual',
      enabled: () => open() && !!activeGroup() && !session.state.viewingRevisionId,
      disabledTip: () => needDrawing() ?? (session.state.viewingRevisionId ? 'why.oldRevision' : 'why.noGroup')
    },
    {
      id: 'ln.editManual', edits: true,
      label: 'cmd.editManual',
      tip: 'cmd.editManual.tip',
      icon: 'manual',
      run: () => {
        const l = selectedManual()
        if (l) void editManual(l)
      },
      enabled: () => !!selectedManual() && !session.state.viewingRevisionId,
      disabledTip: () => (session.state.viewingRevisionId ? 'why.oldRevision' : 'why.notManual')
    },
    // revisions
    {
      id: 'rev.new', edits: true,
      label: 'rev.cmd.new',
      tip: 'rev.cmd.new.tip',
      icon: 'addDrawing',
      run: () => {
        const d = store.drawing(session.state.drawingId)
        if (d) pickRevisionFile(d)
      },
      enabled: () => !!store.drawing(session.state.drawingId),
      disabledTip: () => 'why.openDrawing'
    },
    {
      id: 'rev.list',
      label: 'rev.cmd.list',
      tip: 'rev.cmd.list.tip',
      icon: 'properties',
      run: () => {
        const d = store.drawing(session.state.drawingId)
        if (d) revisionsDialog(d)
      },
      enabled: () => !!store.drawing(session.state.drawingId),
      disabledTip: () => 'why.openDrawing'
    },
    {
      id: 'rev.changes',
      label: 'rev.cmd.changes',
      tip: 'rev.cmd.changes.tip',
      icon: 'eye',
      run: () => void toggleChanges(),
      checked: () => !!session.state.showChanges,
      enabled: () => {
        const d = session.state.drawingId ? store.drawing(session.state.drawingId) : undefined
        return !!d && !session.state.viewingRevisionId && (session.state.revisionView?.drawingId === d.id || store.revisionsOf(d).length > 1)
      },
      disabledTip: () => 'why.noComparison'
    },
    {
      id: 'rev.overlay',
      label: 'rev.cmd.overlay',
      tip: 'rev.cmd.overlay.tip',
      icon: 'layers',
      run: () => void toggleOverlay(),
      checked: () => !!session.state.overlayRevision,
      enabled: () => {
        const d = session.state.drawingId ? store.drawing(session.state.drawingId) : undefined
        return !!session.state.overlayRevision || (!!d && !session.state.viewingRevisionId && drawingKind(d.name) === 'cad' && store.revisionsOf(d).length > 1)
      },
      disabledTip: () => 'why.noComparison'
    },
    {
      id: 'rev.next',
      label: 'rev.cmd.next',
      tip: 'rev.cmd.next.tip',
      icon: 'zoomSelection',
      run: () => nextToCheck(),
      enabled: () => store.project.lines.some(l => l.review),
      disabledTip: () => 'why.nothingToCheck'
    },
    {
      id: 'rev.accept', edits: true,
      label: 'rev.cmd.accept',
      tip: 'rev.cmd.accept.tip',
      icon: 'check',
      run: () => {
        const n = store.acceptLines(session.state.selectedLineIds)
        if (n) status(t('rev.accepted', { n }), 'info', undoAction())
      },
      enabled: () => store.project.lines.some(l => l.review && session.state.selectedLineIds.includes(l.id)),
      disabledTip: () => 'why.noReviewSelected'
    },
    {
      id: 'rev.acceptUntouched', edits: true,
      label: 'rev.cmd.acceptUntouched',
      tip: 'rev.cmd.acceptUntouched.tip',
      icon: 'check',
      run: () => {
        const n = store.acceptUntouched(session.state.drawingId)
        if (n) status(t('rev.accepted', { n }), 'info', undoAction())
      },
      enabled: () => store.project.lines.some(l => l.review === 'pending' && l.drawingId === session.state.drawingId),
      disabledTip: () => 'why.nothingUntouched'
    },
    {
      id: 'rev.deleteInvalid', edits: true,
      label: 'rev.cmd.deleteInvalid',
      tip: 'rev.cmd.deleteInvalid.tip',
      icon: 'trash',
      run: () => void deleteInvalid(),
      enabled: () => store.invalidLines(session.state.drawingId).length > 0,
      disabledTip: () => 'why.nothingInvalid'
    },
    {
      id: 'rev.restore', edits: true,
      label: 'rev.cmd.restore',
      tip: 'rev.cmd.restore.tip',
      icon: 'undo',
      run: () => {
        const n = store.restoreLines(session.state.selectedLineIds)
        if (n) status(t('rev.restored', { n }), 'info', undoAction())
      },
      enabled: () => store.project.lines.some(l => l.origin && session.state.selectedLineIds.includes(l.id)),
      disabledTip: () => 'why.noOrigin'
    },
    {
      id: 'rev.releases',
      label: 'rev.cmd.releases',
      tip: 'rev.cmd.releases.tip',
      icon: 'bookmark',
      run: () => releasesDialog()
    },
    {
      id: 'rev.totals',
      label: 'rev.cmd.totals',
      tip: 'rev.cmd.totals.tip',
      icon: 'report',
      run: () => openTotals(session.state.drawingId)
    },
    {
      id: 'rev.filter',
      label: 'rev.cmd.filter',
      tip: 'rev.cmd.filter.tip',
      icon: 'info',
      run: () => session.set({ lineFilter: session.state.lineFilter === 'review' ? 'all' : 'review' }),
      checked: () => session.state.lineFilter === 'review'
    },
    {
      id: 'rev.back',
      label: 'rev.cmd.back',
      tip: 'rev.cmd.back.tip',
      icon: 'undo',
      run: () => void backToCurrent(),
      enabled: () => !!session.state.viewingRevisionId,
      disabledTip: () => 'why.notOldRevision'
    },
    {
      id: 'ln.status', edits: true,
      label: 'cmd.lineStatus',
      tip: 'cmd.lineStatus.tip',
      icon: 'checklist',
      menu: () => statusMenuEntries(session.state.selectedLineIds),
      enabled: () => session.state.selectedLineIds.length > 0 && !session.state.viewingRevisionId,
      disabledTip: () => (session.state.viewingRevisionId ? 'why.oldRevision' : 'why.noSelection')
    },
    {
      id: 'ln.statuses', edits: true,
      label: 'cmd.statuses',
      tip: 'cmd.statuses.tip',
      icon: 'properties',
      run: () => statusesDialog()
    },
    { id: 'ms.byPoints', label: 'cmd.byPoints', tip: 'cmd.byPoints.tip', icon: 'area', run: () => setMode('points'), checked: () => session.state.mode === 'points' },
    { id: 'ms.byRect', label: 'cmd.byRect', tip: 'cmd.byRect.tip', icon: 'rectangle', run: () => setMode('rect'), checked: () => session.state.mode === 'rect' },
    { id: 'ms.byObject', label: 'cmd.byObject', tip: 'cmd.byObject.tip', icon: 'pointer', run: () => setMode('object'), checked: () => session.state.mode === 'object' },
    nav({ id: 'ms.ruler', label: 'cmd.ruler', tip: 'cmd.ruler.tip', icon: 'tape', keys: 'D', run: () => toggleTool('ruler'), checked: () => tools.activeId === 'ruler' }),
    {
      id: 'ln.mergeAreas', edits: true,
      label: 'cmd.mergeAreas',
      tip: 'cmd.mergeAreas.tip',
      icon: 'merge',
      run: () => mergeSelected(),
      enabled: () => !session.state.viewingRevisionId && selectedAreas() >= 2,
      disabledTip: () => (session.state.viewingRevisionId ? 'why.oldRevision' : 'why.mergeTwo')
    },
    {
      id: 'ms.finish',
      label: 'cmd.finish',
      tip: 'cmd.finish.tip',
      icon: 'check',
      keys: 'Enter',
      run: () => tools.finish(),
      enabled: () => FIGURE_TOOLS.has(tools.activeId) && session.state.preview.points.length > 0,
      disabledTip: () => 'why.noFigure'
    },
    {
      id: 'ms.undoPoint',
      label: 'cmd.undoPoint',
      tip: 'cmd.undoPoint.tip',
      icon: 'undo',
      keys: 'Backspace',
      run: () => tools.undoPoint(),
      enabled: () => FIGURE_TOOLS.has(tools.activeId) && session.state.preview.points.length > 0,
      disabledTip: () => 'why.noFigure'
    },
    {
      id: 'ms.countSame', edits: true,
      label: 'cmd.countSame',
      tip: 'cmd.countSame.tip',
      icon: 'blocks',
      run: () => toggleTool('count-same'),
      checked: () => tools.activeId === 'count-same',
      enabled: () => open() && !session.state.viewingRevisionId,
      disabledTip: () => needDrawing() ?? 'why.oldRevision'
    },
    { id: 'ms.countExact', label: 'cmd.countExact', tip: 'cmd.countExact.tip', icon: 'blocks', run: () => session.set({ countExact: !session.state.countExact }), checked: () => !!session.state.countExact },
    // cut-outs, rooms, overlaps
    {
      id: 'ms.cutout', edits: true,
      label: 'cmd.cutout',
      tip: 'cmd.cutout.tip',
      icon: 'cutout',
      keys: 'X',
      run: () => toggleTool('cutout'),
      checked: () => tools.activeId === 'cutout',
      enabled: () => open() && !session.state.viewingRevisionId && cutTargets(),
      disabledTip: () => needDrawing() ?? (session.state.viewingRevisionId ? 'why.oldRevision' : 'why.noAreas')
    },
    {
      id: 'ln.removeCutouts', edits: true,
      label: 'cmd.removeCutouts',
      tip: 'cmd.removeCutouts.tip',
      icon: 'undo',
      run: () => {
        const n = store.removeCutouts(session.state.selectedLineIds)
        if (n) status(t('status.cutoutsRemoved', { n }), 'info', undoAction())
      },
      enabled: () => !session.state.viewingRevisionId && store.project.lines.some(l => l.cutouts?.length && session.state.selectedLineIds.includes(l.id)),
      disabledTip: () => 'why.noCutouts'
    },
    {
      id: 'ms.room', edits: true,
      label: 'cmd.room',
      tip: 'cmd.room.tip',
      icon: 'room',
      keys: 'R',
      run: () => toggleTool('room'),
      checked: () => tools.activeId === 'room',
      enabled: () => open() && !session.state.viewingRevisionId && isAreaKind(activeGroup()?.kind) && !!engine.linework,
      disabledTip: () => needDrawing() ?? (session.state.viewingRevisionId ? 'why.oldRevision' : 'why.notAreaGroup')
    },
    {
      id: 'ms.roomGap',
      label: 'cmd.roomGap',
      tip: 'cmd.roomGap.tip',
      icon: 'settings',
      menu: () => [{ header: t('cmd.roomGap') }, ...[0.6, 0.8, 0.9, 1, 1.2, 1.5, 2].map(v => ({ label: `${fmt(v, 2)} ${t('unit.length')}`, checked: roomGap === v, run: () => setRoomGap(v) }))]
    },
    {
      id: 'ms.overlaps',
      label: 'cmd.overlaps',
      tip: 'cmd.overlaps.tip',
      icon: 'overlap',
      run: () => (session.state.overlaps ? session.set({ overlaps: undefined }) : checkOverlaps()),
      checked: () => !!session.state.overlaps,
      enabled: () => store.project.groups.some(g => isAreaKind(g.kind)),
      disabledTip: () => 'why.noAreas'
    },
    // copy and paste
    { id: 'ln.copy', label: 'cmd.copy', tip: 'cmd.copy.tip', icon: 'copy', keys: 'Ctrl+C', run: () => copyLines([...session.state.selectedLineIds]), enabled: () => session.state.selectedLineIds.length > 0, disabledTip: () => 'why.noSelection' },
    {
      id: 'ln.copyBase',
      label: 'cmd.copyBase',
      tip: 'cmd.copyBase.tip',
      icon: 'copy',
      keys: 'Ctrl+Shift+C',
      run: () => copyWithBase(),
      enabled: () => open() && session.state.selectedLineIds.length > 0,
      disabledTip: () => needDrawing() ?? 'why.noSelection'
    },
    {
      id: 'ln.paste', edits: true,
      label: 'cmd.paste',
      tip: 'cmd.paste.tip',
      icon: 'paste',
      keys: 'Ctrl+V',
      run: () => startPaste(),
      checked: () => tools.activeId === 'paste',
      enabled: () => open() && !!clipboard && !session.state.viewingRevisionId,
      disabledTip: () => needDrawing() ?? (clipboard ? 'why.oldRevision' : 'why.clipEmpty')
    },
    {
      id: 'ln.dims', edits: true,
      label: 'cmd.lineDims',
      tip: 'cmd.lineDims.tip',
      icon: 'volume',
      run: () => void lineDimsDialog(session.state.selectedLineIds),
      enabled: () => session.state.selectedLineIds.length > 0 && !session.state.viewingRevisionId,
      disabledTip: () => (session.state.viewingRevisionId ? 'why.oldRevision' : 'why.noSelection')
    },
    {
      id: 'grp.duplicate', edits: true,
      label: 'cmd.duplicateGroup',
      tip: 'cmd.duplicateGroup.tip',
      icon: 'copy',
      run: () => {
        const g = activeGroup()
        if (g) duplicateGroupDialog(g)
      },
      enabled: () => !!activeGroup(),
      disabledTip: () => 'why.noGroup'
    },
    // templates
    { id: 'tpl.manage', label: 'cmd.templates', tip: 'cmd.templates.tip', icon: 'template', run: () => openTemplates() },
    { id: 'grp.importCsv', edits: true, label: 'cmd.importGroupsCsv', tip: 'cmd.importGroupsCsv.tip', icon: 'import', run: () => pickGroupsCsv() },
    // the rarer commands of a ribbon group, so that the Measure tab stays narrow
    more('grp.more', 'cmd.moreGroups.tip', ['grp.newFolder', '-', 'grp.duplicate', 'tpl.manage', 'grp.importCsv', '-', 'grp.formula']),
    more('ln.more', 'cmd.moreLines.tip', ['ln.multiplier', 'ln.dims', 'ln.editManual', '-', 'ln.copyBase', 'ln.goto', '-', 'zones.panel']),
    // ortho and polar
    { id: 'snap.ortho', label: 'cmd.ortho', tip: 'cmd.ortho.tip', icon: 'ortho', keys: 'F8', run: () => setOrtho(!session.state.ortho), checked: () => !!session.state.ortho },
    { id: 'snap.polar', label: 'cmd.polar', tip: 'cmd.polar.tip', icon: 'polar', keys: 'F10', run: () => setPolar(!session.state.polar), checked: () => !!session.state.polar },
    {
      id: 'snap.polarStep',
      label: 'cmd.polarStep',
      tip: 'cmd.polarStep.tip',
      icon: 'polar',
      menu: () => [{ header: t('cmd.polarStep') }, ...[5, 10, 15, 22.5, 30, 45, 90].map(v => ({ label: `${fmt(v, 1)}°`, checked: (session.state.polarStep ?? 15) === v, run: () => setPolarStep(v) }))]
    },
    // view for measuring
    nav({ id: 'view.labels', label: 'cmd.labels', tip: 'cmd.labels.tip', icon: 'tag', run: () => setLabels({ on: !labels.on }), checked: () => labels.on }),
    {
      id: 'view.labelNames',
      label: 'cmd.labelNames',
      tip: 'cmd.labelNames.tip',
      icon: 'type',
      run: () => setLabels({ names: !labels.names }),
      checked: () => labels.names,
      enabled: () => labels.on,
      disabledTip: () => 'why.labelsOff'
    },
    nav({ id: 'view.monochrome', label: 'cmd.monochrome', tip: 'cmd.monochrome.tip', icon: 'monochrome', run: () => setMonochrome(!session.state.monochrome), checked: () => !!session.state.monochrome }),
    nav({ id: 'view.workArea', label: 'cmd.workArea', tip: 'cmd.workArea.tip', icon: 'workArea', run: () => toggleTool('work-area'), checked: () => tools.activeId === 'work-area' || hasWorkArea() }),
    { id: 'view.clearWorkArea', label: 'cmd.clearWorkArea', tip: 'cmd.clearWorkArea.tip', icon: 'close', run: () => clearWorkArea(), enabled: () => !!session.state.workArea, disabledTip: () => 'why.noWorkArea' },
    // snap
    { id: 'snap.toggle', label: 'cmd.snap', tip: 'cmd.snap.tip', icon: 'magnet', keys: 'F3', run: () => toggleSnap(), checked: () => session.state.snapOn },
    {
      id: 'snap.modes',
      label: 'cmd.snapModes',
      tip: 'cmd.snapModes.tip',
      icon: 'magnet',
      menu: () => [
        { header: t('cmd.snapModes') },
        ...UI_SNAP_MODES.map(m => cmds.item(`snap.${m}`)),
        'sep',
        { label: t('snap.defaults'), run: () => setSnapModes([...DEFAULT_SNAP_MODES]) }
      ]
    },
    ...UI_SNAP_MODES.map(
      (m): Command => ({
        id: `snap.${m}`,
        label: `snap.${m}`,
        tip: m === 'intersection' || m === 'nearest' ? 'snap.slow' : `snap.${m}.tip`,
        icon: SNAP_ICON[m],
        run: () => toggleSnapMode(m),
        checked: () => snapModes.includes(m),
        enabled: () => session.state.snapOn,
        disabledTip: () => 'why.snapOff'
      })
    ),
    // lines
    { id: 'ed.undo', label: 'cmd.undo', tip: 'cmd.undo.tipPlain', icon: 'undo', keys: 'Ctrl+Z', run: undo, enabled: () => store.canUndo, disabledTip: () => 'status.nothingUndo' },
    { id: 'ed.redo', label: 'cmd.redo', tip: 'cmd.redo.tipPlain', icon: 'redo', keys: 'Ctrl+Y', run: redo, enabled: () => store.canRedo, disabledTip: () => 'status.nothingRedo' },
    {
      id: 'ed.undoMenu',
      label: 'cmd.undoHistory',
      tip: 'cmd.undoHistory.tip',
      icon: 'undo',
      menu: () => historyMenu('undo'),
      enabled: () => store.canUndo,
      disabledTip: () => 'status.nothingUndo'
    },
    {
      id: 'ed.redoMenu',
      label: 'cmd.redoHistory',
      tip: 'cmd.redoHistory.tip',
      icon: 'redo',
      menu: () => historyMenu('redo'),
      enabled: () => store.canRedo,
      disabledTip: () => 'status.nothingRedo'
    },
    {
      id: 'ed.deleteLines', edits: true,
      label: 'cmd.deleteLine',
      tip: 'cmd.deleteLine.tip',
      icon: 'deleteLine',
      keys: 'Del',
      run: () => void deleteSelectedLines(),
      enabled: () => session.state.selectedLineIds.length > 0,
      disabledTip: () => 'why.noSelection'
    },
    {
      id: 'ln.move', edits: true,
      label: 'cmd.moveLines',
      tip: 'cmd.moveLines.tip',
      icon: 'move',
      run: () => void moveLinesDialog(session.state.selectedLineIds),
      enabled: () => session.state.selectedLineIds.length > 0,
      disabledTip: () => 'why.noSelection'
    },
    {
      id: 'ln.multiplier',
      edits: true,
      label: 'cmd.lineMultiplier',
      tip: 'cmd.lineMultiplier.tip',
      icon: 'multiplier',
      run: () => void lineMultiplierDialog(session.state.selectedLineIds),
      enabled: () => session.state.selectedLineIds.length > 0 && !session.state.viewingRevisionId,
      disabledTip: () => (session.state.viewingRevisionId ? 'why.oldRevision' : 'why.noSelection')
    },
    {
      id: 'ln.exclude',
      edits: true,
      label: 'cmd.excludeLines',
      tip: 'cmd.excludeLines.tip',
      icon: 'excluded',
      run: () => toggleExcluded(session.state.selectedLineIds),
      checked: () => {
        const sel = new Set(session.state.selectedLineIds)
        const lines = store.project.lines.filter(l => sel.has(l.id))
        return lines.length > 0 && lines.every(l => l.excluded)
      },
      enabled: () => session.state.selectedLineIds.length > 0 && !session.state.viewingRevisionId,
      disabledTip: () => (session.state.viewingRevisionId ? 'why.oldRevision' : 'why.noSelection')
    },
    {
      id: 'drw.multiplier',
      edits: true,
      label: 'cmd.drawingMultiplier',
      tip: 'cmd.drawingMultiplier.tip',
      icon: 'multiplier',
      menu: () => drawingMultiplierMenu(),
      enabled: () => !!store.drawing(session.state.drawingId) && !session.state.viewingRevisionId,
      disabledTip: () => (session.state.viewingRevisionId ? 'why.oldRevision' : 'why.openDrawing')
    },
    { id: 'ln.goto', label: 'cmd.gotoLine', tip: 'cmd.gotoLine.tip', icon: 'hash', keys: 'Ctrl+G', run: () => void gotoLineDialog(), enabled: () => store.project.lines.length > 0, disabledTip: () => 'why.noLines' },
    {
      id: 'view.rotate',
      label: 'cmd.rotate',
      tip: 'cmd.rotate.tip',
      icon: 'rotate',
      run: () => rotateView(),
      enabled: () => open() && !!engine.canRotateView?.(),
      disabledTip: () => needDrawing() ?? 'why.noRotate'
    },
    { id: 'app.settings', label: 'cmd.settings', tip: 'cmd.settings.tip', icon: 'settings', run: () => settingsDialog() },
    nav({ id: 'view.save', edits: true, label: 'cmd.saveView', tip: 'cmd.saveView.tip', icon: 'bookmark', run: () => void saveView() }),
    {
      id: 'view.views',
      label: 'cmd.views',
      tip: 'cmd.views.tip',
      icon: 'bookmark',
      menu: () => viewsMenu(),
      enabled: () => (store.project.views?.length ?? 0) > 0,
      disabledTip: () => 'why.noViews'
    },
    { id: 'zones.panel', label: 'pane.zones', tip: 'cmd.zones.tip', icon: 'zones', run: () => showBottomTab('zones'), checked: () => bottomTab === 'zones' && !layout.hideBottom },
    // view
    nav({ id: 'view.background', label: 'cmd.background', tip: 'view.background', icon: 'contrast', run: () => engine.toggleBackground() }),
    { id: 'view.fonts', label: 'fonts.cmd', tip: 'fonts.cmd.tip', icon: 'type', run: () => openFonts(), enabled: () => open() && !!engine.fonts, disabledTip: () => 'why.openDrawing' },
    { id: 'view.left', label: 'cmd.panelLeft', tip: 'cmd.panelLeft.tip', icon: 'panelLeft', run: () => setLayout({ hideLeft: !layout.hideLeft }), checked: () => !layout.hideLeft },
    { id: 'view.bottom', label: 'cmd.panelBottom', tip: 'cmd.panelBottom.tip', icon: 'panelBottom', run: () => setLayout({ hideBottom: !layout.hideBottom }), checked: () => !layout.hideBottom },
    { id: 'view.details', label: 'cmd.panelDetails', tip: 'cmd.panelDetails.tip', icon: 'panelRight', run: () => setLayout({ hideDetails: !layout.hideDetails }), checked: () => !layout.hideDetails },
    { id: 'view.reset', label: 'cmd.resetLayout', tip: 'cmd.resetLayout.tip', icon: 'layoutReset', run: () => setLayout({ ...DEFAULT_LAYOUT, ribbonMin: layout.ribbonMin }, true) },
    { id: 'view.ribbon', label: 'cmd.ribbonMin', tip: 'cmd.ribbonMin.tip', icon: 'chevronUp', keys: 'Ctrl+F1', run: () => setLayout({ ribbonMin: !layout.ribbonMin }), checked: () => !!layout.ribbonMin },
    // project
    { id: 'prj.projects', label: 'cmd.projects', tip: 'cmd.projects.tip', icon: 'folder', run: () => void projectsDialog() },
    { id: 'prj.new', label: 'cmd.newProject', tip: 'cmd.newProject.tip', icon: 'newProject', run: () => void newProject() },
    { id: 'prj.close', label: 'cmd.closeProject', tip: 'cmd.closeProject.tip', icon: 'close', run: () => void closeProject() },
    { id: 'prj.rename', edits: true, label: 'cmd.rename', tip: 'cmd.renameProject.tip', icon: 'rename', run: () => void renameProject() },
    { id: 'prj.import', label: 'cmd.import', tip: 'cmd.import.tip', icon: 'import', run: () => $<HTMLInputElement>('#projInput').click() },
    { id: 'prj.export', label: 'cmd.export', tip: 'cmd.export.tip', icon: 'export', keys: 'Ctrl+S', run: exportJson },
    { id: 'prj.csv', label: 'cmd.csv', tip: 'cmd.csv.tip', icon: 'report', run: exportCsv },
    { id: 'app.shortcuts', label: 'cmd.shortcuts', tip: 'cmd.shortcuts.tip', icon: 'keyboard', keys: '?', run: shortcutsDialog },
    { id: 'app.about', label: 'app.about', icon: 'info', run: about },
    { id: 'app.clearCache', label: 'cmd.clearCache', tip: 'cmd.clearCache.tip', icon: 'refresh', run: () => void clearCache(), enabled: () => !!engine.clearCache },
    // workbook, check, output
    { id: 'wb.panel', label: 'pane.workbook', tip: 'cmd.workbook.tip', icon: 'workbook', run: () => showMainView(mainView === 'workbook' ? 'drawing' : 'workbook'), checked: () => mainView === 'workbook' },
    { id: 'chk.panel', label: 'pane.checks', tip: 'cmd.checks.tip', icon: 'checklist', run: () => showBottomTab('checks'), checked: () => bottomTab === 'checks' && !layout.hideBottom },
    { id: 'prj.variables', label: 'wb.variables', tip: 'wb.variables.tip', icon: 'variable', run: () => variablesDialog(formulaDeps) },
    { id: 'prj.boq', label: 'boq.cmd', tip: 'boq.cmd.tip', icon: 'link', run: () => openBoq() },
    { id: 'prj.xlsx', label: 'cmd.xlsx', tip: 'cmd.xlsx.tip', icon: 'xlsx', run: () => exportXlsx() },
    { id: 'prj.quantities', label: 'cmd.quantitiesJson', tip: 'cmd.quantitiesJson.tip', icon: 'export', run: () => exportQuantities() },
    { id: 'prj.print', label: 'cmd.print', tip: 'cmd.print.tip', icon: 'printer', keys: 'Ctrl+P', run: () => openPrint(), enabled: () => open() && !!engine.exportPdfPage, disabledTip: () => 'why.openDrawing' },
    { id: 'grp.formula', edits: true, label: 'cmd.groupFormula', tip: 'cmd.groupFormula.tip', icon: 'formula', run: () => groupFormulaDialog(formulaDeps, activeGroup()!), enabled: () => !!activeGroup(), disabledTip: () => 'why.noGroup' },
    { id: 'app.errorLog', label: 'log.title', tip: 'cmd.errorLog.tip', icon: 'log', run: () => errorLogDialog(errorLog) },
    {
      id: 'app.file',
      label: 'cmd.file',
      tip: 'cmd.file.tip',
      icon: 'menu',
      menu: () => [
        cmds.item('prj.new'),
        cmds.item('prj.projects'),
        cmds.item('prj.rename'),
        cmds.item('prj.close'),
        'sep',
        cmds.item('drw.add'),
        cmds.item('drw.missing'),
        'sep',
        cmds.item('prj.importPackage'),
        cmds.item('prj.exportPackage'),
        cmds.item('prj.import'),
        cmds.item('prj.export'),
        cmds.item('prj.csv'),
        cmds.item('prj.xlsx'),
        cmds.item('prj.quantities'),
        cmds.item('prj.print'),
        'sep',
        cmds.item('ln.goto'),
        cmds.item('app.settings'),
        cmds.item('app.errorLog'),
        cmds.item('app.shortcuts'),
        cmds.item('app.about')
      ]
    }
  )
  // what works on the start screen, with no project open: opening or starting one, the app's own settings
  for (const id of ['prj.projects', 'prj.new', 'prj.import', 'prj.importPackage', 'drw.add', 'app.file', 'app.settings', 'app.shortcuts', 'app.about', 'app.clearCache', 'app.errorLog', 'view.left', 'view.bottom', 'view.details', 'view.reset', 'view.ribbon']) {
    const c = cmds.get(id)
    if (!c) throw new Error(`command ${id}`)
    c.withoutProject = true
  }

  // ------------------------------------------------------------------ workbook, checks, reports, printing
  const formulaDeps = { store, calc: () => calcFor(store.project as Project), status }
  const wbPane = new WorkbookPane({
    store,
    calc: () => calcFor(store.project as Project),
    status,
    confirm: confirmDlg,
    showGroup: id => {
      const g = store.group(id)
      if (!g) return
      selectGroup(g)
      void showGroupOnDrawing([id])
    },
    variables: () => variablesDialog(formulaDeps),
    boq: () => openBoq(),
    exportXlsx: () => exportXlsx('workbook'),
    // groups dragged from the group tree: a folder brings its groups
    dragGroups: {
      type: 'application/x-ql-group',
      ids: key =>
        actOn('group', key).flatMap(k =>
          k.startsWith('f:')
            ? store.groupsInFolder(k.slice(2)).map(g => g.id)
            : k.startsWith('i:')
              ? [k.slice(2)]
              : []
        )
    }
  })

  /** The Excel report: chosen in its window (the workbook, quantities by groups or measurements), then saved. */
  function exportXlsx(kind?: ReportKind) {
    reportDialog(
      store.project,
      o => {
        try {
          const p = store.project as Project
          download(`${safeFileName(`${projectName(p)} — ${t(`report.kind.${o.kind}`)}`)}.xlsx`, new Blob([projectXlsx(p, o, store.author) as Uint8Array<ArrayBuffer>], { type: XLSX_TYPE }))
          status(t('status.xlsxExported'))
        } catch (e) {
          status(t('status.exportFailed', { error: (e as Error).message }), 'error', undefined, 'export')
        }
      },
      kind,
      (() => {
        const c = checkCounts(currentChecks())
        return { ...c, open: () => showBottomTab('checks') }
      })()
    )
  }

  function exportQuantities() {
    const p = store.project as Project
    download(`${safeFileName(projectName(p))}.quantities.json`, quantitiesJson(p, `QuantLibre ${APP_VERSION}`), 'application/json')
    status(t('status.quantitiesExported'))
  }

  function openBoq() {
    boqDialog({
      store,
      calc: () => calcFor(store.project as Project),
      putFile: (name, data) => local.putFile(name, data),
      getFile: async id => (await local.getFile(id))?.data,
      status,
      log: (area, msg, detail) => logError(area, msg, detail)
    })
  }

  function openPrint() {
    const linesOf = (drawingId: string, layoutId: string) => {
      const f = session.state.zoneFilter
      return store.project.lines.filter(l => l.drawingId === drawingId && l.layoutId === layoutId && matchesZones(l, f))
    }
    printDialog({
      engine,
      project: () => store.project,
      sheet,
      lines: () => linesOf(session.state.drawingId ?? '', session.state.layoutId ?? ''),
      linesOf: s => linesOf(s.drawingId, s.layoutId),
      sheets: () => {
        // the open drawing's sheets, then the other sheets that have measurements (in the drawings' order)
        const open = session.state.drawingId
        const out: (Sheet & { drawing: string })[] = []
        const seen = new Set<string>()
        const add = (drawingId: string, layoutId: string, layoutName: string) => {
          const d = store.drawing(drawingId)
          const key = `${drawingId}\n${layoutId}`
          if (!d || seen.has(key)) return
          seen.add(key)
          out.push({ drawingId, layoutId, layoutName, drawing: drawingTitle(d) })
        }
        if (open && engine.isOpen) for (const l of engine.layouts()) add(open, l.id, l.name)
        const order = new Map(store.project.drawings.map((d, i) => [d.id, i]))
        const others = store.project.lines.filter(l => l.drawingId !== open && order.has(l.drawingId))
        others.sort((a, b) => order.get(a.drawingId)! - order.get(b.drawingId)!)
        for (const l of others) add(l.drawingId, l.layoutId, l.layoutName)
        return out
      },
      activate: async s => {
        try {
          if (session.state.drawingId !== s.drawingId || !engine.isOpen) await openDrawing(s.drawingId, s.layoutId, false)
          else if (engine.activeLayoutId() !== s.layoutId) await showSheet(s.layoutId)
        } catch {
          return false
        }
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const now = sheet()
        return !!now && now.drawingId === s.drawingId && now.layoutId === s.layoutId
      },
      keepShown: () => {
        // printing other sheets opens their drawings, in their current revision: what was shown comes back as it was
        const s = session.state
        const drawingId = s.drawingId
        const layoutId = s.layoutId
        const revisionId = s.viewingRevisionId
        const compared = !!comparison && comparison.drawingId === drawingId
        const box = engine.isOpen ? engine.viewBox?.() : undefined
        return async () => {
          const d = drawingId ? store.drawing(drawingId) : undefined
          if (!d || !layoutId) return
          try {
            const now = session.state
            if (now.drawingId !== d.id || now.viewingRevisionId !== revisionId || !engine.isOpen) {
              const rev = revisionId ? store.revisionsOf(d).find(r => r.id === revisionId) : undefined
              if (rev) await viewRevision(d, rev)
              else await openDrawing(d.id, layoutId, false)
            }
            if (engine.isOpen && engine.activeLayoutId() !== layoutId) await showSheet(layoutId)
            if (box) engine.setViewBox?.(box)
            if (compared && !session.state.overlayRevision && session.state.drawingId === d.id) await toggleOverlay()
          } catch (e) {
            logError('drawing', errorText(e), e)
          }
        }
      },
      viewingRevision: () => session.state.viewingRevisionId,
      readOnly: () => store.readOnly,
      labels: () => labels,
      saveTemplate: tpl => store.savePrintTemplate(tpl),
      removeTemplate: id => store.removePrintTemplate(id),
      putFile: async (name, data) => {
        const rec = await local.putFile(name, data)
        return { id: rec.id, size: rec.size }
      },
      getFile: async id => (await local.getFile(id))?.data,
      renderPdfPage: async (data, page, widthPx) => (await import('../cad/pdfium/client')).renderPdfPage(data, page, widthPx),
      status,
      log: (msg, detail) => logError('export', msg, detail),
      busy: async (msg, fn) => {
        setBusy(msg)
        try {
          return await fn(m => setBusy(m))
        } finally {
          setBusy(undefined)
        }
      }
    })
  }

  /** The checks of the project state shown (computed once per state, a moment after a change). */
  let checks: { p: unknown; missing: string; issues: CheckIssue[] } | undefined
  let checksTimer: ReturnType<typeof setTimeout> | undefined
  /** Formula errors already in the error log (each once). */
  const loggedFormula = new Set<string>()
  function currentChecks(): CheckIssue[] {
    const p = store.project as Project
    const missing = missingDrawings.map(d => d.id).join(',')
    if (checks?.p === p && checks.missing === missing) return checks.issues
    const issues = projectChecks(p, { missingDrawingIds: new Set(missingDrawings.map(d => d.id)) })
    checks = { p, missing, issues }
    for (const i of issues) {
      if (i.kind !== 'formula') continue
      const key = `${p.id}|${i.field}|${i.rowId ?? i.groupId ?? i.variableId}|${i.error}|${i.detail ?? ''}`
      if (loggedFormula.has(key)) continue
      loggedFormula.add(key)
      const text = issueText(p, i)
      if (!errorLog.has('calc', text, projectName(p))) logError('calc', text, undefined, 'warn')
    }
    return issues
  }
  function renderBottomExtras() {
    if (mainView === 'workbook') wbPane.render()
    if (bottomTab === 'checks') renderChecks($('#checks'), { project: () => store.project, issues: currentChecks, go: i => void goToIssue(i) })
    // the badge of the tab: worked out when the project rests
    if (checksTimer) clearTimeout(checksTimer)
    checksTimer = setTimeout(() => {
      checksTimer = undefined
      const issues = currentChecks()
      const n = issues.filter(i => i.severity !== 'info').length
      const badge = $('#checksBadge')
      badge.hidden = !n
      badge.textContent = String(n)
      badge.classList.toggle('err', issues.some(i => i.severity === 'error'))
    }, 400)
  }
  async function goToIssue(i: CheckIssue) {
    if (i.rowId) {
      wbPane.selected = i.rowId
      return showMainView('workbook')
    }
    if (i.variableId) return variablesDialog(formulaDeps)
    const g = i.groupId ? store.group(i.groupId) : undefined
    if (g) {
      selectGroup(g)
      if (i.kind === 'formula') return groupFormulaDialog(formulaDeps, g)
      return void showGroupOnDrawing([g.id])
    }
    if (i.kind === 'missingDrawing') return cmds.run('drw.missing')
    const ids = new Set(i.lineIds ?? [])
    const lines = store.project.lines.filter(l => ids.has(l.id))
    const first = lines[0]
    if (!first) return
    await openDrawing(first.drawingId, first.layoutId)
    const here = lines.filter(l => l.drawingId === first.drawingId && l.layoutId === first.layoutId)
    session.set({ activeGroupId: undefined, activeGroupFolderId: undefined, multiGroupIds: [...new Set(here.map(l => l.groupId))], selectedLineIds: here.map(l => l.id) })
    zoomToLines(here)
    if (i.kind === 'scaleUnchecked') status(t('chk.go.scale'))
  }
  function renderLogStatus() {
    const n = errorLog.unseen
    const b = $<HTMLButtonElement>('#sLog')
    b.hidden = !n
    b.textContent = t('log.status', { n })
  }
  errorLog.subscribe(renderLogStatus)

  // ------------------------------------------------------------------ shell
  root.append(buildShell(cmds))
  const fitRibbonNow = installRibbonFit($('#ribbon'))
  $('#wbView').append(wbPane.el)
  renderLogStatus()
  $('#cad').classList.toggle('mono', !!session.state.monochrome && !session.state.overlayRevision)
  translateStatic()
  const shell = $('.shell')
  const progress = new ProgressPanel($('#busy'))
  applyLayout(shell, layout)
  installSplitters()

  // ------------------------------------------------------------------ engine
  status(t('app.engineStarting'))
  await engine.init($('#cad'))
  engine.setSnapModes(snapModes)
  engine.setUiLocale?.(LOCALES[getLocale()].cad, engineTexts())
  /** Metres per drawing unit at a point: of the scale region there, or of the sheet (cursor coordinates, coordinate box). */
  function metresPerUnitAt(p?: Pt): number {
    const sh = sheet()
    if (!sh) return 1
    return p ? store.scaleFor(sh.drawingId, sh.layoutId, [p]).mpu : store.metresPerUnit(sh.drawingId, sh.layoutId)
  }
  engine.setInputUnits?.({ perUnit: metresPerUnitAt, format: v => fmtInput(v) })
  const overlay = new Overlay($('#view'), engine, store, session)

  // ------------------------------------------------------------------ lasting messages in the engine's bell
  /**
   * Messages that must stay on view while their cause lasts (measurements not to scale, regions whose viewport
   * is gone, drawings missing in this browser, changes not saved) go to the engine's notification centre (the
   * bell on the drawing) as well as to the status bar, which shows them only for a moment. The centre belongs
   * to the open document, so they are posted again when another drawing opens. Kept by key; a message the
   * user closed comes back only when its text changes or another drawing opens.
   */
  const notices = new Map<string, EngineNotice>()
  function setNotice(key: string, n: Omit<EngineNotice, 'key'> | undefined) {
    const had = notices.get(key)
    if (!n) {
      if (!had) return
      notices.delete(key)
      engine.dismissNotification?.(key)
      return
    }
    const next: EngineNotice = { ...n, key }
    if (had && JSON.stringify(had) === JSON.stringify(next)) return
    notices.set(key, next)
    engine.notify?.(next)
  }
  function repostNotices() {
    for (const n of notices.values()) engine.notify?.(n)
  }
  /** Scale regions whose viewport is gone, per sheet message (`vpGone|drawing|sheet`): the message goes with them. */
  const goneRegions = new Map<string, string[]>()
  overlay.showRegions = readLs<boolean>(SHOW_REGIONS_KEY) !== false
  overlay.labels = labels
  /** Paper layouts fitted once after they were first shown (the engine's own initial view is off). */
  const fitted = new Set<string>()
  /** Grows when the app shows a definite place (zoom to a measurement, a kept view): a pending first fit is dropped. */
  let viewShown = 0
  const fitFirstTime = (layoutId: string) => {
    if (fitted.has(layoutId)) return
    fitted.add(layoutId)
    const at = viewShown
    // the view the sheet had last time (kept in this browser); "fit all" only for a sheet never shown
    const kept = keptSheetView(session.state.drawingId, layoutId)
    requestAnimationFrame(() => {
      if (at !== viewShown || !engine.isOpen || engine.activeLayoutId() !== layoutId) return
      if (kept && engine.setViewBox) engine.setViewBox(kept)
      else engine.zoomExtents()
    })
  }

  // The last view of each sheet, per project: a drawing reopened (another time, after the tab was
  // closed) shows what it showed, not a new "fit all" — which depends on what is loaded at that moment
  // (external references come after the drawing itself).
  const SHEET_VIEWS_MAX = 300
  let sheetViews: { projectId: string; views: Map<string, Box> } | undefined
  async function loadSheetViews(projectId: string): Promise<void> {
    if (sheetViews?.projectId === projectId) return
    const stored = await local.getMeta<[string, Box][]>(sheetViewsKey(projectId)).catch(() => undefined)
    const ok = (b: Box) => [b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite) && b.maxX > b.minX && b.maxY > b.minY
    sheetViews = { projectId, views: new Map(Array.isArray(stored) ? stored.filter(e => Array.isArray(e) && typeof e[0] === 'string' && e[1] && ok(e[1])) : []) }
  }
  function keptSheetView(drawingId: string | undefined, layoutId: string): Box | undefined {
    return drawingId && sheetViews?.projectId === store.project.id ? sheetViews.views.get(`${drawingId}|${layoutId}`) : undefined
  }
  let sheetViewTimer: ReturnType<typeof setTimeout> | undefined
  engine.on('viewChanged', () => {
    clearTimeout(sheetViewTimer)
    sheetViewTimer = setTimeout(() => {
      const s = session.state
      // only the current revision of a drawing that is open and shown, not while it is being opened
      if (openActive || !engine.isOpen || !engine.viewBox || !s.drawingId || !s.layoutId || s.viewingRevisionId) return
      if (engine.activeLayoutId() !== s.layoutId || sheetViews?.projectId !== store.project.id) return
      const b = engine.viewBox()
      if (![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite) || !(b.maxX > b.minX && b.maxY > b.minY)) return
      const key = `${s.drawingId}|${s.layoutId}`
      const views = sheetViews.views
      views.delete(key) // the latest last: the oldest go first when there are too many
      views.set(key, b)
      while (views.size > SHEET_VIEWS_MAX) views.delete(views.keys().next().value!)
      void local.setMeta(sheetViewsKey(sheetViews.projectId), [...views])
    }, 700)
  })
  engine.on('layoutChanged', () => {
    const drawingId = session.state.drawingId
    if (!drawingId) return
    const layoutId = engine.activeLayoutId()
    // keep only the selected lines that live on the sheet now shown
    const keep = session.state.selectedLineIds.filter(id => {
      const l = store.project.lines.find(x => x.id === id)
      return l?.drawingId === drawingId && l.layoutId === layoutId
    })
    session.set({ layoutId, selectedLineIds: keep })
    if (comparison) void followOverlay()
    const rvNow = session.state.revisionView
    const dNow = store.drawing(drawingId)
    if (dNow && session.state.showChanges && rvNow?.drawingId === drawingId && pageNotCompared(rvNow, layoutId)) void ensureRevisionView(dNow)
    // a PDF page asked for twice: the status bar may be stale
    renderSheetStatus()
    // each PDF page shown is a new document: apply its kept view again
    if (drawingKind(store.drawing(drawingId)?.name ?? '') !== 'cad') fitted.delete(layoutId)
    fitFirstTime(layoutId)
    syncViewportRegions(layoutId)
    renderLayers()
    void local.setMeta('lastSheet', { projectId: store.project.id, drawingId, layoutId })
  })
  engine.on('cursor', a => session.set({ cursor: a as { x: number; y: number } }))
  engine.on('busy', on => setBusy(on ? t('status.preparingSheet') : undefined))
  let fontsTimer: ReturnType<typeof setTimeout> | undefined
  const fontListeners = new Set<() => void>()
  engine.on('fontsChanged', () => {
    if (fontsTimer) clearTimeout(fontsTimer)
    fontsTimer = setTimeout(() => {
      applyFontReplacements()
      renderFontStatus()
      fontListeners.forEach(fn => fn())
    }, 150)
  })

  // ------------------------------------------------------------------ persistence
  /** One tab edits a project at a time; another one opening it only shows it (storage/projectLock.ts). */
  const lock = new ProjectLock({
    onEditable: id => void becomeEditable(id),
    onSaved: id => reloadShown(id),
    onHandover: async () => {
      await tools.stop()
      await saver.flush()
      setReadOnly(true)
      status(t('readOnly.handedOver'), 'warn')
    }
  })
  cmds.readOnly = () => store.readOnly
  cmds.noProject = () => !projectOpen
  const saver = autosaver(local, () => store.undoLog(), 400, {
    onError: e => {
      status(t('save.failed', { error: e.message }), 'error', undefined, 'storage')
      setNotice('save', { kind: 'error', title: t('notice.saveFailed'), message: t('save.failed', { error: e.message }) })
    },
    onRecovered: () => {
      status(t('save.recovered'))
      setNotice('save', undefined)
    },
    onSaved: p => lock.announceSaved(p.id, p.rev ?? 0)
  })
  // a project only shown here is never saved from here (the tab that edits it saves it)
  store.subscribe(p => {
    if (store.readOnly || !projectOpen) return
    saver.schedule(p)
    // the other tabs learn which state is the latest before it is saved (a tab taking over waits for it)
    lock.announceChanged(p.id, p.rev ?? 0)
  })
  // a change the store refuses (another tab edits the project, a locked status): said in the status bar, not thrown at the user
  const refusedReadOnly = (e: unknown) => {
    if (!(e instanceof RefusedError)) return false
    status(e.message, 'warn')
    return true
  }
  window.addEventListener('error', e => {
    if (refusedReadOnly(e.error)) e.preventDefault()
    // the browser's note that a resize was drawn on the next frame: harmless, not an error of the app
    else if (!e.error && /^ResizeObserver loop/.test(e.message ?? '')) return
    else logError('app', e.message || String(e.error), e.error)
  })
  window.addEventListener('unhandledrejection', e => {
    if (refusedReadOnly(e.reason)) e.preventDefault()
    else logError('app', (e.reason as Error)?.message ?? String(e.reason), e.reason)
  })

  /** This tab only shows the project (another tab edits it), or edits it again. */
  function setReadOnly(v: boolean, render = true) {
    store.readOnly = v
    if (v) saver.drop()
    renderReadOnlyBanner()
    if (render) {
      if (v) void tools.stop()
      renderAll()
    }
  }

  function renderReadOnlyBanner() {
    const el = $('#roBanner')
    el.hidden = !store.readOnly
    if (!store.readOnly) return replace(el)
    replace(
      el,
      icon('lock', 'ico sm'),
      h('span', null, t('readOnly.banner')),
      lock.supported
        ? h(
            'button',
            {
              type: 'button',
              class: 'btn small primary',
              onclick: () => {
                lock.requestHandover()
                status(t('readOnly.asked'))
              }
            },
            t('readOnly.editHere')
          )
        : null
    )
  }

  /**
   * The lock of the project shown here is granted: load what the other tab saved last and edit. A tab closed
   * right after a change may still be writing it: the state of the latest change it announced is waited for
   * (a few seconds); found older, the user is told that its last change may be lost.
   */
  async function becomeEditable(id: string) {
    if (store.project.id !== id) return
    const want = lock.lastAnnounced
    const until = performance.now() + TAKEOVER_WAIT_MS
    let loaded: Awaited<ReturnType<typeof local.loadProject>>
    for (;;) {
      try {
        loaded = await local.loadProject(id)
      } catch (e) {
        console.error(e)
        loaded = undefined
      }
      if (store.project.id !== id) return
      if (!loaded || (loaded.project.rev ?? 0) >= want || performance.now() >= until) break
      await new Promise(r => setTimeout(r, 200))
    }
    if (loaded) store.load(loaded.project, loaded.undo)
    setReadOnly(false)
    if (loaded && (loaded.project.rev ?? 0) < want) status(t('readOnly.lastChangeMissing'), 'warn')
    else status(t('readOnly.nowEditable'))
  }

  /** The tab editing the project shown here saved it: show the saved state (a burst of saves loads once). */
  let reloadTimer: ReturnType<typeof setTimeout> | undefined
  function reloadShown(id: string) {
    if (reloadTimer) clearTimeout(reloadTimer)
    reloadTimer = setTimeout(async () => {
      reloadTimer = undefined
      if (!store.readOnly || store.project.id !== id) return
      try {
        const p = await local.loadProject(id)
        if (p && store.readOnly && store.project.id === id) store.load(p.project)
      } catch (e) {
        console.error(e)
      }
    }, 150)
  }
  // the last change before the tab is closed, hidden or frozen (pagehide also fires on mobile and bfcache)
  window.addEventListener('pagehide', () => void saver.flush())
  window.addEventListener('beforeunload', () => void saver.flush())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void saver.flush()
  })

  const lastId = await local.getMeta<string>('lastProjectId')
  let loadError: string | undefined
  let last: Awaited<ReturnType<typeof local.loadProject>>
  if (lastId)
    try {
      last = await local.loadProject(lastId)
    } catch (e) {
      // the stored project stays as it is; the user picks what to open (nothing is overwritten)
      loadError = (e as Error).message
      console.error(e)
    }
  if (last) {
    const state = await lock.open(last.project.id)
    store.readOnly = state === 'view'
    store.load(last.project, state === 'edit' ? last.undo : undefined)
    setReadOnly(state === 'view', false)
  } else projectOpen = false

  // ------------------------------------------------------------------ tree expand / collapse (per viewer)
  const treeKey = () => `quantlibre.tree.${store.project.id}`
  let collapsed = loadCollapsed()
  function loadCollapsed(): { drawing: Set<string>; group: Set<string> } {
    const raw = readLs<{ drawing?: string[]; group?: string[] }>(treeKey())
    return { drawing: new Set(raw?.drawing ?? []), group: new Set(raw?.group ?? []) }
  }
  function toggleCollapsed(tree: FolderTree, id: string, value?: boolean) {
    const s = collapsed[tree]
    const v = value ?? !s.has(id)
    if (v) s.add(id)
    else s.delete(id)
    writeLs(treeKey(), { drawing: [...collapsed.drawing], group: [...collapsed.group] })
    if (tree === 'drawing') renderDrawings()
    else renderGroups()
  }
  function setAllCollapsed(tree: FolderTree, value: boolean) {
    const ids = store.folders(tree).map(f => f.id)
    collapsed[tree] = new Set(value ? [...ids, ...(tree === 'drawing' ? [XREF_FOLDER] : [])] : [])
    writeLs(treeKey(), { drawing: [...collapsed.drawing], group: [...collapsed.group] })
    if (tree === 'drawing') renderDrawings()
    else renderGroups()
  }
  /** Show a folder's content: expand it and all its parents. */
  function reveal(tree: FolderTree, folderId: string | undefined) {
    let id = folderId
    let changed = false
    while (id) {
      if (collapsed[tree].delete(id)) changed = true
      id = store.folder(tree, id)?.parentId
    }
    if (changed) writeLs(treeKey(), { drawing: [...collapsed.drawing], group: [...collapsed.group] })
  }

  // ------------------------------------------------------------------ layout
  function setLayout(patch: Partial<LayoutSizes>, replaceAll = false) {
    layout = replaceAll ? { ...(patch as LayoutSizes) } : { ...layout, ...patch }
    applyLayout(shell, layout)
    saveLayout(layout)
    cmds.refresh()
  }
  function installSplitters() {
    const left = $('#left')
    const bottom = $('#bottom')
    left.append(
      splitter({
        axis: 'x',
        label: t('layout.resizeLeft'),
        get: () => layout.left,
        set: v => {
          layout.left = clampLayout('left', v)
          applyLayout(shell, layout)
        },
        done: () => saveLayout(layout),
        reset: () => {
          layout.left = DEFAULT_LAYOUT.left
          applyLayout(shell, layout)
        }
      })
    )
    bottom.prepend(
      splitter({
        axis: 'y',
        label: t('layout.resizeBottom'),
        invert: true,
        get: () => layout.bottom,
        set: v => {
          layout.bottom = clampLayout('bottom', Math.min(v, shell.clientHeight - 260))
          applyLayout(shell, layout)
        },
        done: () => saveLayout(layout),
        reset: () => {
          layout.bottom = DEFAULT_LAYOUT.bottom
          applyLayout(shell, layout)
        }
      })
    )
    const detailsSplit = splitter({
        axis: 'x',
        label: t('layout.resizeDetails'),
        invert: true,
        get: () => layout.details,
        set: v => {
          layout.details = clampLayout('details', v)
          applyLayout(shell, layout)
        },
        done: () => saveLayout(layout),
        reset: () => {
          layout.details = DEFAULT_LAYOUT.details
          applyLayout(shell, layout)
        }
      })
    // outside the scrolling details pane: at its left edge inside the bottom panel
    detailsSplit.classList.add('details-split')
    bottom.append(detailsSplit)
    $('#groupPane').prepend(
      splitter({
        axis: 'y',
        label: t('layout.resizeTrees'),
        range: () => left.clientHeight,
        get: () => layout.split,
        set: v => {
          layout.split = clampLayout('split', v)
          applyLayout(shell, layout)
        },
        done: () => saveLayout(layout),
        reset: () => {
          layout.split = DEFAULT_LAYOUT.split
          applyLayout(shell, layout)
        }
      })
    )
  }

  // ------------------------------------------------------------------ actions
  /** The drawing being opened now; a drawing requested meanwhile (only the latest request is kept). */
  const opens = new OpenQueue<{ data: ArrayBuffer; name: string }>(
    r => openNow(r.id, r.layoutId, r.interactive, r.override),
    // a request for the drawing being opened: only its sheet, once it is open
    r => (r.layoutId && session.state.drawingId === r.id && engine.activeLayoutId() !== r.layoutId ? showSheet(r.layoutId) : undefined),
    // the open in progress may be binding references: it stops at once instead of after them
    () => engine.interruptWaits()
  )

  /**
   * Open a drawing (or just switch its sheet when it is open). Never opens a drawing twice: a request
   * for the drawing being opened waits for it; a request for another one runs after it, and of several
   * such requests only the latest is opened. `interactive` — opened by a click: the browser may ask
   * for folder access.
   */
  function openDrawing(id: string, layoutId?: string, interactive = true, override?: { data: ArrayBuffer; name: string }): Promise<void> {
    // an older revision is shown: opening the drawing goes back to its current revision
    if (session.state.viewingRevisionId && session.state.drawingId === id && !opens.busy) {
      session.set({ viewingRevisionId: undefined, drawingId: undefined, layoutId: undefined })
      renderRevisionBanner()
    }
    // the user opens a drawing to look at it: leave the workbook
    if (interactive && mainView === 'workbook') showMainView('drawing')
    return opens.request({ id, layoutId, interactive, override })
  }

  /** Show a sheet of the open drawing; a PDF page that cannot be shown is reported (the sheet before stays). */
  async function showSheet(layoutId: string): Promise<void> {
    try {
      await engine.setActiveLayout(layoutId)
    } catch (e) {
      const text = errorText(e)
      status(text.charAt(0).toLocaleUpperCase() + text.slice(1), 'error', undefined, 'drawing')
    }
  }

  /** The file the engine shows for the current drawing (its current revision; not an older one being viewed). */
  let shownFileId: string | undefined

  async function openNow(id: string, layoutId: string | undefined, interactive: boolean, override?: { data: ArrayBuffer; name: string }) {
    const d = store.drawing(id)
    if (!d) return
    const projectId = store.project.id
    shownFileId = undefined
    if (session.state.drawingId === id && engine.isOpen && !override) {
      if (layoutId) await showSheet(layoutId)
      return
    }
    await tools.stop()
    // read first: folder access may be asked for, which needs the click that is still being handled
    const src = override ? { data: override.data, revision: false } : await readDrawingData(d, interactive)
    if (!src) {
      return
    }
    await loadSheetViews(projectId)
    openActive = true
    progress.open(t('status.opening', { name: drawingTitle(d) }))
    const t0 = performance.now()
    try {
      const res = await engine.open(override?.name ?? d.name, src.data, p => progress.update(p), xrefSource, layoutId)
      // the project was switched or the drawing deleted while it was opening: it is not shown
      if (store.project.id !== projectId || !store.drawing(id)) return
      fitted.clear()
      if (!override) {
        shownFileId = d.fileId
        store.applyDrawingZones(id)
      }
      if (!override) store.setDrawingUnits(id, res.insUnits)
      session.set({ drawingId: id, layoutId: res.activeLayoutId, selectedLineIds: [], ...(override ? {} : { viewingRevisionId: undefined }) })
      if (!override) renderRevisionBanner()
      if (res.pagesLeftOut) status(t('status.pdfPagesCut', { n: res.pagesLeftOut, max: res.layouts.length }), 'warn')
      if (layoutId && layoutId !== res.activeLayoutId) await showSheet(layoutId)
      else {
        fitFirstTime(res.activeLayoutId)
        if (!override) syncViewportRegions(res.activeLayoutId)
      }
      void local.setMeta('lastSheet', { projectId: store.project.id, drawingId: id, layoutId: layoutId ?? res.activeLayoutId })
      status(t('status.opened', { name: drawingTitle(d), s: fmt((performance.now() - t0) / 1000, 2), units: insUnitsName(res.insUnits) }))
      repostNotices()
      if (!isKnownInsUnits(res.insUnits)) status(t('status.unknownUnits', { code: res.insUnits }), 'warn')
      missingXrefs = []
      if (res.unloadedXrefs?.length) status(t('xref.unloaded', { names: res.unloadedXrefs.join(', ') }))
      await resolveXrefs(res.missingXrefs)
      void prepareFonts()
      setNav(navMode)
      renderLayers()
    } catch (e) {
      // the drawing shown before was closed for this one: nothing is shown now
      if (!engine.isOpen && store.project.id === projectId) session.set({ drawingId: undefined, layoutId: undefined, selectedLineIds: [] })
      status(t('status.openFailed', { name: d.name, error: errorText(e) }), 'error', undefined, 'drawing')
    } finally {
      openActive = false
      progress.hide()
    }
  }

  /** A drawing is being opened: other busy messages go under its stages instead of replacing them. */
  let openActive = false
  function setBusy(msg: string | undefined) {
    if (msg) progress.busy(msg)
    else if (openActive) progress.busy('')
    else progress.hide()
  }

  // ------------------------------------------------------------------ drawing files (kept in this browser)
  /**
   * Bytes of a drawing from this browser. Drawings of projects linked to a folder before (relPath)
   * are found like any other missing file: "Find in folder…" copies them into the browser.
   */
  async function readDrawingData(d: DrawingRef, _interactive: boolean): Promise<{ data: ArrayBuffer; revision: boolean } | undefined | null> {
    const file = d.fileId ? await local.getFile(d.fileId) : undefined
    if (!file) status(t('status.fileMissing', { name: drawingTitle(d) }), 'error', undefined, 'drawing')
    return file ? { data: file.data, revision: false } : undefined
  }

  // ------------------------------------------------------------------ project package (.quantlibre)
  /** The project with the files of all its drawings (every revision) in one file. */
  /** What goes into a package besides the project: no drawings, the current files, or every revision. */
  type PackageContent = 'none' | 'current' | 'all'

  function packageFiles(p: Project, what: PackageContent): Map<string, { name: string; size: number }> {
    const ids = new Map<string, { name: string; size: number }>()
    if (what === 'none') return ids
    for (const d of p.drawings) {
      const list = what === 'all' ? store.revisionsOf(d) : [store.currentRevision(d)]
      for (const r of list) if (r.fileId) ids.set(r.fileId, { name: r.name, size: r.size })
    }
    return ids
  }

  async function exportPackage() {
    const p = store.project as Project
    const mb = (what: PackageContent) => fmt([...packageFiles(p, what).values()].reduce((a, f) => a + f.size, 0) / 1048576, 1)
    const hasOld = p.drawings.some(d => store.revisionsOf(d).length > 1)
    const saved = readLs<PackageContent>('quantlibre.packageContent')
    let what: PackageContent = saved === 'none' || saved === 'all' ? saved : 'current'
    if (what === 'all' && !hasOld) what = 'current'
    const option = (v: PackageContent, label: string, tip: string, size?: string) => {
      const r = h('input', { type: 'radio', name: 'pkgwhat', value: v, checked: what === v })
      r.addEventListener('change', () => (what = v))
      return h(
        'label',
        { class: 'pd-check described pkg-opt' },
        r,
        h('span', null, h('span', { class: 'pkg-opt-head' }, h('span', null, label), size ? h('span', { class: 'muted' }, t('pkg.dlg.size', { mb: size })) : null), h('span', { class: 'pd-check-note' }, tip))
      )
    }
    const ok = await new Promise<boolean>(resolve => {
      const dlg = modal(
        t('pkg.dlg.title'),
        [
          h('div', { class: 'pd-wide' }, h('p', { class: 'pd-note' }, t('pkg.dlg.intro'))),
          h(
            'section',
            { class: 'pd-sec pd-wide' },
            h('h4', null, t('pkg.dlg.drawings')),
            option('none', t('pkg.dlg.none'), t('pkg.dlg.none.tip')),
            option('current', t('pkg.dlg.current'), t('pkg.dlg.current.tip'), mb('current')),
            hasOld ? option('all', t('pkg.dlg.all'), t('pkg.dlg.all.tip'), mb('all')) : null
          )
        ],
        r => resolve(r),
        t('pkg.cmd.export')
      )
      dlg.classList.add('print-dialog', 'report-dialog', 'pkg-dialog')
      dlg.showModal()
    })
    if (!ok) return
    writeLs('quantlibre.packageContent', what)
    const ids = packageFiles(p, what)
    setBusy(t('pkg.building'))
    try {
      const files: { sha256: string; name: string; data: Uint8Array; kind?: 'drawing' | 'boq' | 'print' }[] = []
      const missing: string[] = []
      for (const [id, { name }] of ids) {
        const f = await local.getFile(id)
        if (f) files.push({ sha256: id, name, data: new Uint8Array(f.data) })
        else missing.push(name)
      }
      // BOQ templates always go along (small, and filled from this project)
      for (const b of p.boqs ?? []) {
        const f = await local.getFile(b.fileId)
        if (f) files.push({ sha256: b.fileId, name: b.name, data: new Uint8Array(f.data), kind: 'boq' })
        else missing.push(b.name)
      }
      // and the logos and blanks of the print templates
      for (const tf of (p.printTemplates ?? []).flatMap(templateFiles)) {
        if (files.some(x => x.sha256 === tf.fileId)) continue
        const f = await local.getFile(tf.fileId)
        if (f) files.push({ sha256: tf.fileId, name: tf.name, data: new Uint8Array(f.data), kind: 'print' })
        else missing.push(tf.name)
      }
      const zip = buildPackage(projectToJson(p), files, quantitiesJson(p, `QuantLibre ${APP_VERSION}`))
      download(`${safeFileName(projectName(p))}${PACKAGE_EXT}`, new Blob([zip as Uint8Array<ArrayBuffer>], { type: 'application/zip' }))
      status(missing.length ? t('pkg.exportedMissing', { n: files.length, names: missing.join(', ') }) : t('pkg.exported', { n: files.length, mb: fmt(zip.byteLength / 1048576, 1) }), missing.length ? 'warn' : 'info', undefined, missing.length ? 'export' : undefined)
    } finally {
      setBusy(undefined)
    }
  }

  function pickPackage() {
    const inp = h('input', { type: 'file', accept: `${PACKAGE_EXT},.zip`, class: 'offscreen' })
    document.body.append(inp)
    inp.addEventListener('change', () => {
      const f = inp.files?.[0]
      inp.remove()
      if (f) void importPackage(f)
    })
    inp.click()
  }

  /** The demo project shipped with the application: a package served next to it, opened like any other. */
  async function openDemo() {
    setBusy(t('demo.loading'))
    let file: File
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}demo/${DEMO_PACKAGE}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      file = new File([await res.blob()], DEMO_PACKAGE)
    } catch (e) {
      return status(t('demo.failed', { error: (e as Error).message }), 'error', undefined, 'import')
    } finally {
      setBusy(undefined)
    }
    // show a drawing at once, not the empty view
    if (await importPackage(file)) {
      const d = store.project.drawings.find(x => x.role !== 'xref')
      if (d) await openDrawing(d.id)
    }
  }

  /** Open a package: its drawings go into this browser (checked by hash), then the project opens. */
  async function importPackage(file: File): Promise<boolean> {
    setBusy(t('pkg.reading', { name: file.name }))
    try {
      if (file.size > 4 * 1024 * 1048576) throw new Error(t('pkg.tooBig'))
      const pkg = await readPackage(new Uint8Array(await file.arrayBuffer()))
      const p = projectFromJson(pkg.projectJson)
      if (await lock.lockedElsewhere(p.id)) {
        status(t('readOnly.replaceLocked', { name: projectName(p) }), 'error')
        return false
      }
      const existing = await local.loadProject(p.id)
      setBusy(undefined)
      if (existing && !(await confirmDlg(t('pkg.replace'), t('pkg.replace.text', { name: projectName(existing.project) }), t('pkg.replace.ok')))) return false
      setBusy(t('pkg.reading', { name: file.name }))
      for (const f of pkg.files) await local.putFile(f.name, f.data.slice().buffer)
      if (!(await switchProject(p))) return false
      status(t('pkg.opened', { name: projectName(p), n: pkg.files.length }))
      return true
    } catch (e) {
      status(t('status.importFailed', { error: (e as Error).message }), 'error', undefined, 'import')
      return false
    } finally {
      setBusy(undefined)
    }
  }

  // ------------------------------------------------------------------ external references
  let missingXrefs: XrefRef[] = []
  let xrefBannerHidden = false
  const baseName = (p: string) => p.split(/[\\/]/).pop()!.replace(/\.(dwg|dxf)$/i, '')

  /**
   * The file of a reference (also a nested one) among the drawings of the project. A drawing without its stored
   * file is reported when `loud` (not while the engine reads ahead during an open).
   */
  async function xrefFileOf(name: string, path: string, loud = false) {
    const d = store.drawingByBaseName(name) ?? (path ? store.drawingByBaseName(baseName(path)) : undefined)
    const file = d?.fileId ? await local.getFile(d.fileId) : undefined
    if (d && !file && loud) status(t('status.fileMissing', { name: drawingTitle(d) }), 'error', undefined, 'drawing')
    return d && file ? { d, data: file.data } : undefined
  }
  const xrefSourceOf =
    (loud: boolean): XrefFileSource =>
    async (name, path) => {
      const f = await xrefFileOf(name, path, loud)
      return f ? { fileName: f.d.name, data: f.data } : undefined
    }
  const xrefSource = xrefSourceOf(false)

  /** Load the files of external references from the project; remember the ones still missing. */
  async function resolveXrefs(list: XrefRef[]) {
    const missing: XrefRef[] = []
    let loaded = 0
    let k = 0
    const nested = xrefSourceOf(true)
    let nestedLoaded = 0
    const tooDeep: string[] = []
    for (const x of list) {
      // another drawing was asked for: the rest is not bound
      if (opens.superseded) return
      k++
      const f = await xrefFileOf(x.name, x.path, true)
      if (opens.superseded) return
      if (!f) {
        missing.push(x)
        continue
      }
      setBusy(t('progress.xref', { k, n: list.length, name: x.name }))
      try {
        const res = await engine.attachXref(x.name, f.d.name, f.data, nested)
        loaded++
        nestedLoaded += res.nestedLoaded?.length ?? 0
        // references inside it whose file is not here: asked for like the others
        for (const m of res.nestedMissing ?? []) if (!missing.some(y => y.name.toLowerCase() === m.name.toLowerCase())) missing.push(m)
        // nested deeper than the engine follows: said apart — they are not missing
        for (const n of res.nestedTooDeep ?? []) if (!tooDeep.includes(n)) tooDeep.push(n)
      } catch (e) {
        status(t('xref.failed', { name: x.name, error: errorText(e) }), 'warn')
        missing.push(x)
      }
    }
    setBusy(undefined)
    if (opens.superseded) return
    missingXrefs = missing
    xrefBannerHidden = false
    renderXrefBanner()
    noteSolids()
    const deep = tooDeep.length ? t('xref.nestedTooDeep', { n: tooDeep.length, names: tooDeep.slice(0, 5).join(', ') + (tooDeep.length > 5 ? ', …' : '') }) : ''
    if (loaded) status(t('xref.loaded', { n: loaded }) + (nestedLoaded ? t('xref.nestedLoaded', { n: nestedLoaded }) : '') + deep, deep ? 'warn' : 'info')
  }

  /**
   * 3D solids and regions (ACIS bodies) that the engine draws only as a box, or not at all: said in the
   * notification centre, since snapping and measuring on them would give wrong values.
   */
  function noteSolids() {
    const st = engine.isOpen ? engine.solidStats?.() : undefined
    if (!st || (!st.approximate && !st.missing)) return engine.dismissNotification?.('solids')
    const parts = [st.approximate ? t('solids.approximate', { n: st.approximate }) : '', st.missing ? t('solids.missing', { n: st.missing }) : ''].filter(Boolean)
    engine.notify?.({ key: 'solids', kind: 'warning', title: t('solids.noticeTitle', { n: st.approximate + st.missing }), message: t('solids.noticeText', { list: parts.join('; '), total: st.total }) })
  }

  /**
   * Store files of external references and load the ones the open drawing is waiting for.
   * A file already in the project is not added again; new ones go into the sub-folder "xref" of the
   * folder of the drawing that refers to them.
   */
  async function addXrefFiles(files: File[]) {
    const host = store.drawing(session.state.drawingId)
    const have = await local.fileIds()
    const fresh: Omit<DrawingRef, 'id' | 'addedAt'>[] = []
    for (const f of files) {
      if (!XREF_ACCEPT.some(ext => f.name.toLowerCase().endsWith(ext)) || f.size > MAX_FILE_MB * 1048576) continue
      setBusy(t('status.saving', { name: f.name }))
      try {
        const data = await f.arrayBuffer()
        const rec = await local.putFile(f.name, data)
        const same = store.drawingByFileId(rec.id)
        // the project knows this file (or a drawing of this name whose file is not in this browser)
        const known = same ?? store.drawingsByName(f.name).find(d => !have.has(d.fileId))
        if (known) {
          if (!have.has(known.fileId) || known.relPath) adoptFile(known, rec, f.name)
          continue
        }
        if (!fresh.some(x => x.fileId === rec.id)) fresh.push({ name: f.name, fileId: rec.id, size: rec.size, role: 'xref' })
      } finally {
        setBusy(undefined)
      }
    }
    if (fresh.length) {
      const [first] = store.addDrawings(fresh, { folderId: host?.folderId, subfolder: XREF_SUBFOLDER })
      reveal('drawing', first?.folderId)
    }
    await checkMissing()
    if (engine.isOpen && missingXrefs.length) await resolveXrefs(missingXrefs)
  }

  /** Pick the folder of the drawing set (any browser); the referenced files are found by name, in sub-folders too. */
  async function xrefsFromFolder() {
    const all = await pickFolderFiles()
    if (!all) return
    const wanted = new Map(missingXrefs.map(x => [x.name.toLowerCase(), x]))
    const found: File[] = []
    for (const f of all) {
      const key = baseName(f.name).toLowerCase()
      if (wanted.has(key) && XREF_ACCEPT.some(ext => f.name.toLowerCase().endsWith(ext))) {
        found.push(f)
        wanted.delete(key)
      }
    }
    if (wanted.size) status(t('xref.notFound', { names: [...wanted.values()].map(x => x.name).join(', ') }), 'warn')
    if (found.length) await addXrefFiles(found)
  }

  // ------------------------------------------------------------------ drawings of the project missing in this browser
  async function checkMissing() {
    const have = await local.fileIds()
    missingDrawings = store.project.drawings.filter(d => !have.has(d.fileId))
    const n = missingDrawings.length
    const names = missingDrawings.slice(0, 8).map(drawingTitle).join(', ') + (n > 8 ? '…' : '')
    setNotice('missing', n ? { kind: 'warning', title: t('notice.missing', { n }), message: `${t('missing.banner', { n, names })} ${t('notice.missingHow')}` } : undefined)
    renderMissingBanner()
    cmds.refresh()
  }

  function renderMissingBanner() {
    const el = $('#missingBanner')
    if (!missingDrawings.length || missingBannerHidden) {
      el.hidden = true
      return
    }
    el.hidden = false
    const names = missingDrawings.slice(0, 4).map(drawingTitle).join(', ') + (missingDrawings.length > 4 ? '…' : '')
    replace(
      el,
      icon('drawing', 'ico sm'),
      h('span', { class: 'msg', title: missingDrawings.map(drawingTitle).join('\n') }, t('missing.banner', { n: missingDrawings.length, names })),
      h('button', { class: 'btn small primary', onclick: () => void findMissingInFolder() }, icon('search', 'ico xs white'), t('missing.find')),
      h('button', { class: 'btn small', onclick: () => fileInput.click() }, t('missing.addFiles')),
      h('button', { class: 'iconbtn', 'aria-label': t('xref.dismiss'), dataset: { tip: t('xref.dismiss') }, onclick: () => { missingBannerHidden = true; renderMissingBanner() } }, icon('close', 'ico xs'))
    )
  }

  /**
   * Pick a folder (any browser) and find the missing drawings in it by file name, sub-folders included.
   * The same content is attached at once; a file of the same name with other content is offered as a
   * new version of the drawing (measurements are kept and should be checked).
   */
  async function findMissingInFolder() {
    const list = [...missingDrawings]
    if (!list.length) return
    const all = await pickFolderFiles()
    if (!all) return
    const byName = new Map<string, File[]>()
    for (const f of all) {
      if (!ACCEPT.some(ext => f.name.toLowerCase().endsWith(ext))) continue
      const k = f.name.toLowerCase()
      byName.set(k, [...(byName.get(k) ?? []), f])
    }
    let found = 0
    const other: { drawing: DrawingRef; file: File }[] = []
    const notFound: string[] = []
    for (const d of list) {
      const files = byName.get(d.name.toLowerCase()) ?? []
      if (!files.length) {
        notFound.push(drawingTitle(d))
        continue
      }
      setBusy(t('status.reading', { name: d.name }))
      try {
        let match: { data: ArrayBuffer; sha: string } | undefined
        for (const f of files) {
          if (f.size > MAX_FILE_MB * 1048576) continue
          const data = await f.arrayBuffer()
          const sha = await sha256Hex(data)
          if (sha === d.fileId || !d.fileId) {
            match = { data, sha }
            break
          }
        }
        if (match) {
          const rec = await local.putFile(d.name, match.data)
          store.attachCopy(d.id, rec.id, rec.size)
          found++
        } else other.push({ drawing: d, file: files[0] })
      } finally {
        setBusy(undefined)
      }
    }
    let revised = 0
    if (other.length || notFound.length) {
      const pick = (await otherVersionDialog(other, notFound)) ?? []
      for (const i of pick) {
        const { drawing, file } = other[i]
        const rec = await local.putFile(file.name, await file.arrayBuffer())
        if (adoptFile(drawing, rec, file.name) === 'revision') revised++
      }
    }
    await checkMissing()
    status(found + revised ? t('missing.found', { n: found + revised }) : t('missing.none'), found + revised ? 'info' : 'warn')
    if (revised) status(t('missing.revised', { n: revised }), 'warn')
    if (engine.isOpen && missingXrefs.length) await resolveXrefs(missingXrefs)
  }

  /**
   * A file found for a drawing whose own file is not in this browser: the same content is attached;
   * another content becomes a new revision (not compared — the previous file is not here), and every
   * measurement of the drawing waits for acceptance.
   */
  function adoptFile(d: DrawingRef, rec: { id: string; size: number }, name: string): 'same' | 'revision' {
    if (store.attachCopy(d.id, rec.id, rec.size)) return 'same'
    store.addRevision(d.id, { fileId: rec.id, name, size: rec.size }, { label: nextRevisionLabel(store.revisionsOf(d).map(r => r.label)), note: t('rev.noteFound') })
    return 'revision'
  }

  function renderXrefBanner() {
    const el = $('#xrefBanner')
    if (!missingXrefs.length || xrefBannerHidden || !engine.isOpen) {
      el.hidden = true
      return
    }
    el.hidden = false
    replace(
      el,
      icon('layers', 'ico sm'),
      h('span', { class: 'msg' }, t('xref.missing', { n: missingXrefs.length, names: missingXrefs.map(x => x.name).join(', ') })),
      h('button', { class: 'btn small primary', onclick: () => void xrefsFromFolder() }, t('xref.chooseFolder')),
      h('button', { class: 'btn small', onclick: () => xrefInput.click() }, t('xref.addFiles')),
      h('button', { class: 'iconbtn', 'aria-label': t('xref.dismiss'), dataset: { tip: t('xref.dismiss') }, onclick: () => { xrefBannerHidden = true; renderXrefBanner() } }, icon('close', 'ico xs'))
    )
  }

  // ------------------------------------------------------------------ fonts
  /** After opening: load the drawing's fonts that exist, then replace the missing ones. */
  async function prepareFonts() {
    if (!engine.fonts) return
    await engine.prepareFonts?.()
    fontNames = new Set(((await engine.fontCatalog?.()) ?? []).map(c => c.name))
    applyFontReplacements()
    renderFontStatus()
  }

  const FONT_NOTICE_MAX = 8

  function applyFontReplacements() {
    if (!engine.isOpen || !engine.fonts || !engine.setFontReplacements) return
    const map = replacementMap(engine.fonts(), fontNames, fontCfg, replacedFonts)
    const key = JSON.stringify(map)
    if (key === appliedFontMap) return
    appliedFontMap = key
    engine.setFontReplacements(map)
  }

  function renderFontStatus() {
    const b = $('#sFonts')
    const fonts = engine.isOpen && engine.fonts ? engine.fonts() : []
    b.hidden = !open() || !fonts.length
    const missing = fonts.filter(f => f.status === 'missing').length
    b.textContent = missing ? t('fonts.status.missing', { n: missing }) : t('fonts.status.ok', { n: fonts.length })
    b.classList.toggle('warnbtn', missing > 0)
    syncFontNotice(open() ? fonts : [])
  }

  /**
   * One message in the engine's bell for all missing fonts of the open drawing (the engine's own message per
   * font and spelling is hidden). It is replaced when the list changes and goes when nothing is missing.
   */
  function syncFontNotice(fonts: readonly CadFont[]) {
    if (!engine.notify) return
    // by name: the text must not change while nothing changes (the engine's use counts grow with redraws,
    // and a changed text brings back a message the user has closed)
    const missing = fonts.filter(f => f.status === 'missing').sort((a, b) => a.name.localeCompare(b.name))
    if (!missing.length) return void engine.dismissNotification?.('fonts')
    const shown = missing.slice(0, FONT_NOTICE_MAX).map(f => t('fonts.noticeItem', { name: f.name, replacement: f.replacement ?? t('fonts.engineFallback') }))
    if (missing.length > FONT_NOTICE_MAX) shown.push(t('fonts.noticeMore', { n: missing.length - FONT_NOTICE_MAX }))
    engine.notify({
      key: 'fonts',
      kind: 'warning',
      title: t('fonts.noticeTitle', { n: missing.length }),
      message: t('fonts.noticeText', { list: shown.join(', ') }),
      actions: [{ label: t('fonts.noticeOpen'), run: () => openFonts(), primary: true }]
    })
  }

  function openFonts() {
    fontsDialog(
      {
        engine,
        settings: () => fontCfg,
        update: s => {
          fontCfg = s
          saveFontSettings(s)
          replacedFonts = new Map()
          applyFontReplacements()
        },
        status,
        onFontsChanged: fn => {
          fontListeners.add(fn)
          return () => fontListeners.delete(fn)
        },
        startedSource: startedFontSource
      },
      (() => {
        const d = store.drawing(session.state.drawingId)
        return d ? drawingTitle(d) : undefined
      })()
    )
  }

  // ------------------------------------------------------------------ layers panel
  function setLayersOpen(v: boolean) {
    layersOpen = v
    renderLayers()
    cmds.refresh()
    if (v) $<HTMLInputElement>('#layerSearch').focus()
  }
  function renderLayers() {
    const panel = $('#layersPanel')
    panel.hidden = !layersOpen
    if (!layersOpen) return
    const list = $('#layerList')
    if (!engine.isOpen) {
      replace(list, h('div', { class: 'empty' }, t('layers.empty')))
      $('#layerCount').textContent = ''
      return
    }
    const q = $<HTMLInputElement>('#layerSearch').value.trim().toLowerCase()
    const all = engine.layers()
    const shown = all.filter(l => !q || l.name.toLowerCase().includes(q))
    // the file's own layer tree (a PDF), when nothing is searched: its branches first, the other layers after
    const tree = q ? [] : (engine.layerTree?.() ?? [])
    const byName = new Map(all.map(l => [l.name, l]))
    /** "Only this layer": these layers shown, all others hidden. */
    const onlyButton = (names: ReadonlySet<string>) =>
      h(
        'button',
        {
          type: 'button',
          class: 'iconbtn xs only',
          'aria-label': t('layers.only'),
          dataset: { tip: t('layers.only') },
          onclick: (e: Event) => {
            e.preventDefault()
            for (const x of engine.layers()) if (x.visible !== names.has(x.name)) engine.setLayerVisible(x.name, names.has(x.name))
            renderLayers()
          }
        },
        icon('layerIsolate', 'ico xs')
      )
    const inTree = new Set<string>()
    const treeRows: HTMLElement[] = []
    const under = (n: CadLayerNode): CadLayer[] => [...(n.layer && byName.has(n.layer) ? [byName.get(n.layer)!] : []), ...n.children.flatMap(under)]
    const walk = (nodes: readonly CadLayerNode[], depth: number) => {
      for (const n of nodes) {
        const layers = under(n)
        if (!layers.length) continue
        const own = n.layer ? byName.get(n.layer) : undefined
        if (own) inTree.add(own.name)
        const on = layers.some(l => l.visible)
        const cb = h('input', { type: 'checkbox', checked: on })
        cb.addEventListener('change', () => {
          for (const l of layers) if (l.visible !== cb.checked) engine.setLayerVisible(l.name, cb.checked)
          renderLayers()
        })
        const name = own?.name ?? n.label ?? ''
        treeRows.push(
          h(
            'label',
            { class: 'layer' + (on ? '' : ' off') + (own ? '' : ' branch'), title: name, style: { paddingLeft: `${8 + depth * 16}px` } },
            cb,
            h('span', { class: 'swatch', style: { background: own?.color ?? 'transparent' } }),
            h('span', { class: 'name' }, name),
            onlyButton(new Set(layers.map(l => l.name)))
          )
        )
        walk(n.children, depth + 1)
      }
    }
    walk(tree, 0)
    replace(
      list,
      ...treeRows,
      ...shown.filter(l => !inTree.has(l.name)).map(l => {
        const cb = h('input', { type: 'checkbox', checked: l.visible })
        cb.addEventListener('change', () => {
          engine.setLayerVisible(l.name, cb.checked)
          renderLayers()
        })
        return h('label', { class: 'layer' + (l.visible ? '' : ' off'), title: l.name }, cb, h('span', { class: 'swatch', style: { background: l.color ?? 'transparent' } }), h('span', { class: 'name' }, l.name), onlyButton(new Set([l.name])))
      })
    )
    $('#layerCount').textContent = t('layers.count', { shown: all.filter(l => l.visible).length, n: all.length })
  }
  function layersBulk(fn: (visible: boolean) => boolean) {
    if (!engine.isOpen) return
    const q = layersOpen ? $<HTMLInputElement>('#layerSearch').value.trim().toLowerCase() : ''
    for (const l of engine.layers())
      if (!q || l.name.toLowerCase().includes(q)) {
        const v = fn(l.visible)
        if (v !== l.visible) engine.setLayerVisible(l.name, v)
      }
    renderLayers()
  }

  // ------------------------------------------------------------------ navigation / modes / snap
  function setNav(mode: 'select' | 'pan') {
    navMode = mode
    if (engine.isOpen) engine.setNavMode(mode)
    cmds.refresh()
  }

  function setMode(m: MeasureMode) {
    session.set({ mode: m })
    if (tools.activeId === 'measure' || tools.activeId === 'cutout' || tools.activeId === 'scale-region') void tools.start(tools.activeId)
    cmds.refresh()
  }

  /** Labels on the drawing on / off, with group names or without (kept in this browser). */
  function setLabels(patch: Partial<{ on: boolean; names: boolean }>) {
    labels = { ...labels, ...patch }
    overlay.labels = labels
    writeLs(LABELS_KEY, labels)
    overlay.redraw()
    cmds.refresh()
  }

  function toggleSnap() {
    session.set({ snapOn: !session.state.snapOn })
    persistSnap()
    status(session.state.snapOn ? t('status.snapOn') : t('status.snapOff'))
    renderSnapStatus()
    cmds.refresh()
  }
  function setSnapModes(modes: SnapMode[]) {
    snapModes = modes
    engine.setSnapModes(snapModes)
    persistSnap()
    renderSnapStatus()
    cmds.refresh()
  }
  function toggleSnapMode(m: SnapMode) {
    setSnapModes(snapModes.includes(m) ? snapModes.filter(x => x !== m) : [...snapModes, m])
  }
  function renderSnapStatus() {
    const b = $('#sSnap')
    const s = session.state
    const extra = s.ortho ? ` · ${t('cmd.ortho')}` : s.polar ? ` · ${t('cmd.polar')} ${fmt(s.polarStep ?? 15, 1)}°` : ''
    b.textContent = (s.snapOn ? t('status.snapState', { modes: snapModes.map(m => t(`snap.${m}`)).join(', ') || '—' }) : t('status.snapOff')) + extra
    b.classList.toggle('off', !s.snapOn)
  }

  // ------------------------------------------------------------------ drawings
  /**
   * Add drawing files: a file already in the project is not added twice; the file of a project
   * drawing missing in this browser is attached to it; new files get a short name and a folder.
   */
  async function addFiles(files: Iterable<File>) {
    const have = await local.fileIds()
    const cands: AddCandidate[] = []
    for (const f of files) {
      const ext = f.name.slice(f.name.lastIndexOf('.')).toLowerCase()
      if (!ACCEPT.includes(ext)) {
        status(t('status.badExt', { name: f.name, ext: ACCEPT.join(', ') }), 'warn')
        continue
      }
      if (f.size > MAX_FILE_MB * 1048576) {
        status(t('status.tooBig', { name: f.name, mb: MAX_FILE_MB }), 'warn')
        continue
      }
      setBusy(t('status.reading', { name: f.name }))
      try {
        const data = await f.arrayBuffer()
        const sha = await sha256Hex(data)
        if (cands.some(c => c.sha === sha)) continue // the same file twice in one drop
        const existing = store.drawingByFileId(sha)
        const present = existing && have.has(sha)
        cands.push({ file: f, data, sha, status: !existing ? 'new' : present ? 'duplicate' : 'restore', existing, sameName: store.drawingsByName(f.name).filter(d => d.fileId !== sha) })
      } finally {
        setBusy(undefined)
      }
    }
    if (!cands.length) return
    let choice: AddChoice | null
    if (cands.some(c => c.status === 'new')) {
      const folders = store.project.drawingFolders
      const options = folders.map(fo => ({ id: fo.id, text: folderPathText(folders, fo.id) })).sort((a, b) => a.text.localeCompare(b.text, undefined, { numeric: true }))
      choice = await addDrawingsDialog(cands, options, store.folder('drawing', session.state.drawingFolderId)?.id)
    } else choice = { items: cands.filter(c => c.status === 'restore').map(c => ({ cand: c, title: '' })), folderId: undefined }
    if (!choice) return
    if (!(await ensureProject())) return
    const dups = cands.filter(c => c.status === 'duplicate')
    let restored = 0
    const fresh: Omit<DrawingRef, 'id' | 'addedAt'>[] = []
    const asRevisions = choice.items.filter(x => x.revisionOf && x.cand.status === 'new')
    for (const { cand, title, revisionOf } of choice.items) {
      if (revisionOf && cand.status === 'new') continue
      setBusy(t('status.saving', { name: cand.file.name }))
      try {
        const rec = await local.putFile(cand.file.name, cand.data)
        if (cand.status === 'restore') {
          store.attachCopy(cand.existing!.id, rec.id, rec.size)
          restored++
        } else fresh.push({ name: cand.file.name, fileId: rec.id, size: rec.size, title: title && title !== cand.file.name ? title : undefined })
      } finally {
        setBusy(undefined)
      }
    }
    const added = fresh.length ? store.addDrawings(fresh, { folderId: choice.folderId }) : []
    if (choice.folderId) reveal('drawing', choice.folderId)
    for (const x of asRevisions) {
      const d = store.drawing(x.revisionOf)
      if (d) await newRevision(d, x.cand.file, x.cand.data)
    }
    const parts: string[] = []
    if (added.length) parts.push(t('status.added', { n: added.length }))
    if (restored) parts.push(t('missing.found', { n: restored }))
    if (dups.length) parts.push(t('status.duplicates', { names: dups.map(c => drawingTitle(c.existing!)).join(', ') }))
    if (parts.length) status(parts.join(' · '), dups.length && !added.length && !restored ? 'warn' : 'info')
    await checkMissing()
    if (added[0] && !session.state.drawingId) await openDrawing(added[0].id)
    else if (engine.isOpen && missingXrefs.length) await resolveXrefs(missingXrefs)
  }

  async function renameDrawing(d: DrawingRef) {
    const v = await askText(t('dlg.drawingTitle'), t('dlg.drawingTitle.label', { file: d.name }), drawingTitle(d))
    if (v !== null) store.setDrawingTitle(d.id, v || d.name)
  }

  async function removeDrawing(d: DrawingRef) {
    const n = store.project.lines.filter(l => l.drawingId === d.id).length
    const name = drawingTitle(d)
    const text = n ? t('dlg.removeDrawing.textLines', { name, n }) : t('dlg.removeDrawing.text', { name })
    if (!(await confirmDlg(t('dlg.removeDrawing'), text, t('cmd.remove'), { danger: true, note: t('dlg.canUndo') }))) return
    if (session.state.drawingId === d.id) session.set({ drawingId: undefined, layoutId: undefined })
    store.removeDrawing(d.id)
    status(t('status.drawingRemoved', { name }), 'info', undoAction())
  }

  // ------------------------------------------------------------------ folders (both trees)
  /** Folder of the groups tree where new groups and folders go: the selected folder or the active group's one. */
  function currentGroupFolder(): string | undefined {
    return session.state.activeGroupFolderId ?? activeGroup()?.parentId
  }

  async function newFolder(tree: FolderTree, parentId: string | undefined) {
    const name = await askText(t('dlg.newFolder'), t('dlg.folderName'), '')
    if (!name) return
    try {
      const f = store.addFolder(tree, name, parentId)
      reveal(tree, f.id)
      if (tree === 'group') session.set({ activeGroupFolderId: f.id, activeGroupId: undefined, selectedLineIds: [] })
      else session.set({ drawingFolderId: f.id })
    } catch (e) {
      status((e as Error).message, 'warn')
    }
  }

  async function renameFolder(tree: FolderTree, f: Folder) {
    const name = await askText(t('dlg.renameFolder'), t('dlg.folderName'), f.name)
    if (name && name !== f.name) store.renameFolder(tree, f.id, name)
  }

  async function deleteFolder(tree: FolderTree, f: Folder) {
    const inside =
      tree === 'drawing'
        ? store.project.drawings.filter(d => d.folderId === f.id).length + store.project.drawingFolders.filter(x => x.parentId === f.id).length
        : store.project.groups.filter(g => g.parentId === f.id).length + store.project.groupFolders.filter(x => x.parentId === f.id).length
    const text = inside ? t('dlg.deleteFolder.text', { name: f.name, n: inside }) : t('dlg.deleteFolder.empty', { name: f.name })
    if (!(await confirmDlg(t('dlg.deleteFolder'), text, t('cmd.delete'), { danger: true, note: t('dlg.canUndo') }))) return
    store.removeFolder(tree, f.id)
    status(t('status.folderDeleted', { name: f.name }), 'info', undoAction())
    if (tree === 'group' && session.state.activeGroupFolderId === f.id) session.set({ activeGroupFolderId: f.parentId })
    if (tree === 'drawing' && session.state.drawingFolderId === f.id) session.set({ drawingFolderId: f.parentId })
  }

  /** "Move to…" dialog: choose the target folder from a list with full paths. */
  async function moveDialog(tree: FolderTree, refs: { folder?: string; item?: string }[], current: string | undefined) {
    const folders = store.folders(tree)
    const movingFolders = refs.map(r => r.folder).filter((x): x is string => !!x)
    // where the one thing moved lies now; several may lie in different folders
    const here = (id: string | undefined) => (refs.length === 1 && id === current ? t('dlg.moveTo.here') : undefined)
    const items: PickItem[] = [{ id: '', label: t('folder.rootItem'), depth: 0, icon: 'folder', note: here(undefined) }]
    const walk = (nodes: TreeNode<never>[], depth: number) => {
      for (const n of nodes) {
        const f = n.folder
        // a folder cannot go into itself or a folder inside it
        if (!f || movingFolders.some(id => wouldCycle(folders, id, f.id))) continue
        items.push({ id: f.id, label: f.name, depth, icon: 'folder', note: here(f.id) })
        walk(n.children, depth + 1)
      }
    }
    walk(buildTree<never>(folders, [], () => undefined), 1)
    const nameOf = (r: { folder?: string; item?: string }): string => {
      if (r.folder) return folders.find(f => f.id === r.folder)?.name ?? ''
      if (tree === 'drawing') {
        const d = store.drawing(r.item)
        return d ? drawingTitle(d) : ''
      }
      const g = store.group(r.item ?? '')
      return g ? groupName(g) : ''
    }
    let dlg: HTMLDialogElement | undefined
    const list = pickList(items, current ?? '', () => dlg?.querySelector<HTMLButtonElement>('button[type=submit]')?.click())
    const body = h(
      'div',
      { class: 'pd-wide' },
      infoRow(t('dlg.moveTo.what'), refs.length === 1 ? nameOf(refs[0]) : t('dlg.moveTo.count', { n: refs.length })),
      h('div', { class: 'pd-field top' }, h('span', { class: 'pd-label' }, t('dlg.moveTo.label')), list.el)
    )
    dlg = valueDialog(
      modal(
        t('dlg.moveTo'),
        [body],
        ok => {
          if (!ok) return
          const target = list.value() || undefined
          const n = store.moveToFolder(tree, refs, target)
          if (n) {
            reveal(tree, target)
            status(t('status.moved', { n }))
          }
        },
        t('dlg.moveTo.ok')
      ),
      'pick-dialog'
    )
    dlg.showModal()
    list.el.focus()
  }

  function dropOnTree(tree: FolderTree, keys: string[], target: string | undefined) {
    const targetId = target?.startsWith('f:') ? target.slice(2) : undefined
    if (target && !targetId) return // virtual folder
    const refs = keys.map(k => (k.startsWith('f:') ? { folder: k.slice(2) } : k.startsWith('i:') ? { item: k.slice(2) } : {})).filter(r => r.folder || r.item)
    const n = store.moveToFolder(tree, refs, targetId)
    if (n) {
      reveal(tree, targetId)
      status(t('status.moved', { n }))
    } else if (refs.some(r => r.folder && wouldCycle(store.folders(tree), r.folder, targetId))) status(t('status.moveCycle'), 'warn')
  }

  // ------------------------------------------------------------------ multi-selection in the trees
  /**
   * Click in a tree: Ctrl — add / remove the row, Shift — the range from the last clicked row,
   * otherwise only this row. Returns true for a plain click (the caller then activates the row).
   */
  function treeClick(tree: FolderTree, key: string, e: MouseEvent): boolean {
    const set = treeSel[tree]
    if (e.ctrlKey || e.metaKey) {
      if (set.has(key) && set.size > 1) set.delete(key)
      else set.add(key)
      treeAnchor[tree] = key
      afterTreeSel(tree)
      return false
    }
    if (e.shiftKey && treeAnchor[tree]) {
      const keys = treeRows[tree].map(r => r.key).filter(k => k.startsWith('f:') || k.startsWith('i:'))
      const a = keys.indexOf(treeAnchor[tree]!)
      const b = keys.indexOf(key)
      if (a >= 0 && b >= 0) {
        treeSel[tree] = new Set(keys.slice(Math.min(a, b), Math.max(a, b) + 1))
        afterTreeSel(tree)
        return false
      }
    }
    treeSel[tree] = new Set([key])
    treeAnchor[tree] = key
    return true
  }

  /** The selection changed by Ctrl / Shift: groups of the selection go to the table and the highlight. */
  function afterTreeSel(tree: FolderTree) {
    if (tree === 'drawing') return renderDrawings()
    const keys = [...treeSel.group]
    // the active group / folder (measuring target) stays one of the selected
    const primary = session.state.activeGroupId ? `i:${session.state.activeGroupId}` : session.state.activeGroupFolderId ? `f:${session.state.activeGroupFolderId}` : undefined
    const patch: Partial<SessionState> = { selectedLineIds: [], multiGroupIds: keys.length > 1 ? groupsOfKeys(keys) : undefined }
    if (!primary || !treeSel.group.has(primary)) {
      const k = keys[0]
      Object.assign(patch, k?.startsWith('i:') ? { activeGroupId: k.slice(2), activeGroupFolderId: undefined } : { activeGroupId: undefined, activeGroupFolderId: k?.slice(2) })
    }
    session.set(patch)
    renderGroups()
  }

  /** Group ids of tree keys: groups, and the groups inside folders. */
  function groupsOfKeys(keys: string[]): string[] {
    const ids = new Set<string>()
    for (const k of keys) {
      if (k.startsWith('i:')) ids.add(k.slice(2))
      else if (k.startsWith('f:')) for (const g of store.groupsInFolder(k.slice(2))) ids.add(g.id)
    }
    return [...ids].filter(id => store.group(id))
  }

  /** Keys acted on: the whole selection when the row is part of it, else the row alone. */
  function actOn(tree: FolderTree, key: string): string[] {
    const set = treeSel[tree]
    return set.size > 1 && set.has(key) ? [...set] : [key]
  }

  const refsOf = (keys: string[]) => keys.map(k => (k.startsWith('f:') ? { folder: k.slice(2) } : { item: k.slice(2) }))

  /** Context menu for several selected rows. */
  function bulkMenu(e: MouseEvent, tree: FolderTree, keys: string[]) {
    const groups = tree === 'group' ? groupsOfKeys(keys) : []
    openMenu({ x: e.clientX, y: e.clientY }, [
      { header: t('menu.selected', { n: keys.length }) },
      { label: t('cmd.moveTo'), icon: 'move', run: () => void moveDialog(tree, refsOf(keys), undefined) },
      { label: t('cmd.moveToRoot'), icon: 'chevronsUp', run: () => dropOnTree(tree, keys, undefined) },
      tree === 'group' && groups.length ? { label: t('cmd.showOnDrawing'), icon: 'zoomSelection', run: () => void showGroupOnDrawing(groups) } : null,
      'sep',
      { label: tree === 'group' ? t('cmd.deleteSelected') : t('cmd.removeSelected'), icon: 'trash', danger: true, run: () => void bulkDelete(tree, keys) }
    ].filter(Boolean) as MenuEntry[])
  }

  /** Delete several selected rows in one undoable step (folders: their content moves up). */
  async function bulkDelete(tree: FolderTree, keys: string[]) {
    const items = keys.filter(k => k.startsWith('i:')).map(k => k.slice(2))
    const folders = keys.filter(k => k.startsWith('f:')).map(k => k.slice(2))
    const lines = tree === 'group' ? store.project.lines.filter(l => items.includes(l.groupId)).length : store.project.lines.filter(l => items.includes(l.drawingId)).length
    const text = t(tree === 'group' ? 'dlg.deleteMany.groups' : 'dlg.deleteMany.drawings', { n: keys.length, lines })
    if (!(await confirmDlg(t('dlg.deleteMany'), text, t('cmd.delete'), { danger: true, note: t('dlg.canUndo') }))) return
    await tools.stop()
    store.batch(t('hist.deleteMany', { n: keys.length }), () => {
      for (const id of items) tree === 'group' ? store.removeGroup(id) : store.removeDrawing(id)
      for (const id of folders) store.removeFolder(tree, id)
    })
    treeSel[tree] = new Set()
    session.set({ multiGroupIds: undefined })
    status(t('status.deletedMany', { n: keys.length }), 'info', undoAction())
  }

  // ------------------------------------------------------------------ moving measurements to another group
  function moveLinesTo(ids: string[], groupId: string) {
    const g = store.group(groupId)
    if (!g || !ids.length) return
    const n = store.moveLines(ids, groupId)
    if (n) status(t('status.linesMoved', { n, name: groupName(g) }), 'info', undoAction())
    if (n < ids.filter(id => store.project.lines.find(l => l.id === id)?.groupId !== groupId).length) status(t('status.linesKind', { kind: t(`kind.${g.kind}`) }), 'warn')
  }

  /** "Move to group…": groups of the same kind as the selected measurements. */
  async function moveLinesDialog(ids: string[]) {
    const lines = store.project.lines.filter(l => ids.includes(l.id))
    const kinds = [...new Set(lines.map(l => store.group(l.groupId)?.kind).filter((k): k is GroupKind => !!k))]
    const eligible = store.project.groups.filter(g => kinds.includes(g.kind) && !lines.every(l => l.groupId === g.id))
    if (!eligible.length) return status(t('status.noTargetGroup'), 'warn')
    // the groups as in the tree: a folder is a heading over its groups, empty folders left out
    const walk = (nodes: TreeNode<DimensionGroup>[], depth: number): PickItem[] =>
      nodes.flatMap(n => {
        if (n.item) return [{ id: n.item.id, label: groupName(n.item), depth, icon: KIND_ICON[n.item.kind] }]
        const sub = walk(n.children, depth + 1)
        return sub.length && n.folder ? [{ label: n.folder.name, depth, icon: 'folder' as const }, ...sub] : []
      })
    let dlg: HTMLDialogElement | undefined
    const list = pickList(walk(buildTree(store.project.groupFolders, eligible, g => g.parentId), 0), undefined, () => dlg?.querySelector<HTMLButtonElement>('button[type=submit]')?.click())
    const body = h(
      'div',
      { class: 'pd-wide' },
      infoRow(t('dlg.selected'), `${t('dlg.selectedCount', { n: lines.length })} · ${kinds.map(k => t(`kind.${k}`)).join(', ')}`),
      h('div', { class: 'pd-field top' }, h('span', { class: 'pd-label' }, t('dlg.moveLines.label')), list.el),
      h('div', { class: 'pd-field' }, h('span'), h('p', { class: 'pd-note value-note' }, t('dlg.moveLines.note')))
    )
    dlg = valueDialog(
      modal(
        t('dlg.moveLines'),
        [body],
        ok => {
          const target = list.value()
          if (ok && target) moveLinesTo(ids, target)
        },
        t('dlg.moveLines.ok')
      ),
      'pick-dialog'
    )
    dlg.showModal()
    list.el.focus()
  }

  /** The one selected measurement when it is manual. */
  function selectedManual(): MeasureLine | undefined {
    const ids = session.state.selectedLineIds
    const l = ids.length === 1 ? store.project.lines.find(x => x.id === ids[0]) : undefined
    return l?.method === 'manual' ? l : undefined
  }

  /** Change the value or dimensions (and the note) of a manual measurement: one undo step. */
  async function editManual(l: MeasureLine) {
    const g = store.group(l.groupId)
    if (!g) return
    const a = await askManual({
      title: t('dlg.manual.edit'),
      kind: g.kind,
      group: groupName(g),
      sheet: sheetName(l.layoutName),
      placed: l.points.length > 0,
      input: l.manual?.input ?? numText(l.value),
      note: l.note,
      okLabel: t('cmd.save')
    })
    if (!a) return
    try {
      if (store.editManualLine(l.id, a.input, a.note)) status(t('hist.editManual', { name: groupName(g) }), 'info', undoAction())
    } catch (e) {
      status((e as Error).message, 'warn')
    }
  }

  function lineMenu(e: MouseEvent, l: MeasureLine) {
    if (!session.state.selectedLineIds.includes(l.id)) session.set({ selectedLineIds: [l.id] })
    const at = { x: e.clientX, y: e.clientY }
    const zones: MenuEntry[] = store.project.zoneCategories.some(c => c.zones.length) && !session.state.viewingRevisionId ? [{ label: t('cmd.setZone'), icon: 'zones', run: () => setZonesMenu(at, session.state.selectedLineIds) }] : []
    if (!session.state.viewingRevisionId) zones.push({ label: t('cmd.lineStatus'), icon: 'checklist', disabled: store.readOnly, run: () => openMenu(at, statusMenuEntries(session.state.selectedLineIds), { minWidth: 200 }) })
    openMenu(at, [
      ...(l.review ? [cmds.item('rev.accept')] : []),
      ...(l.origin ? [cmds.item('rev.restore')] : []),
      ...(l.method === 'manual' ? [cmds.item('ln.editManual')] : []),
      cmds.item('ln.multiplier'),
      cmds.item('ln.exclude'),
      cmds.item('ln.dims'),
      ...(l.cutouts?.length ? [cmds.item('ln.removeCutouts')] : []),
      ...(selectedAreas() >= 2 ? [cmds.item('ln.mergeAreas')] : []),
      cmds.item('ln.move'),
      ...zones,
      cmds.item('nav.zoomSel'),
      'sep',
      cmds.item('ln.copy'),
      cmds.item('ln.copyBase'),
      'sep',
      Object.assign({}, cmds.item('ed.deleteLines'), { danger: true }) as MenuEntry
    ])
  }

  // ------------------------------------------------------------------ cut-outs, copy and paste, overlaps, templates
  /** Are there areas to cut: selected ones on this sheet, or the active group is an area group with some here? */
  function cutTargets(): boolean {
    const s = session.state
    const onSheet = (l: MeasureLine) => l.drawingId === s.drawingId && l.layoutId === s.layoutId && l.method !== 'manual' && isAreaKind(store.group(l.groupId)?.kind)
    const sel = new Set(s.selectedLineIds)
    if (store.project.lines.some(l => sel.has(l.id) && onSheet(l))) return true
    const g = activeGroup()
    return !!g && isAreaKind(g.kind) && store.linesOf(g.id).some(onSheet)
  }

  /** Selected areas (and volumes) taken on the drawing: what "Merge areas" would take. */
  function selectedAreas(): number {
    const sel = new Set(session.state.selectedLineIds)
    return store.project.lines.filter(l => sel.has(l.id) && l.method !== 'manual' && isAreaKind(store.group(l.groupId)?.kind)).length
  }

  /** Merge the selected areas into one (their union); the user is told why when they cannot be. */
  function mergeSelected() {
    const r = store.mergeAreas(session.state.selectedLineIds)
    if ('refused' in r) return status(t(`merge.refused.${r.refused}`), 'warn')
    session.set({ selectedLineIds: [r.id] })
    status(t('status.merged', { n: r.n }), 'info', undoAction())
    overlapsAfter([r.id])
  }

  function copyLines(ids: string[], base?: Pt) {
    const c = makeClip(store.project as Project, ids, l => store.lineMetresPerUnit(l), base)
    if (!c) return
    clipboard = c
    const left = ids.length - c.lines.length
    status(t('status.copied', { n: c.lines.length }) + (left ? t('status.copiedOneSheet', { n: left }) : ''))
    cmds.refresh()
  }
  function copyWithBase() {
    const ids = [...session.state.selectedLineIds]
    if (!ids.length) return
    requestPoint({ prompt: t('tool.prompt.base'), hint: t('tool.hint.base'), done: p => copyLines(ids, p) })
    void tools.start('point')
  }
  function startPaste() {
    const c = clipboard
    const sh = sheet()
    if (!c || !sh || store.readOnly) return
    setPasteSource(c)
    // drawn at another scale: the size on the drawing is kept, the values follow the scale where they land
    const mpu = store.metresPerUnit(sh.drawingId, sh.layoutId)
    if (c.lines.some(l => !sameScale(l.mpu, mpu))) status(t('status.pasteOtherScale'), 'warn')
    void tools.start('paste')
  }

  /** "Copy group": with its measurements or empty. */
  function duplicateGroupDialog(g: DimensionGroup) {
    const n = store.linesOf(g.id).length
    const withLines = h('input', { type: 'checkbox', checked: n > 0 })
    const content =
      n > 0
        ? h('label', { class: 'pd-check described' }, withLines, h('span', null, h('span', null, t('dlg.duplicateGroup.lines', { n })), h('span', { class: 'pd-check-note' }, t('dlg.duplicateGroup.note'))))
        : h('p', { class: 'pd-note value-question' }, t('dlg.duplicateGroup.empty'))
    const body = h('div', { class: 'pd-wide' }, infoRow(t('dlg.duplicateGroup.group'), groupName(g)), h('div', { class: 'pd-field top' }, h('span', { class: 'pd-label' }, t('dlg.duplicateGroup.content')), content))
    const dlg = valueDialog(
      modal(
        t('dlg.duplicateGroup'),
        [body],
        ok => {
          if (!ok) return
          const copy = store.duplicateGroup(g.id, n > 0 && withLines.checked)
          if (!copy) return
          session.set({ activeGroupId: copy.id, activeGroupFolderId: undefined, selectedLineIds: [], multiGroupIds: undefined })
          status(t('status.groupCopied', { name: groupName(copy) }), 'info', undoAction())
        },
        t('dlg.duplicateGroup.ok')
      )
    )
    dlg.showModal()
  }

  /** New or changed areas that overlap others of their group: said in the status bar, with "Show". */
  function overlapsAfter(ids: readonly string[]) {
    const found = findOverlaps(store.project, { onlyWith: ids })
    if (!found.length) return
    const area = found.reduce((s, o) => s + o.area, 0)
    // after what was just measured, not instead of it: the value stays in view
    const warn = t('status.overlapNew', { n: found.length, value: fmt(area, 3) })
    status(lastStatus ? `${lastStatus} · ${warn}` : warn, 'warn', { label: t('cmd.show'), run: () => showOverlaps(found) })
  }
  function showOverlaps(list: Overlap[]) {
    session.set({ overlaps: list })
    const here = list.filter(o => store.project.lines.find(l => l.id === o.a)?.layoutId === session.state.layoutId)
    if (here.length) zoomToLines(store.project.lines.filter(l => here.some(o => o.a === l.id || o.b === l.id)))
  }
  /** Groups checked for overlaps: the area groups shown in the table, else all. */
  function overlapGroups(): string[] | undefined {
    const ids = visibleGroupIds().filter(id => isAreaKind(store.group(id)?.kind))
    return ids.length ? ids : undefined
  }
  /** "Check overlaps": areas of one group lying over each other (counted twice), listed and hatched on the drawing. */
  function checkOverlaps() {
    const groupIds = overlapGroups()
    const list = findOverlaps(store.project, { groupIds })
    if (!list.length) {
      session.set({ overlaps: undefined })
      return status(t(groupIds ? 'status.noOverlapsShown' : 'status.noOverlaps'))
    }
    session.set({ overlaps: list })
    const num = (id: string) => {
      const l = store.project.lines.find(x => x.id === id)
      return l ? store.linesOf(l.groupId).findIndex(x => x.id === id) + 1 : 0
    }
    const rows = list.slice(0, 500).map(o => {
      const a = store.project.lines.find(x => x.id === o.a)
      const d = a ? store.drawing(a.drawingId) : undefined
      return h(
        'tr',
        null,
        h('td', null, groupName(store.group(o.groupId)!)),
        h('td', null, `${d ? drawingTitle(d) : '?'} / ${sheetName(a?.layoutName ?? '')}`),
        h('td', null, t('dlg.overlaps.pair', { a: num(o.a), b: num(o.b) })),
        h('td', { class: 'num' }, `${fmtFixed(o.area, 2)} ${t('unit.area')}`),
        h('td', { class: 'num' }, h('button', {
          type: 'button',
          class: 'btn small',
          onclick: () => {
            dlg.close()
            const pair = store.project.lines.filter(l => l.id === o.a || l.id === o.b)
            session.set({ activeGroupId: o.groupId, activeGroupFolderId: undefined, multiGroupIds: undefined, selectedLineIds: pair.map(l => l.id) })
            if (a && (a.drawingId !== session.state.drawingId || a.layoutId !== session.state.layoutId)) void openDrawing(a.drawingId, a.layoutId).then(() => zoomToLines(pair))
            else zoomToLines(pair)
          }
        }, t('cmd.show')))
      )
    })
    const total = list.reduce((sum, o) => sum + o.area, 0)
    const th = (k: MessageKey, num = false) => h('th', num ? { class: 'num' } : null, t(k))
    const body = h(
      'div',
      { class: 'pd-wide' },
      infoRow(t('dlg.overlaps.found'), t('dlg.overlaps.count', { n: list.length, area: `${fmtFixed(total, 2)} ${t('unit.area')}` })),
      h('div', { class: 'pd-field' }, h('span'), h('p', { class: 'pd-note value-note' }, t('dlg.overlaps.text'))),
      h(
        'div',
        { class: 'scwrap' },
        h(
          'table',
          { class: 'sctable' },
          h('thead', null, h('tr', null, th('dlg.scaleChange.group'), th('dlg.overlaps.where'), th('dlg.overlaps.rows'), th('dlg.overlaps.area', true), h('th'))),
          h('tbody', null, ...rows)
        )
      ),
      list.length > 500 ? h('p', { class: 'pd-note sc-more' }, t('dlg.scaleChange.more', { n: list.length - 500 })) : null
    )
    const dlg = valueDialog(modal(t('dlg.overlaps'), [body], () => undefined, t('cmd.close'), false), 'ov-dialog')
    dlg.showModal()
  }
  // the overlaps shown follow the edits (a cut-out, a moved point)
  store.subscribe(() => {
    if (!session.state.overlaps) return
    const list = findOverlaps(store.project, { groupIds: overlapGroups() })
    session.set({ overlaps: list.length ? list : undefined })
  })

  async function loadTemplates(): Promise<Template[]> {
    try {
      return validateTemplates(await local.getMeta(TEMPLATES_META))
    } catch {
      return []
    }
  }
  async function saveTemplates(list: Template[]) {
    try {
      await local.setMeta(TEMPLATES_META, list)
    } catch (e) {
      status(t('tpl.saveFailed', { error: (e as Error).message }), 'error')
    }
  }
  function applyTemplate(tp: Pick<Template, 'name' | 'groups' | 'zoneCategories'>, quiet = false) {
    try {
      const r = store.applyTemplate(tp)
      const any = r.groups || r.categories || r.zones
      if (!quiet || any) status(any ? t('tpl.applied', { name: tp.name, g: r.groups, c: r.categories, z: r.zones }) : t('tpl.nothingNew', { name: tp.name }), 'info', any ? undoAction() : undefined)
    } catch (e) {
      status((e as Error).message, 'warn')
    }
  }
  function openTemplates() {
    void templatesDialog({ load: loadTemplates, save: saveTemplates, project: () => store.project as Project, readOnly: () => store.readOnly, apply: tp => applyTemplate(tp), importCsv: () => pickGroupsCsv(), status })
  }
  /** Groups from a CSV file: what was read is shown first, then added like a template (only what is missing). */
  function pickGroupsCsv() {
    if (store.readOnly) return status(t('err.readOnly'), 'warn')
    const inp = h('input', { type: 'file', accept: '.csv,.txt,text/csv', class: 'offscreen' })
    document.body.append(inp)
    inp.addEventListener('change', async () => {
      const f = inp.files?.[0]
      inp.remove()
      if (!f) return
      if (f.size > 5 * 1048576) return status(t('csvGroups.tooBig'), 'warn')
      const r = parseGroupsCsv(await f.text())
      if (!r.groups.length) return status(t('csvGroups.none'), 'warn')
      const fresh = store.newTemplateGroups(r.groups)
      const old = r.groups.length - fresh.size
      const num = (v: number | undefined) => (v === undefined ? '' : fmtFixed(v, 3))
      const table = h(
        'table',
        { class: 'sctable' },
        h(
          'thead',
          null,
          h('tr', null, h('th', null, t('csvGroups.col.folder')), h('th', null, t('csvGroups.col.group')), h('th', null, t('csvGroups.col.kind')), h('th', { class: 'num' }, t('csvGroups.col.height')), h('th', { class: 'num' }, t('csvGroups.col.width')), h('th'))
        ),
        h(
          'tbody',
          null,
          ...r.groups.map((g, i) =>
            h(
              'tr',
              { class: fresh.has(i) ? '' : 'muted' },
              h('td', null, g.folder.join(' \\ ')),
              h('td', null, g.name),
              h('td', null, t(`kind.${g.kind}`)),
              h('td', { class: 'num' }, num(g.height)),
              h('td', { class: 'num' }, num(g.width)),
              h('td', null, fresh.has(i) ? '' : t('csvGroups.exists'))
            )
          )
        )
      )
      const body: Node[] = [
        infoRow(t('csvGroups.file'), f.name),
        infoRow(t('csvGroups.readLabel'), [t('csvGroups.count', { n: r.groups.length }), old ? t('csvGroups.split', { fresh: fresh.size, old }) : ''].filter(Boolean).join(' · ')),
        h('div', { class: 'scwrap csv-wrap' }, table)
      ]
      if (r.errors.length)
        body.push(
          h(
            'section',
            { class: 'pd-sec csv-errors' },
            h('h4', null, t('csvGroups.skippedTitle', { n: r.errors.length })),
            ...r.errors.slice(0, 20).map(e => h('div', { class: 'pd-note' }, t(`csvGroups.err.${e.reason}`, { row: e.row }))),
            r.errors.length > 20 ? h('div', { class: 'pd-note' }, '…') : null
          )
        )
      body.push(h('p', { class: 'pd-note' }, t('csvGroups.note')))
      const dlg = modal(t('csvGroups.title'), body, ok => ok && applyTemplate({ name: f.name, groups: r.groups, zoneCategories: [] }), t('csvGroups.add'))
      valueDialog(dlg, 'csv-dialog')
      dlg.showModal()
    })
    inp.click()
  }

  function persistSnap() {
    const s = session.state
    writeLs(SNAP_KEY, { on: s.snapOn, modes: snapModes, ortho: !!s.ortho, polar: !!s.polar, polarStep: s.polarStep ?? 15 })
  }
  /** Ortho and polar exclude each other (as in CAD programs). */
  function setOrtho(v: boolean) {
    session.set({ ortho: v, ...(v ? { polar: false } : {}) })
    persistSnap()
    status(t(v ? 'status.orthoOn' : 'status.orthoOff'))
    renderSnapStatus()
    cmds.refresh()
  }
  function setPolar(v: boolean) {
    session.set({ polar: v, ...(v ? { ortho: false } : {}) })
    persistSnap()
    status(v ? t('status.polarOn', { step: fmt(session.state.polarStep ?? 15, 1) }) : t('status.polarOff'))
    renderSnapStatus()
    cmds.refresh()
  }
  function setPolarStep(v: number) {
    session.set({ polarStep: v, polar: true, ortho: false })
    persistSnap()
    status(t('status.polarOn', { step: fmt(v, 1) }))
    renderSnapStatus()
    cmds.refresh()
  }
  function setRoomGap(v: number) {
    roomGap = v
    writeLs(ROOM_GAP_KEY, v)
    status(t('status.roomGap', { gap: fmt(v, 2) }))
    if (tools.activeId === 'room') void tools.start('room')
  }
  function setMonochrome(v: boolean) {
    session.set({ monochrome: v })
    writeLs(MONO_KEY, v)
    // two revisions in colour: grey-scale waits until they are off
    $('#cad').classList.toggle('mono', v && !session.state.overlayRevision)
    cmds.refresh()
  }
  function hasWorkArea() {
    const w = session.state.workArea
    return !!w && w.drawingId === session.state.drawingId && w.layoutId === session.state.layoutId
  }
  function clearWorkArea() {
    session.set({ workArea: undefined })
    status(t('status.workAreaCleared'))
    cmds.refresh()
  }

  /** A height or width typed by the user (m): empty — none (undefined); not a usable one — NaN. */
  function readDim(text: string): number | undefined {
    const s = text.trim()
    if (!s) return undefined
    const v = normDim(Number(s.replace(/\s/g, '').replace(',', '.')))
    return isDim(v, DIM_MAX) ? v : NaN
  }
  /** Own height / width of measurements; empty — the group's. */
  function setLineDims(ids: string[], patch: { height?: string; width?: string }) {
    const conv = (v: string | undefined) => (v === undefined ? undefined : readDim(v) ?? null)
    const height = conv(patch.height)
    const width = conv(patch.width)
    if (Number.isNaN(height) || Number.isNaN(width)) {
      status(t('err.badDim'), 'warn')
      return renderDetails()
    }
    try {
      const n = store.setLineDims(ids, { height, width })
      if (n) status(t('status.lineDims', { n }), 'info', undoAction())
    } catch (e) {
      status((e as Error).message, 'warn')
    }
  }
  /** "Height / width…" of the selected measurements. */
  function lineDimsDialog(ids: string[]) {
    const lines = store.project.lines.filter(l => ids.includes(l.id))
    if (!lines.length) return
    const groups = lines.map(l => store.group(l.groupId))
    const common = (f: (l: MeasureLine) => number | undefined) => {
      const set = new Set(lines.map(f))
      return set.size === 1 && [...set][0] !== undefined ? numText([...set][0]!) : ''
    }
    // the group's value, shown greyed in an empty field; "as the group" when the groups differ
    const groupPh = (f: (g: DimensionGroup | undefined) => number | undefined) => {
      const set = new Set(groups.map(f))
      const v = set.size === 1 ? [...set][0] : undefined
      return v !== undefined ? numText(v) : t('dlg.dims.groupPh')
    }
    const input = (value: string, placeholder: string) => h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', value, placeholder, class: 'value-short' })
    const height = input(common(l => l.height), groupPh(g => g?.height))
    const anyLength = groups.some(g => g?.kind === 'length')
    const width = input(common(l => l.width), groupPh(g => g?.width))
    const h0 = height.value
    const w0 = width.value
    const unit = t('unit.length')
    const note = anyLength && groups.some(g => g?.kind !== 'length') ? `${t('dlg.dims.text')} ${t('dlg.dims.widthNote')}` : t('dlg.dims.text')
    const body = h(
      'div',
      { class: 'pd-wide' },
      infoRow(t('dlg.selected'), t('dlg.selectedCount', { n: lines.length })),
      fieldRow(t('dlg.dims.height'), height, { unit, note: anyLength ? undefined : note }),
      anyLength ? fieldRow(t('dlg.dims.width'), width, { unit, note }) : null
    )
    const dlg = valueDialog(
      modal(
        t('dlg.dims'),
        [body],
        ok => {
          if (!ok) return
          setLineDims(ids, { height: height.value !== h0 ? height.value : undefined, width: width.value !== w0 && anyLength ? width.value : undefined })
        },
        t('cmd.apply')
      )
    )
    dlg.showModal()
    height.focus()
  }
  /** Own height (and width, for lengths) of the selected measurements in Details; the group's shown as a hint. */
  function dimsEditor(lines: MeasureLine[]): Node | null {
    if (!lines.length || session.state.viewingRevisionId) return null
    const ids = lines.map(l => l.id)
    const groups = lines.map(l => store.group(l.groupId))
    const field = (key: 'height' | 'width', label: string, group: (g: DimensionGroup | undefined) => number | undefined) => {
      const own = new Set(lines.map(l => l[key]))
      const inherited = new Set(groups.map(group))
      const input = h('input', {
        type: 'text',
        class: 'narrow',
        autocomplete: 'off',
        inputmode: 'decimal',
        'aria-label': label,
        value: own.size === 1 && [...own][0] !== undefined ? numText([...own][0]!) : '',
        placeholder: own.size > 1 ? t('zones.mixed') : inherited.size === 1 && [...inherited][0] !== undefined ? numText([...inherited][0]!) : '—',
        disabled: store.readOnly
      })
      input.addEventListener('change', () => setLineDims(ids, { [key]: input.value }))
      return h('label', { class: 'dzrow', dataset: { tip: t('cmd.lineDims.tip') } }, h('span', null, label), input, h('span'))
    }
    return h(
      'div',
      { class: 'dzones dmult' },
      field('height', t('col.height'), g => g?.height),
      groups.some(g => g?.kind === 'length') ? field('width', t('col.width'), g => g?.width) : null
    )
  }

  // ------------------------------------------------------------------ revisions
  function pickRevisionFile(d: DrawingRef) {
    const inp = h('input', { type: 'file', accept: ACCEPT.join(','), class: 'offscreen' })
    document.body.append(inp)
    inp.addEventListener('change', () => {
      const f = inp.files?.[0]
      inp.remove()
      if (f) void newRevision(d, f)
    })
    inp.click()
  }

  /**
   * Make `file` the new revision of the drawing: compare it with the current one by object handles,
   * mark the affected measurements, move the measurements to it — one undoable step.
   */
  async function newRevision(d: DrawingRef, file: File, data?: ArrayBuffer) {
    if (!ACCEPT.some(ext => file.name.toLowerCase().endsWith(ext)) || file.size > MAX_FILE_MB * 1048576) return status(t('status.badExt', { name: file.name, ext: ACCEPT.join(', ') }), 'warn')
    // a PDF stays a PDF, a picture a picture: the sheets of another kind of file are not the same sheets
    const kind = drawingKind(d.name)
    if (drawingKind(file.name) !== kind) return status(t('rev.otherKind', { name: file.name, drawing: drawingTitle(d) }), 'warn')
    const bytes = data ?? (await file.arrayBuffer())
    if ((await sha256Hex(bytes)) === d.fileId) return status(t('rev.sameFile', { name: drawingTitle(d) }), 'warn')
    const cur = store.currentRevision(d)
    // a picture has no objects: no comparison, every measurement is to be checked; PDF pages are compared by geometry
    const comparable = kind !== 'image'
    const label = h('input', { value: nextRevisionLabel(store.revisionsOf(d).map(r => r.label)), maxlength: '40', class: 'rev-label' })
    const note = h('input', { maxlength: '500', placeholder: t('rev.notePh') })
    const cmp = h('input', { type: 'checkbox', checked: true })
    const field = (text: string, control: Node, cls = '') => h('label', { class: 'pd-field' + cls }, h('span', { class: 'pd-label' }, text), control)
    const ok = await new Promise<boolean>(resolve => {
      const dlg = modal(
        t('rev.dlg.title', { name: drawingTitle(d) }),
        [
          h(
            'div',
            { class: 'pd-wide' },
            h('div', { class: 'pd-field' }, h('span', { class: 'pd-label' }, t('rev.dlg.file')), h('span', { class: 'rev-file' }, file.name)),
            field(t('rev.dlg.label'), label),
            field(t('rev.dlg.note'), note),
            h(
              'div',
              { class: 'pd-field top' },
              h('span', { class: 'pd-label' }, t('rev.dlg.compareLabel')),
              comparable
                ? h('label', { class: 'pd-check described' }, cmp, h('span', null, h('span', null, t('rev.dlg.compare', { label: cur.label })), h('span', { class: 'pd-check-note' }, t('rev.dlg.compare.note'))))
                : h('p', { class: 'pd-note rev-nocompare' }, t('rev.dlg.noCompare'))
            ),
            h('p', { class: 'pd-note rev-intro' }, t('rev.dlg.intro', { current: cur.label }))
          )
        ],
        ok => resolve(ok),
        t('rev.dlg.ok')
      )
      dlg.classList.add('print-dialog', 'report-dialog', 'rev-dialog')
      dlg.showModal()
      label.select()
    })
    if (!ok) return
    await tools.stop()
    let view: SessionState['revisionView']
    let summary: Revision['summary']
    let map: Record<string, string> | undefined
    let reviews: ReturnType<typeof reviewLines> | undefined
    let xrefReviews: ReturnType<typeof reviewByXref> = []
    let notCompared = 0
    let unreadHosts = 0
    let hosts = 0
    const newLabel = label.value.trim() || '?'
    setBusy(t('rev.comparing', { name: drawingTitle(d) }))
    try {
      // the previous revision on screen is compared as loaded; otherwise it is read aside (a PDF always is)
      const onScreen = kind === 'cad' && comparable && cmp.checked && session.state.drawingId === d.id && !session.state.viewingRevisionId && shownFileId === d.fileId && engine.isOpen
      const prevSrc = comparable && cmp.checked && !onScreen ? await readDrawingData(d, true) : undefined
      if ((onScreen || prevSrc) && engine.digest) {
        const sheets = kind === 'pdf' ? pdfPagesToCompare(d) : undefined
        const prev = await engine.digest(prevSrc ? { name: d.name, data: prevSrc.data } : undefined, undefined, { sheets })
        const next = await engine.digest({ name: file.name, data: bytes }, undefined, { sheets })
        const diff = kind === 'pdf' ? diffByGeometry(prev, next) : compareDigests(prev, next)
        // a PDF: only the pages read from both files say anything; measurements on the others are to be checked
        const compared = kind === 'pdf' ? (prev.comparedSheets ?? []).filter(id => next.comparedSheets?.includes(id)) : undefined
        reviews = reviewLines(store.project.lines.filter(l => l.drawingId === d.id), diff, next, sheet => sheetTolerance(sheet, next), { byArea: kind === 'pdf', compared })
        notCompared = reviews.filter(r => r.reason === 'notCompared').length
        map = sheetMap(prev, next)
        summary = {
          added: diff.added.length,
          modified: diff.modified.length,
          deleted: diff.deleted.length,
          handleMatch: Math.round(diff.handleMatch * 1000) / 1000,
          check: reviews.filter(r => r.status === 'check').length,
          invalid: reviews.filter(r => r.status === 'invalid').length,
          ...(diff.method ? { method: diff.method } : {})
        }
        view = { drawingId: d.id, label: newLabel, prev, next, diff }
        if (kind === 'cad' && diff.added.length + diff.deleted.length + diff.modified.length) {
          const found = await xrefHostReviews(d, diff, prev, next)
          xrefReviews = found.reviews
          hosts = found.hosts
          unreadHosts = found.unread
        }
      }
      const rec = await local.putFile(file.name, bytes)
      store.addRevision(d.id, { fileId: rec.id, name: file.name, size: rec.size }, { label: newLabel, note: note.value, summary, sheetMap: map, reviews, renumbered: view?.diff.renumbered, xrefReviews })
    } catch (e) {
      status(t('rev.failed', { error: errorText(e) }), 'error')
      return
    } finally {
      setBusy(undefined)
    }
    const flagged = store.project.lines.filter(l => l.drawingId === d.id && l.review).length
    session.set({ revisionView: view, showChanges: !!view, viewingRevisionId: undefined, lineFilter: flagged ? 'review' : session.state.lineFilter })
    // the drawing shows its new file, at the same place
    const keep = viewToKeep(d.id)
    if (session.state.drawingId === d.id) session.set({ drawingId: undefined, layoutId: undefined })
    await openDrawing(d.id)
    await keepView(keep)
    await checkMissing()
    const xrefNote = (view && (view.prev.xrefs?.length || view.next.xrefs?.length) ? ` ${t('rev.xrefNote')}` : '') + (xrefReviews.length ? ` ${t('rev.xrefFlagged', { n: xrefReviews.length, hosts })}` : '')
    const unreadNote = unreadHosts ? ` ${t('rev.xrefUnread', { n: unreadHosts })}` : ''
    const pagesNote = notCompared ? ` ${t('rev.notCompared', { n: notCompared, max: MAX_PDF_COMPARE })}` : ''
    if (summary)
      status(
        (summary.added + summary.modified + summary.deleted === 0
          ? t('rev.doneNoChanges', { label: newLabel, n: flagged })
          : t('rev.doneChanges', { label: newLabel, changes: summary.added + summary.modified + summary.deleted, touched: summary.check + summary.invalid, n: flagged })) + xrefNote + unreadNote + pagesNote,
        flagged ? 'warn' : 'info',
        undoAction()
      )
    else status(t('rev.doneNoCompare', { label: newLabel, n: flagged }), flagged ? 'warn' : 'info', undoAction())
    if (summary?.method === 'geometry' && kind === 'cad') status(t('rev.byGeometry', { pct: Math.round(summary.handleMatch * 100) }), summary.handleMatch < LOW_HANDLE_MATCH ? 'warn' : 'info')
    else if (summary && summary.handleMatch < LOW_HANDLE_MATCH) status(t(kind === 'pdf' ? 'rev.lowMatchPdf' : 'rev.lowMatch', { pct: Math.round(summary.handleMatch * 100) }), 'warn')
  }

  /** Digests of drawings read aside, by file: the drawings that may insert a reference are read once a session. */
  const hostDigests = new Map<string, Promise<DrawingDigest>>()

  /**
   * Measurements of other drawings touched by a new revision of `d` as their external reference: every DWG/DXF
   * drawing with measurements is read aside (once per file a session) to find its inserts of `d`.
   */
  async function xrefHostReviews(d: DrawingRef, diff: Parameters<typeof xrefChangesIn>[2], prev: DrawingDigest, next: DrawingDigest) {
    const reviews: ReturnType<typeof reviewByXref> = []
    let hosts = 0
    const unread = new Set<string>()
    const p = store.project
    const measured = new Set(p.lines.map(l => l.drawingId))
    const candidates = p.drawings.filter(x => x.id !== d.id && x.fileId && measured.has(x.id) && drawingKind(x.name) === 'cad')
    /** The digest of a drawing of the project, read aside once a session; a file that cannot be read is noted. */
    const digestOf = async (x: DrawingRef): Promise<DrawingDigest | undefined> => {
      const fileId = x.fileId
      if (!fileId) return undefined
      let digest = hostDigests.get(fileId)
      if (!digest) {
        digest = (async () => {
          const f = await local.getFile(fileId)
          if (!f) throw new Error('missing')
          return engine.digest!({ name: x.name, data: f.data })
        })()
        hostDigests.set(fileId, digest)
        digest.catch(() => hostDigests.delete(fileId))
      }
      return digest.catch(() => void unread.add(x.id))
    }
    const inner = new Map<string, DrawingDigest>()
    const keyOf = (x: XrefInsert) => `${x.name}|${x.path ?? ''}`
    const loadInner = async (digest: DrawingDigest, depth: number, path: Set<string>) => {
      if (depth <= 1) return
      for (const x of digest.xrefInserts ?? []) {
        const ref = store.drawingByBaseName(xrefBaseName(x.name)) ?? (x.path ? store.drawingByBaseName(xrefBaseName(x.path)) : undefined)
        if (!ref || ref.id === d.id || path.has(ref.id) || inner.has(keyOf(x))) continue
        const sub = await digestOf(ref)
        if (!sub) continue
        inner.set(keyOf(x), sub)
        await loadInner(sub, depth - 1, new Set([...path, ref.id]))
      }
    }
    let k = 0
    for (const host of candidates) {
      setBusy(t('rev.xrefHosts', { k: ++k, n: candidates.length, name: drawingTitle(host) }))
      const hd = await digestOf(host)
      if (!hd?.xrefInserts?.length) continue
      await loadInner(hd, 4, new Set([host.id]))
      const inserts = insertsOfXref(hd, d.name, x => inner.get(keyOf(x)))
      if (!inserts.length) continue
      const changes = xrefChangesIn(hd, d.name, diff, prev, next, inserts)
      const found = reviewByXref(
        p.lines.filter(l => l.drawingId === host.id),
        changes,
        sheet => sheetTolerance(sheet, hd)
      )
      if (found.length) hosts++
      reviews.push(...found)
    }
    return { reviews, hosts, unread: unread.size }
  }

  /**
   * The pages of a PDF drawing worth comparing: those with measurements, in page order, then the one on screen; at
   * most `MAX_PDF_COMPARE` (a few seconds each). Measurements on pages beyond are marked to be checked.
   */
  function pdfPagesToCompare(d: DrawingRef): string[] {
    const num = (id: string) => Number(id.slice(5))
    const measured = [...new Set(store.project.lines.filter(l => l.drawingId === d.id).map(l => l.layoutId))].filter(id => /^page-\d+$/.test(id)).sort((a, b) => num(a) - num(b))
    const shown = session.state.drawingId === d.id && session.state.layoutId && /^page-\d+$/.test(session.state.layoutId) ? [session.state.layoutId] : []
    return [...new Set([...measured, ...shown])].slice(0, MAX_PDF_COMPARE)
  }

  /**
   * Show / hide what changed from the previous revision. The comparison made when the revision was added
   * lives until the page is reloaded; then it is made again (the previous file is read aside).
   */
  async function toggleChanges() {
    const s = session.state
    const d = s.drawingId ? store.drawing(s.drawingId) : undefined
    if (!d) return
    const cur = store.currentRevision(d)
    const rv = s.revisionView
    if (rv?.drawingId === d.id && rv.label === cur.label && !pageNotCompared(rv, s.layoutId)) return session.set({ showChanges: !s.showChanges })
    if (await ensureRevisionView(d)) session.set({ showChanges: true })
  }

  /** A PDF page that the comparison kept in the session has not read (it was made on other pages). */
  function pageNotCompared(rv: RevisionView, layoutId: string | undefined): boolean {
    return !!layoutId && !!rv.next.comparedSheets && !rv.next.comparedSheets.includes(layoutId)
  }

  /** Two digests of PDF pages as one (pages compared at different times). */
  function mergePages(a: DrawingDigest, b: DrawingDigest): DrawingDigest {
    const pages = new Set(b.comparedSheets ?? [])
    const spaces = new Set(Object.entries(b.sheets).filter(([, id]) => pages.has(id)).map(([name]) => name))
    return {
      ...a,
      objects: [...a.objects.filter(o => !spaces.has(o.space)), ...b.objects],
      sheets: { ...a.sheets, ...b.sheets },
      comparedSheets: [...new Set([...(a.comparedSheets ?? []), ...(b.comparedSheets ?? [])])]
    }
  }

  /** The previous revision of a drawing and its file, if it has one. */
  function previousRevision(d: DrawingRef): Revision | undefined {
    const cur = store.currentRevision(d)
    const list = store.revisionsOf(d)
    return list[list.findIndex(r => r.id === cur.id) - 1]
  }

  /** The comparison of the open drawing with its previous revision: kept in the session, made when missing. */
  async function ensureRevisionView(d: DrawingRef): Promise<RevisionView | undefined> {
    const s = session.state
    const cur = store.currentRevision(d)
    const kept = s.revisionView?.drawingId === d.id && s.revisionView.label === cur.label ? s.revisionView : undefined
    if (kept && !pageNotCompared(kept, s.layoutId)) return kept
    const prevRev = previousRevision(d)
    if (!prevRev || !engine.digest || shownFileId !== d.fileId) return undefined
    const kind = drawingKind(d.name)
    if (kind === 'image') return void status(t('rev.noCompareKind'), 'warn')
    const f = await local.getFile(prevRev.fileId)
    if (!f) return void status(t('rev.fileMissing', { label: prevRev.label }), 'error')
    setBusy(t('rev.comparing', { name: drawingTitle(d) }))
    try {
      const sheets = kind === 'pdf' && s.layoutId ? [s.layoutId] : undefined
      const prev = await engine.digest({ name: prevRev.name, data: f.data }, undefined, { sheets })
      const next = await engine.digest(undefined, undefined, { sheets })
      if (session.state.drawingId !== d.id) return undefined
      const p2 = kept ? mergePages(kept.prev, prev) : prev
      const n2 = kept ? mergePages(kept.next, next) : next
      const view: RevisionView = { drawingId: d.id, label: cur.label, prev: p2, next: n2, diff: kind === 'pdf' ? diffByGeometry(p2, n2) : compareDigests(p2, n2) }
      session.set({ revisionView: view })
      return view
    } catch (e) {
      status(t('rev.failed', { error: errorText(e) }), 'error')
      return undefined
    } finally {
      setBusy(undefined)
    }
  }

  // two revisions in colour (the engine draws them; `overlayRevision` = the drawing id while it is on)
  let comparison: { drawingId: string; display: ComparisonDisplay } | undefined

  /** Show / hide the previous revision drawn over the current one in colour (DWG/DXF). */
  async function toggleOverlay() {
    const s = session.state
    const d = s.drawingId ? store.drawing(s.drawingId) : undefined
    if (s.overlayRevision || !d) return stopOverlay()
    if (drawingKind(d.name) !== 'cad' || !engine.showComparison) return status(t('rev.overlayCad'), 'warn')
    const prevRev = previousRevision(d)
    const view = await ensureRevisionView(d)
    const f = prevRev && (await local.getFile(prevRev.fileId))
    if (!view || !f || session.state.drawingId !== d.id) return
    // colours go by top-level object: a change inside a block would colour the whole insert (often most of the
    // plan), so those are shown by the boxes of "Show changes" instead
    const topLevel = (h: string) => !h.includes('/')
    const display: ComparisonDisplay = {
      prev: { name: prevRev.name, data: f.data },
      added: view.diff.added.filter(o => topLevel(o.h)).map(o => o.h),
      modified: view.diff.modified.filter(m => topLevel(m.after.h)).map(m => m.after.h),
      removed: [...view.diff.deleted.filter(o => topLevel(o.h)).map(o => o.h), ...view.diff.modified.filter(m => topLevel(m.before.h)).map(m => m.before.h)]
    }
    const nested = view.diff.added.length + view.diff.deleted.length + view.diff.modified.length - display.added.length - display.modified.length - (display.removed.length - view.diff.modified.filter(m => topLevel(m.before.h)).length)
    comparison = { drawingId: d.id, display }
    session.set({ overlayRevision: d.id, ...(nested > 0 ? { showChanges: true } : {}) })
    $('#cad').classList.remove('mono')
    setBusy(t('rev.overlayBusy', { label: prevRev.label }))
    try {
      const r = await engine.showComparison(display)
      status(t(r.overlay ? 'rev.overlayOn' : 'rev.overlayPaper', { label: prevRev.label }) + (nested > 0 ? ` ${t('rev.overlayNested', { n: nested })}` : ''))
    } catch (e) {
      status(t('rev.failed', { error: errorText(e) }), 'error')
      void stopOverlay()
    } finally {
      setBusy(undefined)
    }
  }

  async function stopOverlay() {
    if (!comparison && !session.state.overlayRevision) return
    comparison = undefined
    session.set({ overlayRevision: undefined })
    $('#cad').classList.toggle('mono', !!session.state.monochrome)
    await engine.showComparison?.(undefined).catch(() => undefined)
  }

  /** Another sheet of the compared drawing: the previous revision is drawn on the model sheet only. */
  async function followOverlay() {
    const s = session.state
    if (!comparison) return
    if (s.drawingId !== comparison.drawingId || s.viewingRevisionId) return stopOverlay()
    await engine.showComparison?.(comparison.display).catch(() => undefined)
  }

  /** Show an older revision read only (measurements belong to the current one). */
  async function viewRevision(d: DrawingRef, r: Revision) {
    if (r.id === store.currentRevision(d).id) return backToCurrent(d.id)
    const f = await local.getFile(r.fileId)
    if (!f) return status(t('rev.fileMissing', { label: r.label }), 'error')
    const keep = viewToKeep(d.id)
    session.set({ viewingRevisionId: r.id, drawingId: undefined, layoutId: undefined, selectedLineIds: [] })
    await openDrawing(d.id, undefined, true, { data: f.data, name: r.name })
    await keepView(keep)
    renderRevisionBanner()
    status(t('rev.viewing', { label: r.label, name: drawingTitle(d) }))
  }

  async function backToCurrent(id = session.state.drawingId) {
    if (!id) return
    const view = viewToKeep(id)
    session.set({ viewingRevisionId: undefined, drawingId: undefined, layoutId: undefined })
    renderRevisionBanner()
    await openDrawing(id)
    await keepView(view)
  }

  /** The sheet and view of a drawing that is reopened with another revision of its file. */
  function viewToKeep(id: string): { sheet: string; box: Box } | undefined {
    if (session.state.drawingId !== id || !engine.isOpen) return undefined
    const sheet = engine.layouts().find(l => l.id === engine.activeLayoutId())?.name
    const box = engine.viewBox?.()
    return sheet && box ? { sheet, box } : undefined
  }

  /** Same sheet (by name) and same place after reopening: revisions are compared where the user looks. */
  async function keepView(v: { sheet: string; box: Box } | undefined) {
    if (!v || !engine.isOpen || !engine.setViewBox) return
    const layout = engine.layouts().find(l => l.name === v.sheet)
    if (!layout) return
    if (engine.activeLayoutId() !== layout.id) await showSheet(layout.id)
    fitted.add(layout.id)
    viewShown++
    requestAnimationFrame(() => requestAnimationFrame(() => engine.isOpen && engine.activeLayoutId() === layout.id && engine.setViewBox?.(v.box)))
  }

  function renderRevisionBanner() {
    const el = $('#revBanner')
    const d = store.drawing(session.state.drawingId)
    const r = d && session.state.viewingRevisionId ? store.revisionsOf(d).find(x => x.id === session.state.viewingRevisionId) : undefined
    if (!d || !r) {
      el.hidden = true
      return
    }
    el.hidden = false
    replace(el, icon('info', 'ico sm'), h('span', { class: 'msg' }, t('rev.banner', { label: r.label, current: store.currentRevision(d).label })), h('button', { class: 'btn small primary', onclick: () => void backToCurrent() }, t('rev.cmd.back')))
  }

  function revisionsDialog(d: DrawingRef) {
    const cur = store.currentRevision(d)
    const list = [...store.revisionsOf(d)].reverse()
    const viewing = session.state.drawingId === d.id ? session.state.viewingRevisionId : undefined
    const body = h(
      'div',
      { class: 'projlist' },
      ...list.map(r => {
        const isCur = r.id === cur.id
        // the current revision: a button only to come back to it from an earlier one on screen
        const action = isCur
          ? viewing
            ? h('button', { type: 'button', class: 'btn', onclick: () => { dlg.close(); void backToCurrent(d.id) } }, t('rev.cmd.back'))
            : null
          : r.id === viewing
            ? h('span', { class: 'pd-badge' }, t('rev.onScreen'))
            : h('button', { type: 'button', class: 'btn', onclick: () => { dlg.close(); void viewRevision(d, r) } }, t('rev.view'))
        return h(
          'div',
          { class: 'projrow' + (isCur ? ' current' : '') },
          h(
            'div',
            { class: 'proj-info' },
            h('div', { class: 'proj-name' }, h('b', null, t('rev.row.title', { label: r.label })), isCur ? h('span', { class: 'pd-badge' }, t('rev.current')) : null),
            h('div', { class: 'muted' }, `${new Date(r.addedAt).toLocaleString(intlLocale(), { dateStyle: 'short', timeStyle: 'short' })} · ${r.name}`),
            r.note ? h('div', null, r.note) : null,
            r.summary
              ? h('div', { class: 'muted' }, t('rev.row.summary', { added: r.summary.added, modified: r.summary.modified, deleted: r.summary.deleted, check: r.summary.check, invalid: r.summary.invalid }) + (r.summary.method === 'geometry' ? ` · ${t('rev.row.byGeometry')}` : ''))
              : null
          ),
          action ? h('div', { class: 'proj-actions' }, action) : null
        )
      })
    )
    const dlg = modal(t('rev.dlg.list', { name: drawingTitle(d) }), [h('div', { class: 'pd-wide' }, body)], () => undefined, t('cmd.close'), false)
    dlg.classList.add('print-dialog', 'report-dialog', 'list-dialog')
    dlg.querySelector('.dlg-buttons')?.prepend(
      h(
        'span',
        { class: 'tpl-foot' },
        h('button', { type: 'button', class: 'btn', disabled: store.readOnly, onclick: () => { dlg.close(); pickRevisionFile(d) } }, icon('plus', 'ico xs'), t('rev.cmd.new')),
        list.length > 1 ? h('button', { type: 'button', class: 'btn', onclick: () => { dlg.close(); openTotals(d.id) } }, icon('report', 'ico xs'), t('rev.cmd.totals')) : null
      )
    )
    dlg.showModal()
  }

  /** The next measurement needing review: select it and show it on the drawing. */
  function nextToCheck() {
    const rank = (l: MeasureLine) => (l.review === 'invalid' ? 0 : l.review === 'check' ? 1 : 2)
    const all = store.project.lines.filter(l => l.review).sort((a, b) => rank(a) - rank(b))
    if (!all.length) return
    const cur = session.state.selectedLineIds[0]
    const i = all.findIndex(l => l.id === cur)
    const l = all[(i + 1) % all.length]
    session.set({ activeGroupId: l.groupId, activeGroupFolderId: undefined, multiGroupIds: undefined, lineFilter: 'review' })
    void selectLine(l, true)
    status(t('rev.nextOf', { i: ((i + 1) % all.length) + 1, n: all.length }))
  }

  async function deleteInvalid() {
    const list = store.invalidLines(session.state.drawingId)
    if (!list.length) return
    if (!(await confirmDlg(t('rev.deleteInvalid.title'), t('rev.deleteInvalid.text', { n: list.length }), t('cmd.delete'), { danger: true, note: t('dlg.canUndo') }))) return
    store.removeLines(list.map(l => l.id))
    status(t('status.linesDeleted', { n: list.length }), 'info', undoAction())
  }

  /** "Totals A → B": two releases, a release and now, or two revisions of a drawing. */
  function openTotals(drawingId?: string, from?: string) {
    const ok = totalsDialog({
      project: store.project,
      now: id => (id ? store.drawingTotals(id) : store.groupTotals()),
      drawingId,
      from,
      save: (name, data) => {
        download(`${safeFileName(name.replace(/\.xlsx$/, ''))}.xlsx`, new Blob([data as Uint8Array<ArrayBuffer>], { type: XLSX_TYPE }))
        status(t('status.xlsxExported'))
      }
    })
    if (!ok) status(t('totals.nothing'), 'warn')
  }

  /** Releases of the project: label, date, note and the group totals at that moment. */
  function releasesDialog() {
    const list = [...(store.project.releases ?? [])].reverse()
    const pending = store.project.lines.filter(l => l.review).length
    const label = h('input', { id: 'rel-label', value: t('release.default', { n: (store.project.releases?.length ?? 0) + 1 }), maxlength: '60' })
    const note = h('input', { id: 'rel-note', maxlength: '1000', placeholder: t('release.notePh') })
    const unitOf = (k: GroupKind) => t(`unit.${k}`)
    const when = (iso: string) => new Date(iso).toLocaleString(intlLocale(), { dateStyle: 'short', timeStyle: 'short' })
    const section = (title: string, ...children: (Node | null)[]) => h('section', { class: 'pd-sec' }, h('h4', null, title), ...children)
    const field = (text: string, control: Node, id?: string) => h('div', { class: 'pd-field' }, h('label', { class: 'pd-label', ...(id ? { for: id } : {}) }, text), control)
    const release = (r: Release) => {
      const totals = h(
        'table',
        { class: 'kv rel-totals', hidden: true },
        ...r.totals.map(x =>
          h('tr', null, h('th', null, x.name), h('td', { class: 'num' }, `${fmt(x.value, x.kind === 'count' ? 0 : 3)} ${unitOf(x.kind)}`), h('td', { class: 'muted' }, x.pending ? t('release.pending', { value: fmt(x.pending, 3) }) : ''))
        )
      )
      const chevron = icon('chevronRight', 'ico sm rel-chevron')
      const toggle = h(
        'button',
        {
          type: 'button',
          class: 'rel-toggle',
          'aria-expanded': 'false',
          onclick: () => {
            const open = totals.hidden
            totals.hidden = !open
            toggle.setAttribute('aria-expanded', String(open))
            chevron.classList.toggle('open', open)
          }
        },
        chevron,
        h('span', { class: 'rel-title' }, h('b', null, r.label), h('span', { class: 'muted' }, ` · ${when(r.createdAt)} · ${t('release.groups', { n: r.totals.length })}`), r.note ? h('span', { class: 'rel-note' }, r.note) : null)
      )
      const more = h('button', { type: 'button', class: 'btn pd-icon-btn', 'aria-label': t('release.more'), dataset: { tip: t('release.more') } }, icon('more', 'ico sm'))
      more.addEventListener('click', () =>
        openMenu(
          more,
          [
            {
              label: t('release.delete'),
              icon: 'trash',
              danger: true,
              run: async () => {
                if (!(await confirmDlg(t('release.delete'), t('release.delete.text', { label: r.label }), t('cmd.delete'), { danger: true }))) return
                store.removeRelease(r.id)
                dlg.close()
                releasesDialog()
              }
            }
          ],
          { parent: dlg }
        )
      )
      const compare = h('button', { type: 'button', class: 'btn', onclick: () => { dlg.close(); openTotals(undefined, `release:${r.id}`) } }, icon('swap', 'ico xs'), t('release.compare'))
      return h('div', { class: 'rel-row' }, h('div', { class: 'rel-head' }, toggle, compare, more), totals)
    }
    const create = h(
      'button',
      {
        type: 'button',
        class: 'btn',
        onclick: () => {
          const r = store.addRelease(label.value, note.value)
          status(t('release.added', { label: r.label }), 'info', undoAction())
          dlg.close()
          releasesDialog()
        }
      },
      icon('plus', 'ico xs'),
      t('release.add')
    )
    const body = h(
      'div',
      { class: 'pd-wide' },
      h('p', { class: 'pd-note rel-intro' }, t('release.intro')),
      pending ? h('p', { class: 'warntext small' }, t('release.pendingNote', { n: pending })) : null,
      section(t('release.new'), field(t('release.label'), label, 'rel-label'), field(t('rev.dlg.note'), note, 'rel-note'), h('div', { class: 'pd-field' }, h('span'), h('div', null, create))),
      section(t('release.list'), list.length ? h('div', { class: 'rel-list' }, ...list.map(release)) : h('p', { class: 'pd-note' }, t('release.none')))
    )
    const dlg = modal(t('release.title'), [body], () => closeMenu(), t('cmd.close'), false)
    dlg.classList.add('print-dialog', 'report-dialog')
    dlg.showModal()
    label.select()
  }

  // ------------------------------------------------------------------ saved views
  async function saveView() {
    const sh = sheet()
    if (!sh || !engine.viewBox) return
    const n = (store.project.views ?? []).filter(v => v.drawingId === sh.drawingId && v.layoutId === sh.layoutId).length
    const name = await askText(t('dlg.saveView'), t('dlg.viewName'), t('view.defaultName', { n: n + 1 }))
    if (!name) return
    const hiddenLayers = engine.layers().filter(l => !l.visible).map(l => l.name)
    const rotation = engine.viewRotation?.() ?? 0
    store.addView({ name, drawingId: sh.drawingId, layoutId: sh.layoutId, box: engine.viewBox(), hiddenLayers, ...(rotation ? { rotation } : {}) })
    status(t('status.viewSaved', { name }))
  }

  async function restoreView(v: SavedView) {
    if (session.state.drawingId !== v.drawingId || session.state.layoutId !== v.layoutId) {
      await openDrawing(v.drawingId, v.layoutId)
      if (session.state.drawingId !== v.drawingId) return
      if (engine.activeLayoutId() !== v.layoutId) await showSheet(v.layoutId)
      if (engine.activeLayoutId() !== v.layoutId) return
    }
    // a pending first fit must not undo this
    fitted.add(v.layoutId)
    viewShown++
    if (v.hiddenLayers) {
      const hidden = new Set(v.hiddenLayers)
      for (const l of engine.layers()) if (l.visible === hidden.has(l.name)) engine.setLayerVisible(l.name, !hidden.has(l.name))
      renderLayers()
    }
    if ((engine.viewRotation?.() ?? 0) !== (v.rotation ?? 0)) engine.setViewRotation?.(v.rotation ?? 0)
    if (engine.setViewBox) engine.setViewBox(v.box)
    else engine.zoomToBox(v.box)
    status(t('status.viewShown', { name: v.name }))
  }

  function viewsMenu(): MenuEntry[] {
    const views = store.project.views ?? []
    const sh = sheet()
    const here = views.filter(v => sh && v.drawingId === sh.drawingId && v.layoutId === sh.layoutId)
    const other = views.filter(v => !here.includes(v))
    const where = (v: SavedView) => {
      const d = store.drawing(v.drawingId)
      return d ? drawingTitle(d) : '?'
    }
    return [
      ...(here.length ? [{ header: t('views.thisSheet') }, ...here.map(v => ({ label: v.name, icon: 'bookmark' as IconName, run: () => void restoreView(v) }))] : []),
      ...(other.length ? [{ header: t('views.otherSheets') }, ...other.map(v => ({ label: `${v.name} — ${where(v)}`, icon: 'bookmark' as IconName, run: () => void restoreView(v) }))] : []),
      'sep',
      { label: t('cmd.manageViews'), icon: 'properties', run: () => manageViews() }
    ] as MenuEntry[]
  }

  function manageViews() {
    const body = h('div', { class: 'projlist' })
    const rename = async (v: SavedView) => {
      const n = await askText(t('dlg.renameView'), t('dlg.viewName'), v.name)
      if (n) {
        store.renameView(v.id, n)
        render()
      }
    }
    const remove = async (v: SavedView) => {
      if (await confirmDlg(t('dlg.deleteView'), t('dlg.deleteView.text', { name: v.name }), t('cmd.delete'), { danger: true, note: t('dlg.canUndo') })) {
        store.removeView(v.id)
        render()
      }
    }
    const render = () => {
      const views = store.project.views ?? []
      replace(
        body,
        ...(views.length
          ? views.map(v => {
              const d = store.drawing(v.drawingId)
              const off = v.hiddenLayers?.length ?? 0
              const more = h('button', { type: 'button', class: 'btn pd-icon-btn', 'aria-label': t('views.more'), dataset: { tip: t('views.more') } }, icon('more', 'ico sm'))
              more.addEventListener('click', () =>
                openMenu(more, [{ label: t('cmd.renameItem'), icon: 'rename', run: () => void rename(v) }, 'sep', { label: t('dlg.deleteView'), icon: 'trash', danger: true, run: () => void remove(v) }], { parent: dlg })
              )
              return h(
                'div',
                { class: 'projrow' },
                h('div', { class: 'proj-info' }, h('div', { class: 'proj-name' }, h('b', null, v.name)), h('div', { class: 'muted' }, `${d ? drawingTitle(d) : '?'} · ${off ? t('views.layersOff', { n: off }) : t('views.allLayers')}`)),
                h('div', { class: 'proj-actions' }, h('button', { type: 'button', class: 'btn', onclick: () => { dlg.close(); void restoreView(v) } }, t('views.show')), more)
              )
            })
          : [h('p', { class: 'pd-note views-empty' }, t('views.none'))])
      )
    }
    render()
    const dlg = modal(t('dlg.views'), [h('div', { class: 'pd-wide' }, body)], () => closeMenu(), t('cmd.close'), false)
    dlg.classList.add('print-dialog', 'report-dialog', 'list-dialog')
    dlg.showModal()
  }

  // ------------------------------------------------------------------ groups
  /** A new group: its properties are asked first in the group window; measuring starts after "Create". */
  function newGroup(kind: GroupKind) {
    groupPopup({ create: kind })
  }

  /**
   * One small window for a group: creating it (type, name, colour, marker) and editing the same properties.
   * Nothing changes until OK; Esc or a click outside cancels. The changes are one undo step.
   */
  function groupPopup(target: { create: GroupKind } | { edit: DimensionGroup }) {
    const editing = 'edit' in target ? target.edit : undefined
    let kind: GroupKind = 'edit' in target ? target.edit.kind : target.create
    const parent = editing ? editing.parentId : currentGroupFolder()
    const defaultName = (k: GroupKind) => t('group.defaultName', { kind: t(`kind.${k}`), n: store.project.groups.length + 1 })
    let color = editing ? editing.color : store.nextGroupColor()
    let marker: CountMarker = { ...(editing?.marker ?? DEFAULT_MARKER) }
    let named = false
    // height (a volume's depth) and width (lengths): derived quantities of the group
    const heightIn = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', class: 'narrow', value: editing?.height !== undefined ? numText(editing.height) : '' })
    const widthIn = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', class: 'narrow', value: editing?.width !== undefined ? numText(editing.width) : '' })
    const name = h('input', { value: editing ? groupName(editing) : defaultName(kind), maxlength: '200', autocomplete: 'off', 'aria-label': t('groups.name') })
    name.addEventListener('input', () => (named = true))
    const body = h('div', { class: 'gpop-body' })
    const preset = () => GROUP_COLORS.includes(color.toLowerCase())
    /** "Other colour…": the colour window (the bare system picker does not open in some embedded views). */
    const pickCustom = async () => {
      const c = await askColor(t('color.title', { name: name.value.trim() || defaultName(kind) }), color)
      if (!c) return
      color = c
      render()
    }
    const render = () => {
      const kinds = editing
        ? null
        : h(
            'div',
            { class: 'seg gpop-kinds', role: 'radiogroup', 'aria-label': t('gprops.kind') },
            ...GROUP_KIND_LIST.map(k =>
              h(
                'button',
                {
                  type: 'button',
                  class: 'btn small' + (k === kind ? ' active' : ''),
                  role: 'radio',
                  'aria-checked': String(k === kind),
                  onclick: () => {
                    if (!named) name.value = defaultName(k)
                    kind = k
                    render()
                  }
                },
                icon(KIND_ICON[k], 'ico sm'),
                t(`kind.${k}`)
              )
            )
          )
      const swatches = h(
        'div',
        { class: 'cswatches', role: 'radiogroup', 'aria-label': t('groups.color') },
        ...GROUP_COLORS.map(c =>
          h('button', {
            type: 'button',
            class: 'cswatch' + (color.toLowerCase() === c ? ' active' : ''),
            role: 'radio',
            'aria-checked': String(color.toLowerCase() === c),
            'aria-label': colorName(c),
            dataset: { tip: colorName(c), color: c },
            style: { background: c },
            onclick: () => {
              color = c
              render()
            }
          })
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'cswatch custom' + (preset() ? '' : ' active'),
            role: 'radio',
            'aria-checked': String(!preset()),
            'aria-label': t('cmd.colorCustom'),
            dataset: { tip: preset() ? t('cmd.colorCustom') : `${t('cmd.colorCustom')} (${color.toUpperCase()})` },
            style: preset() ? {} : { background: color },
            onclick: () => void pickCustom()
          },
          icon('palette', 'ico xs')
        )
      )
      const markerPart: Node[] = []
      if (kind === 'count') {
        const shapes = h(
          'div',
          { class: 'shapes', role: 'radiogroup', 'aria-label': t('marker.shape') },
          ...MARKER_SHAPES.map(sh =>
            h(
              'button',
              {
                type: 'button',
                class: 'shape' + (marker.shape === sh ? ' active' : ''),
                role: 'radio',
                'aria-checked': String(marker.shape === sh),
                'aria-label': t(`marker.${sh}`),
                dataset: { tip: t(`marker.${sh}`), shape: sh },
                onclick: () => {
                  marker = { ...marker, shape: sh as MarkerShape }
                  render()
                }
              },
              markerIcon(sh, color, 'ico')
            )
          )
        )
        const size = h('input', { type: 'range', min: String(MARKER_SIZE.min), max: String(MARKER_SIZE.max), step: '1', value: String(marker.size), 'aria-label': t('marker.size') })
        const sizeOut = h('span', { class: 'muted' }, t('marker.px', { n: marker.size }))
        size.addEventListener('input', () => {
          marker = { ...marker, size: Number(size.value) }
          sizeOut.textContent = t('marker.px', { n: marker.size })
        })
        markerPart.push(h('div', { class: 'field' }, t('marker.shape'), shapes), h('label', { class: 'field' }, h('span', { class: 'row' }, t('marker.size'), sizeOut), size))
      }
      heightIn.placeholder = kind === 'volume' ? '1' : '—'
      const dims = h(
        'div',
        { class: 'row wrap gpop-dims' },
        h('label', { class: 'field', dataset: { tip: t(`gprops.height.tip.${kind}`) } }, t(kind === 'volume' ? 'gprops.depth' : 'gprops.height'), heightIn),
        kind === 'length' ? h('label', { class: 'field', dataset: { tip: t('gprops.width.tip') } }, t('gprops.width'), widthIn) : null
      )
      replace(body, ...([kinds, h('label', { class: 'field' }, t('groups.name'), name), h('div', { class: 'field' }, t('groups.color'), swatches), ...markerPart, dims].filter(Boolean) as Node[]))
    }
    render()
    const ok = () => {
      const typed = name.value.trim()
      const height = readDim(heightIn.value)
      const width = kind === 'length' ? readDim(widthIn.value) : undefined
      if (Number.isNaN(height) || Number.isNaN(width)) return status(t('err.badDim'), 'warn')
      if (editing) {
        try {
          store.updateGroup(editing.id, {
            name: typed || undefined,
            color,
            marker: kind === 'count' ? marker : undefined,
            // a volume keeps a depth: an emptied field leaves it as it was
            height: height ?? (kind === 'volume' ? undefined : null),
            width: kind === 'length' ? (width ?? null) : undefined
          })
        } catch (e) {
          status((e as Error).message, 'warn')
        }
        return
      }
      const g = store.addGroup(kind, typed && typed !== defaultName(kind) ? typed : undefined, parent, { color, marker: kind === 'count' ? marker : undefined, height, width })
      reveal('group', parent)
      session.set({ activeGroupId: g.id, activeGroupFolderId: undefined, selectedLineIds: [], multiGroupIds: undefined })
      if (engine.isOpen && !session.state.viewingRevisionId) void tools.start('measure')
    }
    const form = h(
      'form',
      { class: 'gpop' },
      h('div', { class: 'gpop-head' }, h('b', null, editing ? t('gprops.title') : t('gprops.titleNew'))),
      body,
      h(
        'div',
        { class: 'dlg-buttons' },
        h('button', { type: 'button', class: 'btn', onclick: () => pop.close() }, t('cmd.cancel')),
        h('button', { type: 'submit', class: 'btn primary' }, editing ? t('cmd.ok') : t('gprops.create'))
      )
    )
    form.addEventListener('submit', e => {
      e.preventDefault()
      pop.close()
      ok()
    })
    // beside the group's row, or beside the groups pane header; with the left pane hidden, over the drawing
    const row = editing ? document.querySelector<HTMLElement>(`#groups .trow[data-key="${CSS.escape(`i:${editing.id}`)}"]`) : null
    const head = document.querySelector<HTMLElement>('#groupPane h2')
    const anchor = row?.offsetParent ? row : head?.offsetParent ? head : null
    const v = $('#view').getBoundingClientRect()
    const pop = anchor ? openPopover(anchor, form, { side: 'right', label: t('gprops.title') }) : openPopover(new DOMRect(v.left + 16, v.top + 16, 0, 0), form, { label: t('gprops.title') })
    name.focus()
    name.select()
  }

  function selectGroup(g: DimensionGroup) {
    session.set({ activeGroupId: g.id, activeGroupFolderId: undefined, selectedLineIds: [], multiGroupIds: undefined })
  }

  function renameGroup(g: DimensionGroup) {
    groupPopup({ edit: g })
  }

  async function deleteGroup(g: DimensionGroup) {
    const n = store.linesOf(g.id).length
    const rows = store.rowsOfGroup(g.id).length
    const text = `${n ? t('dlg.deleteGroup.text', { name: groupName(g), n }) : t('dlg.deleteGroup.empty', { name: groupName(g) })}${rows ? ` ${t('dlg.deleteGroup.rows', { n: rows })}` : ''}`
    if (!(await confirmDlg(t('dlg.deleteGroup'), text, t('cmd.delete'), { danger: true, note: t('dlg.canUndo') }))) return
    await tools.stop()
    store.removeGroup(g.id)
    status(t('status.groupDeleted', { name: groupName(g) }), 'info', undoAction())
    if (session.state.activeGroupId === g.id) session.set({ activeGroupId: undefined, activeGroupFolderId: g.parentId, selectedLineIds: [] })
  }

  async function renameSelectedGroupItem() {
    const g = activeGroup()
    if (g) return renameGroup(g)
    const f = store.folder('group', session.state.activeGroupFolderId)
    if (f) return renameFolder('group', f)
  }
  async function deleteSelectedGroupItem() {
    const g = activeGroup()
    if (g) return deleteGroup(g)
    const f = store.folder('group', session.state.activeGroupFolderId)
    if (f) return deleteFolder('group', f)
  }

  /** A base colour by its name ("Blue"); any other colour by its code. */
  function colorName(c: string): string {
    const name = BASE_COLOR_NAMES[c.toLowerCase()]
    return name ? t(`color.${name}`) : c.toUpperCase()
  }

  function colorMenu(g: DimensionGroup): MenuEntry[] {
    const swatch = (c: string) => {
      const s = h('span', { class: 'ico sm menu-swatch', style: { background: c } })
      return s as unknown as SVGElement
    }
    return [
      { header: t('cmd.color') },
      ...GROUP_COLORS.map(c => ({ label: colorName(c), icon: swatch(c), checked: g.color.toLowerCase() === c, run: () => store.updateGroup(g.id, { color: c }) })),
      'sep',
      {
        // the group's own colour (not one of the base ones) is named by its code
        label: GROUP_COLORS.includes(g.color.toLowerCase()) ? t('cmd.colorCustom') : `${t('cmd.colorCustom')} (${g.color.toUpperCase()})`,
        icon: 'palette',
        checked: !GROUP_COLORS.includes(g.color.toLowerCase()),
        run: async () => {
          const c = await askColor(t('color.title', { name: groupName(g) }), g.color)
          if (c && store.group(g.id)) store.updateGroup(g.id, { color: c })
        }
      }
    ]
  }

  function markerMenu(g: DimensionGroup): MenuEntry[] {
    const m = g.marker ?? DEFAULT_MARKER
    return [
      { header: t('marker.shape') },
      ...MARKER_SHAPES.map(s => ({ label: t(`marker.${s}`), icon: markerIcon(s, g.color), checked: m.shape === s, run: () => store.setGroupMarker(g.id, { ...m, shape: s }) })),
      'sep',
      { header: t('marker.size') },
      ...MARKER_SIZES.map(px => ({ label: t('marker.px', { n: px }), checked: m.size === px, run: () => store.setGroupMarker(g.id, { ...m, size: px }) }))
    ]
  }

  // ------------------------------------------------------------------ lines
  function selectionLines(): MeasureLine[] {
    const s = session.state
    if (s.selectedLineIds.length) {
      const ids = new Set(s.selectedLineIds)
      return store.project.lines.filter(l => ids.has(l.id))
    }
    return visibleGroupIds().flatMap(id => store.linesOf(id))
  }

  /** Groups shown in the measurements table: the active group or the groups of the selected folder. */
  function visibleGroupIds(): string[] {
    const s = session.state
    if (s.multiGroupIds?.length) return s.multiGroupIds.filter(id => store.group(id))
    if (s.activeGroupId) return store.group(s.activeGroupId) ? [s.activeGroupId] : []
    if (s.activeGroupFolderId) return store.groupsInFolder(s.activeGroupFolderId).map(g => g.id)
    return []
  }

  let deleting = false
  async function deleteSelectedLines() {
    const ids = session.state.selectedLineIds
    if (!ids.length || deleting) return
    deleting = true
    try {
      if (!(await confirmDlg(t('dlg.deleteLines', { n: ids.length }), t('dlg.deleteLines.text', { n: ids.length }), t('cmd.delete'), { danger: true, note: t('dlg.canUndo') }))) return
    } finally {
      deleting = false
    }
    const alive = ids.filter(id => store.project.lines.some(l => l.id === id))
    store.removeLines(alive)
    session.set({ selectedLineIds: [] })
    status(alive.length === 1 ? t('status.lineDeleted') : t('status.linesDeleted', { n: alive.length }), 'info', undoAction())
  }

  async function selectLine(l: MeasureLine, zoom = false) {
    const keepFolder = session.state.activeGroupFolderId && !session.state.activeGroupId
    session.set(keepFolder ? { selectedLineIds: [l.id] } : { activeGroupId: l.groupId, activeGroupFolderId: undefined, selectedLineIds: [l.id] })
    let moved = false
    if (session.state.drawingId !== l.drawingId || session.state.layoutId !== l.layoutId) {
      await openDrawing(l.drawingId, l.layoutId)
      // another drawing was requested meanwhile, or the drawing did not open
      if (session.state.drawingId !== l.drawingId) return
      // opening a drawing / switching the sheet clears the selection: restore it
      session.set({ selectedLineIds: [l.id] })
      moved = true
    }
    // on another sheet the view is new: show the measurement; on this one bring it on screen when it is off
    if (zoom || moved) zoomToLines([l])
    else bringIntoView(l)
  }

  /** A measurement off the screen: the view moves to it at the same zoom. */
  function bringIntoView(l: MeasureLine) {
    const e = overlay.extentOf(l)
    const vb = engine.viewBox?.()
    if (!e || !vb || !engine.setViewBox || l.drawingId !== session.state.drawingId || l.layoutId !== session.state.layoutId) return
    if (e.maxX >= vb.minX && e.minX <= vb.maxX && e.maxY >= vb.minY && e.minY <= vb.maxY) return
    const cx = (e.minX + e.maxX) / 2
    const cy = (e.minY + e.maxY) / 2
    const w = vb.maxX - vb.minX
    const hh = vb.maxY - vb.minY
    fitted.add(l.layoutId)
    viewShown++
    engine.setViewBox({ minX: cx - w / 2, minY: cy - hh / 2, maxX: cx + w / 2, maxY: cy + hh / 2 })
  }

  function zoomToLines(lines: MeasureLine[]) {
    showMainView('drawing')
    const s = session.state
    const here = lines.filter(l => l.drawingId === s.drawingId && l.layoutId === s.layoutId)
    // counted objects by their own extent (not the marker point)
    const b = boxOf(here.flatMap(l => {
      const e = overlay.extentOf(l)
      return e ? [{ x: e.minX, y: e.minY }, { x: e.maxX, y: e.maxY }] : []
    }))
    if (!b || !s.drawingId || !s.layoutId) return
    // a lone point (a count by points) is shown with about a metre around it, not zoomed in endlessly: a metre
    // by the scale where the measurements are (a PDF page is in millimetres of paper, its views at 1:100…)
    const metre = 1 / store.scaleFor(s.drawingId, s.layoutId, [{ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }]).mpu
    const pad = Math.max(Math.max(b.maxX - b.minX, b.maxY - b.minY) * 0.15, metre)
    // right after opening, the sheet's first "fit all" is still pending: it must not undo this
    fitted.add(s.layoutId)
    viewShown++
    engine.zoomToBox({ minX: b.minX - pad, minY: b.minY - pad, maxX: b.maxX + pad, maxY: b.maxY + pad })
  }

  async function showGroupOnDrawing(ids: string[]) {
    const ls = ids.flatMap(id => store.linesOf(id))
    if (!ls.length) return
    showMainView('drawing')
    const here = ls.filter(l => l.drawingId === session.state.drawingId && l.layoutId === session.state.layoutId)
    if (here.length) return zoomToLines(here)
    const first = ls[0]
    await openDrawing(first.drawingId, first.layoutId)
    zoomToLines(ls)
  }

  function undo() {
    void tools.stop()
    const l = store.undo()
    status(l ? t('status.undone', { label: l }) : t('status.nothingUndo'), 'info', l ? { label: t('cmd.redo'), run: () => redo() } : undefined)
  }
  function redo() {
    void tools.stop()
    const l = store.redo()
    status(l ? t('status.redone', { label: l }) : t('status.nothingRedo'))
  }

  /** Undo / redo history: the latest step first; choosing a step undoes (redoes) it and every later one. */
  function historyMenu(kind: 'undo' | 'redo'): MenuEntry[] {
    const labels = kind === 'undo' ? store.undoLabels() : store.redoLabels()
    return [
      { header: t(kind === 'undo' ? 'cmd.undoHistory' : 'cmd.redoHistory') },
      ...labels.map((label, i) => ({
        label,
        keys: i ? t('history.steps', { n: i + 1 }) : undefined,
        run: () => {
          void tools.stop()
          const n = kind === 'undo' ? store.undoSteps(i + 1) : store.redoSteps(i + 1)
          status(t(kind === 'undo' ? 'status.undoneN' : 'status.redoneN', { n }))
        }
      }))
    ]
  }

  // ------------------------------------------------------------------ project
  /**
   * Show another project. One from this browser's storage opens read only when another tab edits it; one
   * from a file (import, package) replaces the stored one, so it is refused while another tab edits it.
   * Returns false when it was refused.
   */
  async function switchProject(p: Project, undo?: UndoLog, fromStorage = false): Promise<boolean> {
    if (!fromStorage && (await lock.lockedElsewhere(p.id))) {
      status(t('readOnly.replaceLocked', { name: projectName(p) }), 'error')
      return false
    }
    await tools.stop()
    await opens.settle()
    if (store.readOnly) saver.drop()
    else await saver.flush()
    const state = await lock.open(p.id)
    // read only before the new project arrives: it must not be saved from here
    store.readOnly = state === 'view'
    for (const key of goneRegions.keys()) setNotice(key, undefined)
    goneRegions.clear()
    projectOpen = true
    store.load(p, state === 'edit' ? undo : undefined)
    setReadOnly(state === 'view', false)
    if (state === 'edit') await local.saveProject(p, store.undoLog())
    collapsed = loadCollapsed()
    session.set({ drawingId: undefined, layoutId: undefined, activeGroupId: p.groups[0]?.id, activeGroupFolderId: undefined, drawingFolderId: undefined, selectedLineIds: [], zoneFilter: {}, sheetFilter: undefined, statusFilter: undefined, overlayRevision: undefined, viewingRevisionId: undefined, revisionView: undefined, showChanges: false })
    renderRevisionBanner()
    missingBannerHidden = false
    await checkMissing()
    status(state === 'view' ? t('readOnly.opened', { name: projectName(p) }) : t('status.project', { name: projectName(p) }), state === 'view' ? 'warn' : 'info')
    return true
  }

  /** Open a project of this browser; an unreadable one is reported, a repaired one too. */
  async function openStoredProject(id: string) {
    try {
      const p = await local.loadProject(id)
      if (!p) return
      await switchProject(p.project, p.undo, true)
      if (p.repaired) status(t('load.repaired', p.repaired), 'warn')
    } catch (e) {
      console.error(e)
      status(t('load.failed', { error: (e as Error).message }), 'error', undefined, 'storage')
    }
  }

  async function projectsDialog() {
    const list = await local.listProjects()
    const row = (pr: (typeof list)[number]) => {
      const current = pr.id === store.project.id
      const info = h(
        'div',
        { class: 'proj-info' },
        h('div', { class: 'proj-name' }, h('b', null, pr.name), current ? h('span', { class: 'pd-badge' }, t('dlg.projectOpen')) : null),
        h('div', { class: 'muted' }, t('dlg.projectRow', { date: new Date(pr.updatedAt).toLocaleString(intlLocale(), { dateStyle: 'short', timeStyle: 'short' }), d: pr.drawings, l: pr.lines }))
      )
      if (current) return h('div', { class: 'projrow current' }, info)
      const el: HTMLElement = h(
        'div',
        { class: 'projrow' },
        info,
        h(
          'div',
          { class: 'proj-actions' },
          h('button', { type: 'button', class: 'btn', onclick: () => { dlg.close(); void openStoredProject(pr.id) } }, t('cmd.open')),
          h(
            'button',
            {
              type: 'button',
              class: 'btn pd-icon-btn danger',
              'aria-label': t('dlg.deleteProject'),
              dataset: { tip: t('dlg.deleteProject') },
              onclick: async () => {
                if (await lock.lockedElsewhere(pr.id)) return status(t('readOnly.deleteLocked', { name: pr.name }), 'warn')
                if (!(await confirmDlg(t('dlg.deleteProject'), t('dlg.deleteProject.text', { name: pr.name }), t('cmd.delete'), { danger: true, note: t('dlg.deleteProject.note') }))) return
                await local.deleteProject(pr.id)
                // the list stays open: several projects are often cleared in one go
                el.remove()
                status(t('status.projectDeleted', { name: pr.name }), 'info')
              }
            },
            icon('trash', 'ico sm')
          )
        )
      )
      return el
    }
    const body = h('div', { class: 'pd-wide' }, h('div', { class: 'projlist' }, ...list.map(row)))
    const dlg = modal(t('dlg.projects'), [body], () => undefined, t('cmd.close'), false)
    dlg.classList.add('print-dialog', 'report-dialog')
    dlg.showModal()
  }

  async function newProject() {
    const name = await askText(t('dlg.newProject'), t('dlg.projectName'), t('project.defaultName'))
    if (!name) return
    // keeping the suggested default name keeps it language-neutral
    await startProject(name === t('project.defaultName') ? undefined : name)
  }

  /** Start a new project (with the templates marked for new projects). */
  async function startProject(name?: string): Promise<boolean> {
    if (!(await switchProject(emptyProject(name)))) return false
    const tpls = (await loadTemplates()).filter(x => x.forNewProjects)
    if (tpls.length) applyTemplate({ name: tpls.map(x => x.name).join(', '), groups: tpls.flatMap(x => x.groups), zoneCategories: tpls.flatMap(x => x.zoneCategories) }, true)
    return true
  }

  /** A project to put something in: the open one, or a new one started from the start screen. */
  async function ensureProject(): Promise<boolean> {
    return projectOpen || startProject()
  }

  /**
   * Close the project (it is saved and stays in Projects) and show the start screen, with no project. A second
   * call while a drawing still opens waits for the same closing.
   */
  let closing: Promise<void> | undefined
  function closeProject(): Promise<void> {
    return (closing ??= closeNow().finally(() => (closing = undefined)))
  }
  async function closeNow() {
    if (!projectOpen) return
    await tools.stop()
    await opens.settle()
    if (!projectOpen) return
    if (store.readOnly) saver.drop()
    else await saver.flush()
    lock.release()
    for (const key of goneRegions.keys()) setNotice(key, undefined)
    goneRegions.clear()
    const name = projectName(store.project)
    projectOpen = false
    store.readOnly = false
    store.load(emptyProject())
    setReadOnly(false, false)
    await local.setMeta('lastProjectId', null)
    collapsed = loadCollapsed()
    if (mainView === 'workbook') showMainView('drawing')
    session.set({ drawingId: undefined, layoutId: undefined, activeGroupId: undefined, activeGroupFolderId: undefined, drawingFolderId: undefined, selectedLineIds: [], zoneFilter: {}, sheetFilter: undefined, statusFilter: undefined, overlayRevision: undefined, viewingRevisionId: undefined, revisionView: undefined, showChanges: false })
    renderRevisionBanner()
    missingBannerHidden = false
    await checkMissing()
    renderAll()
    status(t('status.projectClosed', { name }))
  }

  async function renameProject() {
    if (!projectOpen) return
    const n = await askText(t('dlg.rename'), t('dlg.projectName'), projectName(store.project))
    if (n) store.rename(n)
  }

  async function importProject(file: File) {
    try {
      if (file.size > 100 * 1048576) throw new Error(t('status.importTooBig'))
      const p = projectFromJson(await file.text())
      if (!(await switchProject(p))) return
      // drawings are not in the project file: offer to find them (a folder or files brought along)
      if (missingDrawings.length) status(t('status.importMissing', { names: missingDrawings.map(drawingTitle).join(', ') }), 'warn', undefined, 'import')
    } catch (e) {
      status(t('status.importFailed', { error: (e as Error).message }), 'error', undefined, 'import')
    }
  }

  function exportJson() {
    download(`${safeFileName(projectName(store.project))}.quantlibre.json`, projectToJson(store.project as Project), 'application/json')
    status(t('status.exported'))
  }
  function exportCsv() {
    download(`${safeFileName(projectName(store.project))}-quantities.csv`, quantitiesCsv(store.project as Project, session.state.zoneFilter), 'text/csv;charset=utf-8')
  }

  async function manualScale() {
    const sh = sheet()
    if (!sh) return status(t('status.openFirst'), 'warn')
    const cur = store.metresPerUnit(sh.drawingId, sh.layoutId)
    const answer = await askValue({
      title: t('dlg.scaleChange.sheet', { sheet: sheetName(sh.layoutName) }),
      info: [[t('dlg.scale.units'), insUnitsName(store.drawing(sh.drawingId)?.insUnits)]],
      label: t('dlg.scale.label'),
      initial: numText(cur),
      unit: t('unit.length'),
      note: t('dlg.scale.note'),
      short: true
    })
    if (answer === null) return
    const v = Number(answer.replace(',', '.').replace(/\s/g, ''))
    if (!(v > 0) || !Number.isFinite(v)) return status(t('err.badScale'), 'warn')
    const n = await changeScale(t('dlg.scaleChange.sheet', { sheet: sheetName(sh.layoutName) }), () => store.setScale(sh.drawingId, sh.layoutId, v, 'manual'))
    if (n !== undefined) status(t('status.scaleSet', { value: fmt(v, 6) }))
  }

  // ------------------------------------------------------------------ scale control

  /**
   * Run a scale change (a store command). When it changes measured values, the user first sees them, was →
   * now, with the group totals, and confirms. `beforeAsk` runs just before that list opens (a popover closes).
   * Undefined — not done: cancelled, or refused (the reason is in the status bar).
   */
  async function changeScale<T>(title: string, run: () => T, beforeAsk?: () => void): Promise<T | undefined> {
    const before = store.project as Project
    let after: Project
    try {
      after = store.simulate(() => void run())
    } catch (e) {
      status((e as Error).message, 'warn')
      return undefined
    }
    const changes = valueChanges(before, after)
    if (changes.length) {
      beforeAsk?.()
      if (!(await scaleChangeDialog(title, before, after, changes))) {
        status(t('status.scaleNotChanged'))
        return undefined
      }
    }
    try {
      return run()
    } catch (e) {
      status((e as Error).message, 'warn')
      return undefined
    }
  }

  /** The values a scale change gives: group totals and each measurement, was → now. */
  function scaleChangeDialog(title: string, before: Project, after: Project, changes: ValueChange[]): Promise<boolean> {
    return new Promise(resolve => {
      const MAX_ROWS = 200
      // the same number of decimals down a column: pieces whole, the rest to 0.01
      const val = (v: number, g: DimensionGroup) => `${fmtFixed(v, g.kind === 'count' ? 0 : 2)} ${t(`unit.${g.kind}` as MessageKey)}`
      const diff = (a: number, b: number) => (a === 0 || a === b ? '—' : t('dlg.scaleChange.percent', { v: `${b >= a ? '+' : ''}${fmtFixed(((b - a) / a) * 100, 1)}` }))
      const ins = (id: string) => after.drawings.find(d => d.id === id)?.insUnits
      // a scale pair in one form: both as ratios (1:1 → 1:2), or both as metres per unit
      const plain = (m: number) => t('det.scaleValue', { value: significant(m) })
      const scales = (was: number, now: number, insUnits: number | undefined) => {
        const a = mpuText(was, insUnits)
        const b = mpuText(now, insUnits)
        return a !== plain(was) && b !== plain(now) ? t('dlg.scaleChange.scales', { was: a, now: b }) : t('dlg.scaleChange.scales', { was: plain(was), now: plain(now) })
      }
      const scaleOf = (c: ValueChange) => scales(c.mpuBefore, c.mpuAfter, ins(c.line.drawingId))
      const oneScale = new Set(changes.map(scaleOf)).size === 1
      const th = (k: MessageKey, num = false) => h('th', num ? { class: 'num' } : null, t(k))
      const td = (v: string, num = false) => h('td', num ? { class: 'num' } : null, v)
      const totals = totalChanges(before, after, changes)
      const pending = changes.filter(c => c.line.review).length
      const body: Node[] = [
        h(
          'div',
          { class: 'pd-wide sc-summary' },
          oneScale ? infoRow(t('dlg.scaleChange.scale'), scaleOf(changes[0])) : null,
          infoRow(t('dlg.scaleChange.affected'), t('dlg.scaleChange.text', { n: changes.length })),
          pending ? infoRow('', h('span', { class: 'muted' }, t('dlg.scaleChange.pending', { n: pending }))) : null
        ),
        h(
          'section',
          { class: 'pd-sec pd-wide' },
          h('h4', null, t('dlg.scaleChange.totals')),
          h(
            'div',
            { class: 'scwrap short' },
            h(
              'table',
              { class: 'sctable' },
              h('thead', null, h('tr', null, th('dlg.scaleChange.group'), th('dlg.scaleChange.was', true), th('dlg.scaleChange.now', true), th('dlg.scaleChange.diff', true))),
              h('tbody', null, ...totals.map(x => h('tr', null, td(groupName(x.group)), td(val(x.before, x.group), true), td(val(x.after, x.group), true), td(diff(x.before, x.after), true))))
            )
          )
        ),
        h(
          'section',
          { class: 'pd-sec pd-wide' },
          h('h4', null, t('dlg.scaleChange.lines')),
          h(
            'div',
            { class: 'scwrap' },
            h(
              'table',
              { class: 'sctable' },
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  th('dlg.scaleChange.group'),
                  th('dlg.scaleChange.sheetCol'),
                  oneScale ? null : th('dlg.scaleChange.scale'),
                  th('dlg.scaleChange.was', true),
                  th('dlg.scaleChange.now', true),
                  th('dlg.scaleChange.diff', true)
                )
              ),
              h(
                'tbody',
                null,
                ...changes
                  .slice(0, MAX_ROWS)
                  .map(c =>
                    h(
                      'tr',
                      null,
                      td(groupName(c.group)),
                      td(sheetName(c.line.layoutName)),
                      oneScale ? null : td(scaleOf(c)),
                      td(val(c.before, c.group), true),
                      td(val(c.after, c.group), true),
                      td(diff(c.before, c.after), true)
                    )
                  )
              )
            )
          ),
          changes.length > MAX_ROWS ? h('p', { class: 'pd-note sc-more' }, t('dlg.scaleChange.more', { n: changes.length - MAX_ROWS })) : null
        )
      ]
      const dlg = valueDialog(modal(title, body, ok => resolve(ok), t('dlg.scaleChange.ok')), 'sc-dialog')
      dlg.showModal()
    })
  }

  /** Short words for how far a scale can be trusted. */
  const TRUST_SHORT: Record<ScaleTrust, MessageKey> = {
    calibrated: 'scale.trust.calibrated',
    checked: 'scale.trust.checked',
    manual: 'scale.trust.manual',
    unchecked: 'scale.trust.unchecked',
    notToScale: 'scaleRegion.notToScale'
  }

  /** How far a scale can be trusted, with the check that holds for it (Details). */
  function trustText(trust: ScaleTrust, check: ScaleCheck | undefined): string {
    if (trust === 'checked' && check)
      return t('scale.trust.checkedAt', { date: new Date(check.at).toLocaleDateString(intlLocale()), known: fmt(check.known, 4), measured: fmt(check.measured, 4) })
    return t(trust === 'unchecked' ? 'scale.trust.uncheckedLong' : TRUST_SHORT[trust])
  }

  /**
   * How far the scale of a sheet can be trusted, as the tree and the status bar judge it: a paper sheet
   * measured through its viewport regions is judged by them, not by its own scale.
   */
  function sheetTrustText(drawingId: string, layoutId: string): string {
    const st = sheetScaleStatus(store.project, drawingId, layoutId)
    if (st.sheetUsed) return trustText(st.sheet, sheetCheck(store.project, drawingId, layoutId))
    return t('scale.trust.viaRegions', { state: t(!st.ok ? 'scale.trust.unchecked' : st.verified ? 'scale.trust.regionsVerified' : 'scale.trust.manual') })
  }

  /** What is not checked on a sheet and how to fix it (tooltip of the mark in the tree and the status bar). */
  function uncheckedTip(d: DrawingRef, st: SheetScaleStatus): string {
    const parts: string[] = []
    if (st.sheetUsed && st.sheet === 'unchecked') parts.push(t('scale.uncheckedSheet', { units: insUnitsName(d.insUnits) }))
    const regions = st.regions.filter(r => r.trust === 'unchecked').map(r => scaleRegionName(r.region))
    if (regions.length) parts.push(t('scale.uncheckedRegions', { n: regions.length, names: regions.join(', ') }))
    parts.push(t('scale.uncheckedFix'))
    return parts.join(' ')
  }

  /** Mark of a sheet in the drawings tree: not checked (warning), calibrated or checked (tick), or none. */
  function scaleTag(d: DrawingRef, layoutId: string): HTMLElement | null {
    const st = sheetScaleStatus(store.project, d.id, layoutId)
    if (!st.ok) return h('span', { class: 'tag warn', dataset: { tip: uncheckedTip(d, st) } }, icon('warning', 'ico xs'))
    return st.verified ? h('span', { class: 'tag', dataset: { tip: t('drawings.scaleVerified') } }, icon('calibrate', 'ico xs')) : null
  }

  /** Once per sheet and session: measuring by a scale nobody checked is said, with a way to check it. */
  const scaleNudged = new Set<string>()
  function nudgeUncheckedScale() {
    const sh = sheet()
    const d = sh && store.drawing(sh.drawingId)
    if (!sh || !d || isCount()) return
    const key = `${sh.drawingId}|${sh.layoutId}`
    if (scaleNudged.has(key)) return
    const st = sheetScaleStatus(store.project, sh.drawingId, sh.layoutId)
    if (st.ok) return
    scaleNudged.add(key)
    status(t('scale.nudge', { sheet: sheetName(sh.layoutName) }), 'warn', { label: t('cmd.checkScale'), run: () => void tools.start('check-scale') })
  }

  async function clearCache() {
    const info = (await engine.cacheInfo?.()) ?? { count: 0, bytes: 0 }
    const text = t('dlg.clearCache.text', { n: info.count, mb: fmt(info.bytes / 1048576, 1) })
    if (!(await confirmDlg(t('cmd.clearCache'), text, t('cmd.clearCache')))) return
    await engine.clearCache?.()
    status(t('status.cacheCleared'))
  }

  function about() {
    const i = engine.info
    infoDlg(t('app.about'), [
      h('p', null, h('b', null, `QuantLibre ${APP_VERSION}`), ` — ${t('app.tagline')}.`),
      h('p', null, COPYRIGHT),
      h('p', null, t('about.license'), ' ', h('a', { href: GPL_URL, target: '_blank', rel: 'noopener noreferrer' }, 'GNU GPL v3')),
      h('p', null, h('b', null, `${t('about.source')} `), h('a', { href: SOURCE_URL, target: '_blank', rel: 'noopener noreferrer' }, SOURCE_URL)),
      h('p', null, t('about.storage')),
      h('p', null, h('b', null, `${t('about.engine')} `), `${i.name} ${i.version}; ${t('about.formats')}: ${i.formats.join(', ')}`),
      h('table', { class: 'lic' }, ...i.licenses.map(l => h('tr', null, h('td', null, l.component), h('td', null, l.license)))),
      h('p', { class: 'muted' }, t('about.fonts')),
      h('p', { class: 'muted' }, t('about.icons'))
    ])
  }

  function shortcutsDialog() {
    /** Each entry: the key combinations ("Ctrl+Z / Ctrl+Y"), and what they do; `Space` and `drag` are translated. */
    type Row = [string, MessageKey]
    const sections: [MessageKey, Row[]][] = [
      [
        'keys.sec.measure',
        [
          ['M', 'cmd.measure'],
          ['N', 'cmd.manual'],
          ['X', 'cmd.cutout'],
          ['R', 'cmd.room'],
          ['Enter', 'cmd.finish'],
          ['Backspace', 'cmd.undoPoint'],
          ['Esc', 'keys.esc']
        ]
      ],
      [
        'keys.sec.draft',
        [
          ['F3', 'cmd.snap'],
          ['F8', 'cmd.ortho'],
          ['F10', 'cmd.polar'],
          ['Tab / Shift+Tab', 'keys.tab']
        ]
      ],
      [
        'keys.sec.view',
        [
          ['F', 'keys.extents'],
          ['+ / −', 'keys.zoom'],
          ['Z', 'cmd.window'],
          ['P', 'cmd.pan'],
          ['Space+drag', 'keys.spacePan'],
          ['L', 'cmd.layers'],
          ['Ctrl+F1', 'cmd.ribbonMin']
        ]
      ],
      [
        'keys.sec.edit',
        [
          ['Ctrl+C', 'cmd.copy'],
          ['Ctrl+Shift+C', 'cmd.copyBase'],
          ['Ctrl+V', 'cmd.paste'],
          ['Ctrl+Z / Ctrl+Y', 'keys.undoRedo'],
          ['Del', 'cmd.deleteLine'],
          ['F2', 'cmd.renameItem'],
          ['Ctrl+G', 'cmd.gotoLine'],
          ['Ctrl+S', 'cmd.export'],
          ['?', 'cmd.shortcuts']
        ]
      ]
    ]
    const keyName = (k: string) => (k === 'Space' ? t('keys.space') : k)
    const combo = (c: string) => {
      const parts = c.split('+').filter(Boolean)
      const out: (Node | string)[] = []
      parts.forEach((k, n) => {
        if (n) out.push(h('span', { class: 'keys-plus' }, '+'))
        out.push(k === 'drag' ? h('span', { class: 'keys-word' }, t('keys.drag')) : h('kbd', null, keyName(k)))
      })
      return out
    }
    const keys = (s: string) => {
      const out: (Node | string)[] = []
      s.split(' / ').forEach((c, n) => {
        if (n) out.push(h('span', { class: 'keys-or' }, '/'))
        out.push(...combo(c === '+' ? '' : c))
        if (c === '+') out.push(h('kbd', null, '+'))
      })
      return out
    }
    const label = (k: MessageKey) => t(k).replace(/…$/, '')
    const section = ([title, rows]: [MessageKey, Row[]]) =>
      h('section', { class: 'pd-sec' }, h('h4', null, t(title)), ...rows.map(([k, l]) => h('div', { class: 'keys-row' }, h('span', { class: 'keys-keys' }, ...keys(k)), h('span', null, label(l)))))
    const dlg = modal(t('cmd.shortcuts'), [h('div', { class: 'keys-cols' }, h('div', null, section(sections[0]), section(sections[1])), h('div', null, section(sections[2]), section(sections[3])))], () => undefined, t('cmd.close'), false)
    valueDialog(dlg, 'keys-dialog')
    dlg.showModal()
  }

  function changeLocale(l: string) {
    if (!isLocale(l)) return
    writeLs(LOCALE_KEY, l)
    setLocale(l)
  }
  onLocaleChange(l => {
    document.documentElement.lang = l
    engine.setUiLocale?.(LOCALES[l].cad, engineTexts(l))
    translateStatic()
    fitRibbonNow()
    renderAll()
    renderSnapStatus()
    renderFontStatus()
    status(t('app.ready'))
  })

  // ------------------------------------------------------------------ wiring
  function showBottomTab(tab: BottomTab) {
    bottomTab = tab
    if (layout.hideBottom) setLayout({ hideBottom: false })
    document.querySelectorAll<HTMLElement>('#bottomTabs button[data-pane]').forEach(x => x.classList.toggle('active', x.dataset.pane === tab))
    document.querySelectorAll<HTMLElement>('#bottomMain .bpanel').forEach(p => (p.hidden = p.dataset.pane !== tab))
    // the measurement table's own tools only with it
    $('#linesTools').hidden = tab === 'checks'
    $('#zoneFilterBar').classList.toggle('off', tab === 'checks')
    if (mainView === 'workbook') showMainView('drawing')
    renderBottomExtras()
    cmds.refresh()
  }
  /** The workbook takes the place of the drawing and the bottom panel; the engine keeps its canvas and size. */
  function showMainView(v: MainView) {
    if (mainView === v || (v === 'workbook' && !projectOpen)) return
    mainView = v
    $('.shell').classList.toggle('wb-mode', v === 'workbook')
    $('#wbView').hidden = v !== 'workbook'
    document.querySelectorAll<HTMLElement>('#modeSwitch button[data-mode]').forEach(b => {
      const on = b.dataset.mode === v
      b.classList.toggle('active', on)
      b.setAttribute('aria-pressed', String(on))
    })
    if (v === 'workbook') wbPane.render()
    cmds.refresh()
  }
  $('#modeSwitch').addEventListener('click', e => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('button[data-mode]')
    if (b) showMainView(b.dataset.mode as MainView)
  })
  function showRibbonTab(tab: string) {
    document.querySelectorAll<HTMLElement>('#tabs button[data-tab]').forEach(x => {
      x.classList.toggle('active', x.dataset.tab === tab)
      x.setAttribute('aria-selected', String(x.dataset.tab === tab))
      if (x.dataset.tab === tab) x.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
    document.querySelectorAll<HTMLElement>('#ribbon .panel').forEach(p => (p.hidden = p.dataset.tab !== tab))
    fitRibbonNow()
    writeLs('quantlibre.ribbonTab', tab)
  }
  $('#tabs').addEventListener('click', e => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('button[data-tab]')
    if (!b) return
    if (layout.ribbonMin) setLayout({ ribbonMin: false })
    showRibbonTab(b.dataset.tab!)
  })
  // on a narrow window the tabs scroll: the mouse wheel scrolls them sideways
  $('#tabs').addEventListener(
    'wheel',
    e => {
      const el = e.currentTarget as HTMLElement
      if (el.scrollWidth <= el.clientWidth || !e.deltaY) return
      e.preventDefault()
      // Firefox with a mouse reports lines (deltaMode 1, about 3 per notch), pages are rare (2)
      el.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? el.clientWidth : 1)
    },
    { passive: false }
  )
  $('#tabs').addEventListener('dblclick', e => {
    if ((e.target as HTMLElement).closest('button[data-tab]')) setLayout({ ribbonMin: !layout.ribbonMin })
  })
  showRibbonTab(readLs<string>('quantlibre.ribbonTab') ?? 'home')
  $('#bottomTabs').addEventListener('click', e => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('button[data-pane]')
    if (b && BOTTOM_TABS.includes(b.dataset.pane as BottomTab)) showBottomTab(b.dataset.pane as BottomTab)
  })
  const langSel = $<HTMLSelectElement>('#lang')
  langSel.value = getLocale()
  langSel.addEventListener('change', () => changeLocale(langSel.value))
  $('#projTitle').addEventListener('click', () => void renameProject())
  $('#sSnap').addEventListener('click', toggleSnap)
  $('#sCheck').addEventListener('click', () => cmds.run('drw.checkScale'))
  $('#sLog').addEventListener('click', () => cmds.run('app.errorLog'))
  $('#sFonts').addEventListener('click', () => cmds.run('view.fonts'))

  const fileInput = $<HTMLInputElement>('#fileInput')
  const projInput = $<HTMLInputElement>('#projInput')
  const xrefInput = $<HTMLInputElement>('#xrefInput')
  xrefInput.addEventListener('change', () => {
    if (xrefInput.files) void addXrefFiles([...xrefInput.files])
    xrefInput.value = ''
  })
  fileInput.addEventListener('change', () => {
    if (fileInput.files) void addFiles([...fileInput.files])
    fileInput.value = ''
  })
  projInput.addEventListener('change', () => {
    if (projInput.files?.[0]) void importProject(projInput.files[0])
    projInput.value = ''
  })
  document.querySelectorAll<HTMLButtonElement>('[data-act=openPackage]').forEach(b => b.addEventListener('click', () => cmds.run('prj.importPackage')))
  document.querySelectorAll<HTMLButtonElement>('[data-act=openDemo]').forEach(b => b.addEventListener('click', () => void openDemo()))
  document.querySelectorAll<HTMLButtonElement>('[data-act=addDrawing]').forEach(b => b.addEventListener('click', () => cmds.run('drw.add')))
  $('#layerSearch').addEventListener('input', () => renderLayers())
  $('#filter').addEventListener('input', () => renderDrawings())
  // a measuring tool needs the left button: leave pan mode when one starts
  session.subscribe(s => {
    // another drawing (or an older revision) on screen: the engine has dropped the colours with the document
    if (comparison && (s.drawingId !== comparison.drawingId || s.viewingRevisionId)) void stopOverlay()
    if (s.tool !== 'idle' && navMode === 'pan') setNav('select')
    // measuring happens on the drawing
    if (s.tool !== 'idle' && mainView === 'workbook') showMainView('drawing')
  })

  // drag & drop of drawings / project files (tree rows use their own drag type)
  const view = $('#view')
  const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')
  window.addEventListener('dragover', e => {
    if (!hasFiles(e)) return
    e.preventDefault()
    view.classList.add('drop')
  })
  window.addEventListener('dragleave', e => {
    if (e.target === document.documentElement || !(e.relatedTarget as Node | null)) view.classList.remove('drop')
  })
  window.addEventListener('drop', e => {
    view.classList.remove('drop')
    if (!hasFiles(e)) return
    e.preventDefault()
    const files = [...(e.dataTransfer?.files ?? [])]
    const pkg = files.find(f => f.name.toLowerCase().endsWith(PACKAGE_EXT))
    if (pkg) return void importPackage(pkg)
    const proj = files.find(f => f.name.endsWith('.json'))
    if (proj) void importProject(proj)
    void addFiles(files.filter(f => f !== proj))
  })

  // keyboard: Tab / Shift+Tab choose the block level while counting (captured before the engine)
  window.addEventListener(
    'keydown',
    e => {
      const picking =
        tools.activeId === 'count-same' ||
        tools.activeId === 'layer-off' ||
        tools.activeId === 'layer-isolate' ||
        (tools.activeId === 'measure' && (store.group(session.state.activeGroupId)?.kind === 'count' || session.state.mode === 'object'))
      // text fields keep their keys; the engine's coordinate box (focused at every prompt) only once typed in
      const el = e.target as HTMLElement
      const typedBox = el.closest?.<HTMLElement>('#cad .ml-floating-input.ql-typed')
      if (typedBox && (e.key === 'Enter' || e.key === ' ') && !e.isComposing && refuseTypedPoint(typedBox)) {
        e.preventDefault()
        e.stopPropagation()
        return
      }
      const inField = !!el.closest?.('dialog, select, textarea, .menu') || !!typedBox || (!!el.closest?.('input') && !el.closest('#cad'))
      if (FIGURE_TOOLS.has(tools.activeId) && !inField) {
        if (e.key === 'Enter') {
          e.preventDefault()
          e.stopPropagation()
          if (el.closest?.('#cad .ml-floating-input')) keyedJustNow = true
          tools.finish()
          return
        }
        if ((e.key === 'Backspace' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey)) && tools.undoPoint()) {
          e.preventDefault()
          e.stopPropagation()
          return
        }
      }
      if (e.code === 'Space' && !inField && engine.isOpen && !el.closest?.('button, .trow')) {
        e.preventDefault()
        e.stopPropagation()
        if (!spaceDown) {
          spaceDown = true
          $('#cad').classList.add('panning')
        }
        return
      }
      if (e.key === 'Tab' && picking) {
        e.preventDefault()
        e.stopPropagation()
        session.set({ blockUp: Math.max(0, session.state.blockUp + (e.shiftKey ? -1 : 1)) })
        refreshHover()
      }
    },
    true
  )
  // ------------------------------------------------------------------ navigation during a tool
  let spaceDown = false
  let panFrom: { x: number; y: number } | undefined
  window.addEventListener(
    'keyup',
    e => {
      if (e.code !== 'Space') return
      spaceDown = false
      panFrom = undefined
      $('#cad').classList.remove('panning')
    },
    true
  )
  window.addEventListener('blur', () => {
    spaceDown = false
    panFrom = undefined
    $('#cad').classList.remove('panning')
  })
  const cadEl = $('#cad')
  // the engine's coordinate boxes next to the cursor: shown only while the pointer is over the drawing (a tool
  // started from the ribbon would show them at a stale place), and named in the UI language for screen readers
  cadEl.addEventListener('pointerenter', () => $('#view').classList.add('ptr-in'))
  // a box is shown once the mouse has moved over the drawing since it appeared: the engine places it then
  // (before, it is wherever the engine left it — at 0, 0 for a tool started from the keyboard)
  cadEl.addEventListener(
    'pointermove',
    () => {
      $('#view').classList.add('ptr-in')
      for (const box of cadEl.querySelectorAll('.ml-floating-input:not(.ql-placed)')) box.classList.add('ql-placed')
    },
    { passive: true }
  )
  cadEl.addEventListener('pointerleave', () => $('#view').classList.remove('ptr-in'))
  // a typed-in box keeps Enter and Backspace; an emptied field counts as untouched (an untouched Y shows the cursor)
  cadEl.addEventListener('input', e => {
    const el = e.target as HTMLInputElement
    const box = el.closest?.('.ml-floating-input')
    if (!box) return
    el.classList.toggle('ql-typed', el.value.trim() !== '')
    box.classList.toggle('ql-typed', !!box.querySelector('input.ql-typed'))
  })
  // after Enter in a placed box the next one comes at the same place with no mouse move: placed at once, or it
  // stays hidden and cannot take the focus
  let placedAt = ''
  let keyedJustNow = false
  const at = (box: HTMLElement) => `${box.style.left},${box.style.top}`
  cadEl.addEventListener('pointermove', () => (keyedJustNow = false), { passive: true })
  /**
   * Enter or Space in a typed-in box: the engine reads only plain numbers, so the text is read here and put back
   * as numbers. True when it cannot be read (the box is marked, the user told).
   */
  function refuseTypedPoint(box: HTMLElement): boolean {
    const [xi, yi] = box.querySelectorAll('input')
    if (!xi || !yi || !engine.resolveTypedPoint) return false
    const p = engine.resolveTypedPoint(xi.value, yi.value, yi.classList.contains('ql-typed'))
    if (!p) {
      xi.classList.add('invalid')
      status(t('engine.inputBad'), 'warn')
      return true
    }
    for (const [el, v] of [[xi, p.x], [yi, p.y]] as const) {
      el.value = String(v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    keyedJustNow = true
    return false
  }
  new MutationObserver(records => {
    for (const r of records)
      for (const n of r.removedNodes)
        if (n instanceof HTMLElement && n.matches('.ml-floating-input.ql-placed')) placedAt = at(n)
    for (const box of cadEl.querySelectorAll<HTMLElement>('.ml-floating-input')) {
      if (keyedJustNow && !box.classList.contains('ql-placed') && at(box) === placedAt) {
        box.classList.add('ql-placed')
        keyedJustNow = false
      }
      const inputs = box.querySelectorAll('input')
      const names = inputs.length > 1 ? [t('engine.inputX'), t('engine.inputY')] : [t('engine.inputValue')]
      inputs.forEach((el, k) => {
        if (names[k] && el.getAttribute('aria-label') !== names[k]) el.setAttribute('aria-label', names[k])
      })
    }
  }).observe(cadEl, { childList: true, subtree: true })
  // Capture phase on the container: the engine's canvas never sees these events, so a pan
  // gesture does not add a measurement point.
  const swallow = (e: Event) => {
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  cadEl.addEventListener(
    'pointerdown',
    e => {
      if (spaceDown && e.button === 0) {
        panFrom = { x: e.clientX, y: e.clientY }
        swallow(e)
        try {
          cadEl.setPointerCapture(e.pointerId)
        } catch {
          /* synthetic or already released pointer: panning still works while over the view */
        }
      } else if (e.button === 2 && FIGURE_TOOLS.has(tools.activeId)) {
        swallow(e)
        tools.finish()
      }
    },
    true
  )
  cadEl.addEventListener(
    'pointermove',
    e => {
      if (!panFrom) return
      engine.panBy(e.clientX - panFrom.x, e.clientY - panFrom.y)
      panFrom = { x: e.clientX, y: e.clientY }
      swallow(e)
    },
    true
  )
  cadEl.addEventListener(
    'pointerup',
    e => {
      if (!panFrom) return
      panFrom = undefined
      swallow(e)
    },
    true
  )
  // ------------------------------------------------------------------ editing the points of a measurement
  // The selected measurement shows handles: drag a point to move it (with object snap), drag the middle of
  // a segment to insert a point, right click a point to delete it. Esc cancels a drag.
  const overlayCanvas = () => $('#view').querySelector<HTMLCanvasElement>('canvas.overlay')!
  // What is dragged: a point of a measurement's outline (`ring` -1), of one of its cut-outs (`ring` k), or
  // of the frame of the scale region being edited.
  type DragWhat = { type: 'line'; lineId: string; ring: number } | { type: 'region'; id: string }
  let vdrag: { what: DragWhat; index: number; points: Pt[]; moved: boolean } | undefined
  let swallowClick = false
  const viewPt = (e: MouseEvent): Pt => {
    const r = overlayCanvas().getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const canEditOnDrawing = () => tools.activeId === 'idle' && !session.state.viewingRevisionId && !store.readOnly && engine.isOpen
  function editTarget(): { l: MeasureLine; kind: GroupKind } | undefined {
    const s = session.state
    if (!canEditOnDrawing() || s.editRegion || s.selectedLineIds.length !== 1) return undefined
    const l = store.project.lines.find(x => x.id === s.selectedLineIds[0])
    const g = l && store.group(l.groupId)
    if (!l || !g || l.drawingId !== s.drawingId || l.layoutId !== s.layoutId || !isEditable(l)) return undefined
    return { l, kind: g.kind }
  }
  /** The scale region whose frame is edited, when it is on the sheet shown. */
  function regionTarget(): ScaleRegion | undefined {
    const s = session.state
    const r = s.editRegion && canEditOnDrawing() ? store.scaleRegion(s.editRegion.id) : undefined
    return r && r.drawingId === s.drawingId && r.layoutId === s.layoutId && r.source !== 'viewport' ? r : undefined
  }
  /** The points of an outline: the measurement's, one of its cut-outs, or the region frame. */
  function ringPoints(what: DragWhat): Pt[] | undefined {
    if (what.type === 'region') return store.scaleRegion(what.id)?.polygon
    const l = store.project.lines.find(x => x.id === what.lineId)
    return what.ring < 0 ? l?.points : l?.cutouts?.[what.ring]
  }
  function handleUnder(e: MouseEvent): { what: DragWhat; hit: HandleHit; min: number } | undefined {
    const toS = (p: Pt) => engine.worldToScreen(p)
    const r = regionTarget()
    if (r) {
      const hit = handleAt(editHandles(r.polygon, 'area'), viewPt(e), toS)
      return hit ? { what: { type: 'region', id: r.id }, hit, min: 3 } : undefined
    }
    const tg = editTarget()
    if (!tg) return undefined
    const found = handleAtRings(lineRings(tg.l, tg.kind), viewPt(e), toS)
    if (!found) return undefined
    return { what: { type: 'line', lineId: tg.l.id, ring: found.ring }, hit: found.hit, min: found.ring < 0 ? minPoints(tg.kind) : 3 }
  }
  /** A point edit the store refused: say why when it is a part of the sheet that is not to scale. */
  function refusedEdit(lineId: string, points: Pt[]) {
    const l = store.project.lines.find(x => x.id === lineId)
    if (!l) return
    const sc = store.scaleFor(l.drawingId, l.layoutId, points)
    if (sc.notToScale) status(t('edit.notToScale', { name: scaleRegionName(sc.region!) }), 'warn')
  }
  /** New points of an outline (dragged, or with a point deleted), saved as one undo step. */
  async function commitPoints(what: DragWhat, points: Pt[]) {
    if (what.type === 'region') {
      const r = store.scaleRegion(what.id)
      if (!r) return
      const n = await changeScale(t('dlg.scaleChange.regionFrame', { name: scaleRegionName(r) }), () => store.setScaleRegionPolygon(what.id, points))
      if (n !== undefined) status(t('status.regionFrame', { name: scaleRegionName(r), n }), 'info', undoAction())
      return
    }
    if (what.ring >= 0) {
      const res = store.editLineCutout(what.lineId, what.ring, points)
      if ('refused' in res) {
        const msg = ({ split: 'edit.cutoutSplits', empty: 'edit.cutoutEmpty', nothing: 'edit.cutoutNothing', degenerate: 'edit.cutoutDegenerate', bad: undefined } as const)[res.refused]
        if (msg) status(t(msg), 'warn')
        return
      }
      const g = store.group(res.line.groupId)!
      status(t('edit.cutoutChanged', { value: fmt(res.line.value, 3), unit: t(`unit.${g.kind}`) }), 'info', undoAction())
      return
    }
    const before = store.project.lines.find(x => x.id === what.lineId)
    const l = store.editLinePoints(what.lineId, points)
    if (!l) return refusedEdit(what.lineId, points)
    const g = store.group(l.groupId)!
    status(t(before?.method === 'object' ? 'edit.changedObject' : 'edit.changed', { value: fmt(l.value, 3), unit: t(`unit.${g.kind}`) }), 'info', undoAction())
    if (isAreaKind(g.kind) && isSelfIntersecting(l.points)) status(t('tool.selfIntersect'), 'warn')
  }
  /** Show the points being dragged (not saved yet). */
  function showDrag(d: NonNullable<typeof vdrag>) {
    if (d.what.type === 'region') session.set({ editRegion: { id: d.what.id, points: [...d.points] } })
    else session.set({ editPoints: { lineId: d.what.lineId, points: [...d.points], ...(d.what.ring >= 0 ? { cutout: d.what.ring } : {}) } })
  }

  function endDrag(commit: boolean) {
    const d = vdrag
    vdrag = undefined
    const er = session.state.editRegion
    session.set({ editPoints: undefined, ...(er ? { editRegion: { id: er.id } } : {}) })
    session.setPreview({ snap: undefined, cursor: undefined })
    if (!d || !commit || !d.moved) return
    void commitPoints(d.what, d.points)
  }
  /** Start editing the frame of a scale region on the drawing (its sheet must be shown). */
  async function editRegionFrame(id: string) {
    // the tool must be idle first: editing ends as soon as a tool runs
    await tools.stop()
    session.set({ editRegion: { id }, selectedLineIds: [] })
    const r = store.scaleRegion(id)
    if (r) status(t('status.regionFrameHint', { name: scaleRegionName(r) }))
  }
  function endRegionEdit() {
    if (vdrag?.what.type === 'region') endDrag(false)
    if (session.state.editRegion) session.set({ editRegion: undefined })
  }
  // the frame is edited only while nothing else happens on its sheet
  session.subscribe(s => {
    if (!s.editRegion || vdrag) return
    const r = store.scaleRegion(s.editRegion.id)
    if (!r || s.tool !== 'idle' || s.viewingRevisionId || r.drawingId !== s.drawingId || r.layoutId !== s.layoutId) session.set({ editRegion: undefined })
  })
  cadEl.addEventListener(
    'pointerdown',
    e => {
      if (spaceDown || e.button !== 0) return
      const u = handleUnder(e)
      if (!u) {
        // a click beside the frame being edited ends the editing
        if (session.state.editRegion && regionTarget()) {
          swallow(e)
          swallowClick = true
          endRegionEdit()
        }
        return
      }
      const src = ringPoints(u.what)
      if (!src) return
      swallow(e)
      swallowClick = true
      try {
        cadEl.setPointerCapture(e.pointerId)
      } catch {
        /* synthetic pointer */
      }
      const points = src.map(q => ({ ...q }))
      const index = u.hit.kind === 'vertex' ? u.hit.index : u.hit.after + 1
      if (u.hit.kind === 'mid') points.splice(index, 0, { ...u.hit.p })
      vdrag = { what: u.what, index, points, moved: u.hit.kind === 'mid' }
      showDrag(vdrag)
    },
    true
  )
  cadEl.addEventListener(
    'pointermove',
    e => {
      if (panFrom) return
      if (!vdrag) {
        cadEl.classList.toggle('vhover', !!handleUnder(e))
        return
      }
      swallow(e)
      const w = engine.screenToWorld(viewPt(e))
      const snap = session.state.snapOn ? engine.snapAt(w, ctx.snapModes()) : null
      vdrag.points[vdrag.index] = snap?.p ?? w
      vdrag.moved = true
      showDrag(vdrag)
      session.setPreview({ snap: snap ?? undefined })
    },
    true
  )
  // the callout of the measurement under the cursor (not while panning or dragging)
  cadEl.addEventListener('pointermove', e => overlay.setHover(panFrom || vdrag || spaceDown || e.buttons ? undefined : viewPt(e)), true)
  cadEl.addEventListener('pointerleave', () => overlay.setHover(undefined))
  cadEl.addEventListener(
    'pointerup',
    e => {
      if (!vdrag) return
      swallow(e)
      endDrag(true)
    },
    true
  )
  window.addEventListener(
    'keydown',
    e => {
      // Esc cancels a drag before anything else sees it; ending the frame editing is an ordinary key
      // (below), so a dialog, a menu or a text field keeps its own Esc
      if (e.key !== 'Escape' || !vdrag) return
      e.preventDefault()
      e.stopPropagation()
      endDrag(false)
    },
    true
  )

  for (const type of ['mousedown', 'mouseup', 'click', 'dblclick'] as const)
    cadEl.addEventListener(
      type,
      e => {
        if (spaceDown || (e.button === 2 && FIGURE_TOOLS.has(tools.activeId)) || vdrag) return swallow(e)
        // the click that ends a drag of a point is not a click on the drawing
        if (swallowClick && (type === 'click' || type === 'mouseup' || type === 'mousedown')) {
          if (type === 'click') swallowClick = false
          swallow(e)
        }
      },
      true
    )
  // a click on a measurement selects it (Ctrl adds or removes it) and the table shows its row; a click on
  // nothing clears the selection. Any measurement of the sheet answers, also of groups not highlighted.
  cadEl.addEventListener(
    'click',
    e => {
      const s = session.state
      if (e.button !== 0 || tools.activeId !== 'idle' || navMode !== 'select' || spaceDown || !engine.isOpen || s.viewingRevisionId) return
      const id = overlay.lineAt(viewPt(e))
      const many = e.ctrlKey || e.metaKey
      if (!id) {
        if (s.selectedLineIds.length && !many && !e.shiftKey) session.set({ selectedLineIds: [] })
        return
      }
      const l = store.project.lines.find(x => x.id === id)
      if (!l) return
      revealRow = true
      if (many) {
        const ids = new Set(s.selectedLineIds)
        if (ids.has(id)) ids.delete(id)
        else ids.add(id)
        session.set({ selectedLineIds: [...ids] })
        return
      }
      // a measurement of a group the table does not show: the table switches to its group
      const shown = visibleGroupIds().includes(l.groupId)
      session.set(shown ? { selectedLineIds: [id] } : { activeGroupId: l.groupId, activeGroupFolderId: undefined, multiGroupIds: undefined, selectedLineIds: [id] })
    },
    true
  )
  cadEl.addEventListener(
    'contextmenu',
    e => {
      if (FIGURE_TOOLS.has(tools.activeId)) return swallow(e)
      const u = handleUnder(e)
      if (!u) return
      swallow(e)
      const what = u.what
      const src = ringPoints(what) ?? []
      const items: MenuEntry[] = []
      if (u.hit.kind === 'vertex') {
        const i = u.hit.index
        items.push({ label: t('edit.deletePoint'), icon: 'trash', disabled: src.length <= u.min, run: () => void commitPoints(what, src.filter((_, j) => j !== i)) })
      }
      // a cut-out can be taken back on its own
      if (what.type === 'line' && what.ring >= 0)
        items.push({
          label: t('edit.removeCutout'),
          icon: 'cutout',
          run: () => {
            const res = store.editLineCutout(what.lineId, what.ring, null)
            if ('line' in res) status(t('edit.cutoutRemoved', { value: fmt(res.line.value, 3), unit: t(`unit.${store.group(res.line.groupId)!.kind}`) }), 'info', undoAction())
          }
        })
      if (what.type === 'region') items.push({ label: t('edit.regionDone'), icon: 'check', run: () => endRegionEdit() })
      if (items.length) openMenu({ x: e.clientX, y: e.clientY }, items)
    },
    true
  )

  // application shortcuts (physical keys: they work in any keyboard layout)
  window.addEventListener('keydown', e => {
    const target = e.target as HTMLElement
    if (target.closest?.('input, textarea, select, dialog, .menu')) return
    const k = e.key
    const mod = e.ctrlKey || e.metaKey
    if (mod && e.code === 'KeyZ') {
      e.preventDefault()
      return e.shiftKey ? redo() : undo()
    }
    if (mod && e.code === 'KeyY') {
      e.preventDefault()
      return redo()
    }
    if (mod && e.code === 'KeyS') {
      e.preventDefault()
      return exportJson()
    }
    if (mod && e.code === 'KeyG') {
      e.preventDefault()
      return cmds.run('ln.goto')
    }
    if (mod && e.code === 'KeyP') {
      e.preventDefault()
      return cmds.run('prj.print')
    }
    // copy and paste of measurements (text fields keep their own: they returned above)
    if (mod && e.code === 'KeyC' && session.state.selectedLineIds.length) {
      e.preventDefault()
      return cmds.run(e.shiftKey ? 'ln.copyBase' : 'ln.copy')
    }
    if (mod && e.code === 'KeyV' && clipboard) {
      e.preventDefault()
      return cmds.run('ln.paste')
    }
    if (mod && k === 'F1') {
      e.preventDefault()
      return cmds.run('view.ribbon')
    }
    if (mod || e.altKey) return
    if (k === 'F3') {
      e.preventDefault()
      return toggleSnap()
    }
    if (k === 'F8') {
      e.preventDefault()
      return setOrtho(!session.state.ortho)
    }
    if (k === 'F10') {
      e.preventDefault()
      return setPolar(!session.state.polar)
    }
    if (k === 'F2' && !target.closest?.('.trow')) return cmds.run('grp.rename')
    if (k === 'Delete' && tools.activeId === 'idle' && !target.closest?.('.trow')) return void deleteSelectedLines()
    if (k === 'Enter' && (FIGURE_TOOLS.has(tools.activeId) || tools.activeId === 'manual')) return tools.finish()
    if (k === 'Escape') {
      if (tools.activeId !== 'idle') return void tools.stop()
      if (session.state.editRegion) return endRegionEdit()
      if (layersOpen) return setLayersOpen(false)
      if (navMode === 'pan') return setNav('select')
      return
    }
    if (target.closest?.('.trow') && (k === 'ArrowUp' || k === 'ArrowDown')) return
    if (k === '?') return shortcutsDialog()
    if (k === '+' || k === '=' || e.code === 'NumpadAdd') return cmds.run('nav.zoomIn')
    if (k === '-' || e.code === 'NumpadSubtract') return cmds.run('nav.zoomOut')
    if (e.code === 'KeyF') return cmds.run('nav.fit')
    if (e.code === 'KeyL') return cmds.run('lay.panel')
    if (tools.activeId !== 'idle' && tools.activeId !== 'zoom-window') return
    if (e.code === 'KeyM') cmds.run('ms.measure')
    else if (e.code === 'KeyN') cmds.run('ms.manual')
    else if (e.code === 'KeyX') cmds.run('ms.cutout')
    else if (e.code === 'KeyR') cmds.run('ms.room')
    else if (e.code === 'KeyD') cmds.run('ms.ruler')
    else if (e.code === 'KeyZ') cmds.run('nav.window')
    else if (e.code === 'KeyP') cmds.run('nav.pan')
  })

  // ------------------------------------------------------------------ rendering
  let renderQueued = false
  let lastKey = ''
  const scheduleRender = (force = false) => {
    const s = session.state
    const key = [s.drawingId, s.layoutId, s.activeGroupId, s.activeGroupFolderId, s.drawingFolderId, (s.multiGroupIds ?? []).join(','), s.lineFilter, (s.statusFilter ?? []).join(','), s.overlayRevision, JSON.stringify(s.sheetFilter ?? null), s.viewingRevisionId, s.showChanges, s.selectedLineIds.join(','), s.mode, s.tool, JSON.stringify(s.zoneFilter), s.preview.points.length > 0, s.snapOn, s.ortho, s.polar, s.polarStep, !!s.workArea, !!s.overlaps, s.monochrome, s.countExact, s.editRegion?.id].join('|')
    if (!force && key === lastKey) return
    lastKey = key
    if (renderQueued) return
    renderQueued = true
    requestAnimationFrame(() => {
      renderQueued = false
      renderAll()
    })
  }
  /**
   * The open drawing got another file (undo / redo of a revision): show it at the same place. The change
   * highlighting belonged to the revision just undone, so it goes.
   */
  let fileCheck: ReturnType<typeof setTimeout> | undefined
  function checkShownFile() {
    fileCheck = undefined
    const s = session.state
    const d = s.drawingId ? store.drawing(s.drawingId) : undefined
    if (!d || opens.busy || s.viewingRevisionId || !shownFileId || shownFileId === d.fileId) return
    if (s.revisionView?.drawingId === d.id && s.revisionView.label !== store.currentRevision(d).label) session.set({ revisionView: undefined, showChanges: false })
    const keep = viewToKeep(d.id)
    session.set({ drawingId: undefined, layoutId: undefined })
    void openDrawing(d.id).then(() => keepView(keep))
  }
  store.subscribe(() => {
    if (!fileCheck) fileCheck = setTimeout(checkShownFile, 0)
  })
  /** Measurements lying in a region not to scale, as last reported: more of them is said in the status bar. */
  let notToScaleSeen = 0
  store.subscribe(() => syncNotToScale())
  /** Measurements in a region not to scale: said once in the status bar, kept in the bell while there are any. */
  function syncNotToScale() {
    const lines = store.linesNotToScale()
    const n = lines.length
    if (n > notToScaleSeen) status(t('status.linesNotToScale', { n }), 'warn')
    notToScaleSeen = n
    // where they are: "A-101 / Model: Detail 2"
    const where = [
      ...new Set(
        lines.map(l => {
          const d = store.drawing(l.drawingId)
          const r = store.scaleRegion(l.scaleRegionId)
          return `${d ? drawingTitle(d) : '?'} / ${sheetName(l.layoutName)}${r ? `: ${scaleRegionName(r)}` : ''}`
        })
      )
    ].sort()
    setNotice('notToScale', n ? { kind: 'warning', title: t('notice.notToScale', { n }), message: `${t('status.linesNotToScale', { n })} ${t('notice.where', { list: where.slice(0, 8).join('; ') + (where.length > 8 ? '…' : '') })}` } : undefined)
    // a region whose viewport is gone, deleted (or the drawing removed): its message goes
    for (const [key, ids] of goneRegions) {
      if (ids.some(id => store.scaleRegion(id))) continue
      goneRegions.delete(key)
      setNotice(key, undefined)
    }
  }
  // the project loaded at the start is not a change: its measurements not to scale are looked at once
  syncNotToScale()

  store.subscribe(p => {
    const s = session.state
    const patch: Partial<SessionState> = {}
    if (s.drawingId && !p.drawings.some(d => d.id === s.drawingId)) Object.assign(patch, { drawingId: undefined, layoutId: undefined })
    if (s.activeGroupId && !p.groups.some(g => g.id === s.activeGroupId)) patch.activeGroupId = undefined
    if (s.activeGroupFolderId && !p.groupFolders.some(f => f.id === s.activeGroupFolderId)) patch.activeGroupFolderId = undefined
    if (s.drawingFolderId && !p.drawingFolders.some(f => f.id === s.drawingFolderId)) patch.drawingFolderId = undefined
    if (s.selectedLineIds.length) {
      const ids = new Set(p.lines.map(l => l.id))
      const keep = s.selectedLineIds.filter(id => ids.has(id))
      if (keep.length !== s.selectedLineIds.length) patch.selectedLineIds = keep
    }
    if (Object.keys(patch).length) session.set(patch)
    scheduleRender(true)
  })
  session.subscribe(() => {
    scheduleRender()
    renderCursor()
  })

  function renderAll() {
    renderTitle()
    renderDrawings()
    renderGroups()
    renderLines()
    renderZoneFilterBar()
    renderZones()
    renderBottomExtras()
    renderDetails()
    renderMeasureBar()
    renderSheetStatus()
    renderXrefBanner()
    renderLayers()
    cmds.refresh()
  }

  function renderTitle() {
    // no project open: no name (and nothing to rename)
    $('#projTitle').textContent = projectOpen ? projectName(store.project) : ''
    $('#projTitle').hidden = !projectOpen
    for (const b of document.querySelectorAll<HTMLButtonElement>('#modeSwitch button')) b.disabled = !projectOpen
    const d = store.drawing(session.state.drawingId)
    $('#docTitle').textContent = d ? drawingTitle(d) : ''
    $('#docTitle').title = d?.name ?? ''
    $('#docSep').hidden = !d
    $('#viewEmpty').hidden = !!d && engine.isOpen
    $('#viewTools').hidden = !open()
    document.title = projectOpen ? `${d ? `${drawingTitle(d)} — ` : ''}${projectName(store.project)} — QuantLibre` : 'QuantLibre'
  }

  function renderMeasureBar() {
    const bar = $('#measureBar')
    const s = session.state
    const g = activeGroup()
    // an older revision is read only: the banner says so, measuring stays with the current one
    if (!engine.isOpen || !s.drawingId || s.viewingRevisionId) {
      bar.hidden = true
      return
    }
    bar.hidden = false
    // a scale region: its outline by points, as a rectangle or from a closed object — no group needed
    if (s.tool === 'scale-region') {
      replace(
        bar,
        h('span', { class: 'badge regionbadge' }, icon('scaleRegion', 'ico xs'), t('cmd.scaleRegion')),
        h(
          'span',
          { class: 'seg' },
          ...(['points', 'rect', 'object'] as const).map(m =>
            h('button', { class: 'btn small' + (s.mode === m ? ' active' : ''), dataset: { tip: t(MODE_TIP[m]) }, onclick: () => setMode(m) }, t(MODE_LABEL[m]))
          )
        ),
        s.preview.points.length ? h('button', { class: 'btn small', onclick: () => tools.undoPoint() }, icon('undo', 'ico xs'), t('cmd.undoPoint')) : null,
        s.mode === 'points' ? h('button', { class: 'btn small primary', onclick: () => tools.finish() }, t('cmd.finish')) : null,
        h('button', { class: 'btn small', onclick: () => void tools.stop() }, t('cmd.stop'))
      )
      return
    }
    // the frame of a scale region is edited: what to do and how to finish
    const er = s.editRegion && store.scaleRegion(s.editRegion.id)
    if (er) {
      replace(
        bar,
        h('span', { class: 'badge regionbadge' }, icon('scaleRegion', 'ico xs'), scaleRegionName(er)),
        h('span', { class: 'muted mbhint' }, t('edit.regionHint')),
        h('button', { class: 'btn small primary', onclick: () => endRegionEdit() }, t('edit.regionDone'))
      )
      return
    }
    if (!g) {
      replace(
        bar,
        h('span', null, t('view.noGroup')),
        ...GROUP_KIND_LIST.map(k => h('button', { class: 'btn small', onclick: () => newGroup(k) }, icon(KIND_ICON[k], 'ico sm'), t(`kind.${k}`)))
      )
      return
    }
    const measuring = s.tool === 'measure' || s.tool === 'cutout'
    const chips = zoneChips()
    replace(
      bar,
      groupSymbol(g),
      h('b', null, groupName(g)),
      h('span', { class: 'muted' }, `· ${t(`kind.${g.kind}`)}${g.height !== undefined ? ` · ${t(g.kind === 'volume' ? 'gprops.depthShort' : 'gprops.heightShort', { v: fmt(g.height, 3) })}` : ''}`),
      s.tool === 'cutout' ? h('span', { class: 'badge warnbadge' }, icon('cutout', 'ico xs'), t('cmd.cutout')) : null,
      chips.length ? h('span', { class: 'zchips', role: 'group', 'aria-label': t('zones.current.tip') }, ...chips) : null,
      h(
        'span',
        { class: 'seg' },
        ...(g.kind === 'count' ? (['points', 'object'] as const) : (['points', 'rect', 'object'] as const)).map(m =>
          h('button', { class: 'btn small' + (s.mode === m ? ' active' : ''), dataset: { tip: t(MODE_TIP[m]) }, onclick: () => setMode(m) }, t(MODE_LABEL[m]))
        )
      ),
      measuring && s.preview.points.length ? h('button', { class: 'btn small', onclick: () => tools.undoPoint() }, icon('undo', 'ico xs'), t('cmd.undoPoint')) : null,
      measuring
        ? h('button', { class: 'btn small primary', onclick: () => tools.finish() }, t('cmd.finish'))
        : h('button', { class: 'btn small primary', onclick: () => void tools.start('measure') }, icon('measure', 'ico sm white'), t('cmd.measureKey')),
      measuring ? h('button', { class: 'btn small', onclick: () => void tools.stop() }, t('cmd.stop')) : null,
      measuring
        ? null
        : s.tool === 'manual'
          ? h('button', { class: 'btn small', onclick: () => void tools.stop() }, t('cmd.stop'))
          : h('button', { class: 'btn small', dataset: { tip: t('cmd.manual.tip') }, onclick: () => void tools.start('manual') }, icon('manual', 'ico sm'), t('cmd.manualKey'))
    )
  }

  /** The current zones in the measure bar: what a new measurement gets. A locked zone shows a lock. */
  function zoneChips(): Node[] {
    const p = store.project
    const d = store.drawing(session.state.drawingId)
    const locked = d ? store.lockedZones(d.id) : {}
    const now = d ? store.zonesFor(d.id) : p.currentZones
    return p.zoneCategories
      .filter(c => c.zones.length || c.required)
      .map(c => {
        const lock = locked[c.id]
        const z = c.zones.find(x => x.id === now[c.id])
        const missing = !!c.required && !z
        const tip = lock && d ? t('zones.lockedHere', { name: drawingTitle(d) }) : missing ? t('zones.required.tip') : t('zones.current.tip')
        const b = h(
          'button',
          { type: 'button', class: 'zchip' + (missing ? ' warn' : '') + (lock ? ' locked' : ''), 'aria-label': `${zoneCategoryName(c)}: ${z?.name ?? t('zones.none')}`, dataset: { tip } },
          h('span', { class: 'zc-cat' }, zoneCategoryName(c)),
          h('span', { class: 'zc-val' }, z?.name ?? t('zones.none')),
          icon(lock ? 'lock' : 'chevronDown', 'ico xs')
        )
        b.addEventListener('click', () => currentZoneMenu(b, c))
        return b
      })
  }

  /**
   * Pick the current zone of a category (or add a new one, which becomes current), and make it the default
   * of the open drawing or lock it for the drawing. While the drawing locks the category, only unlocking is offered.
   */
  function currentZoneMenu(anchor: HTMLElement, c: ZoneCategory) {
    const d = store.drawing(session.state.drawingId)
    const dz = d?.zones?.[c.id]
    const locked = !!dz?.locked && !!dz.zoneId
    const cur = locked ? dz!.zoneId : store.project.currentZones[c.id]
    const here: MenuEntry[] = d
      ? [
          'sep',
          { label: t('zones.defaultHere', { name: drawingTitle(d) }), checked: !!cur && dz?.zoneId === cur && !locked, disabled: !cur || locked, run: () => void setDrawingZone(d, c, dz?.zoneId === cur ? undefined : cur, false) },
          { label: t('zones.lockHere', { name: drawingTitle(d) }), icon: 'lock', checked: locked, disabled: !cur, run: () => void setDrawingZone(d, c, cur, !locked) },
          { label: t('cmd.drawingZonesDots'), icon: 'zones', run: () => drawingZonesPopup(d, anchor) }
        ]
      : []
    openMenu(
      anchor,
      [
        { header: zoneCategoryName(c) },
        ...c.zones.map(z => ({ label: z.name, checked: cur === z.id, disabled: locked, run: () => store.setCurrentZone(c.id, z.id) })),
        { label: t('zones.without'), checked: !cur, disabled: locked, run: () => store.setCurrentZone(c.id, undefined) },
        { label: t('cmd.newZoneDots'), icon: 'plus', disabled: locked, run: () => void newZone(c) },
        ...here
      ],
      { minWidth: 220 }
    )
  }

  async function newZone(c: ZoneCategory) {
    const n = await askText(t('dlg.zone', { category: zoneCategoryName(c) }), t('dlg.zoneName'))
    if (n) store.addZone(c.id, n)
  }

  /** Colour swatch, or the count marker in the group colour. */
  function groupSymbol(g: DimensionGroup): Node {
    return g.kind === 'count' ? markerIcon((g.marker ?? DEFAULT_MARKER).shape, g.color, 'ico sm') : h('span', { class: 'swatch', style: { background: g.color } })
  }

  // ------------------------------------------------------------------ drawings tree
  function renderDrawings() {
    const list = $('#drawings')
    const filter = $<HTMLInputElement>('#filter').value.trim().toLowerCase()
    const s = session.state
    const p = store.project

    const lineCount = new Map<string, number>()
    const pendingCount = new Map<string, number>()
    for (const l of p.lines) {
      lineCount.set(l.drawingId, (lineCount.get(l.drawingId) ?? 0) + 1)
      if (l.review) pendingCount.set(l.drawingId, (pendingCount.get(l.drawingId) ?? 0) + 1)
    }

    const drawingRows = (d: DrawingRef, depth: number, showPath = false): TreeRow[] => {
      const active = d.id === s.drawingId
      const n = lineCount.get(d.id) ?? 0
      const expandable = active && engine.isOpen
      const rows: TreeRow[] = [
        {
          key: `i:${d.id}`,
          depth,
          label: drawingTitle(d),
          icon: icon(d.role === 'xref' ? 'layers' : 'drawing', 'ico sm'),
          extra: [
            showPath && d.folderId ? h('span', { class: 'tpath' }, folderPathText(p.drawingFolders, d.folderId)) : null,
            d.role === 'xref' ? h('span', { class: 'xtag', dataset: { tip: t('xref.tag.tip') } }, t('xref.tag')) : null,
            lockMark(d),
            multTag(d.multiplier, t('mult.drawingTip', { m: fmt(d.multiplier ?? 1, 4) })),
            d.revisions && d.revisions.length > 1 ? h('span', { class: 'revtag', dataset: { tip: t('rev.tag.tip', { n: d.revisions.length }) } }, store.currentRevision(d).label) : null,
            pendingCount.get(d.id) ? h('span', { class: 'badge warnbadge', dataset: { tip: t('rev.drawingPending', { n: pendingCount.get(d.id)! }) } }, pendingCount.get(d.id)!) : null,
            n ? h('span', { class: 'badge', dataset: { tip: t('drawings.lines.tip', { n }) } }, n) : null,
            h('span', { class: 'size' }, `${fmt(d.size / 1048576, 1)} ${t('unit.mb')}`)
          ],
          expandable,
          expanded: expandable,
          selected: treeSel.drawing.size > 1 ? treeSel.drawing.has(`i:${d.id}`) : active,
          className: 'drawing' + (d.role === 'xref' ? ' xref' : ''),
          title: d.relPath ?? d.name,
          onRename: () => void renameDrawing(d),
          draggable: !filter,
          onClick: e => {
            if (!treeClick('drawing', `i:${d.id}`, e)) return
            session.set({ drawingFolderId: d.folderId })
            void openDrawing(d.id)
          },
          onToggle: () => void openDrawing(d.id),
          onDblClick: () => void openDrawing(d.id),
          onMenu: e => {
            const keys = actOn('drawing', `i:${d.id}`)
            if (keys.length > 1) return bulkMenu(e, 'drawing', keys)
            drawingMenu(e, d)
          },
          onDelete: () => {
            const keys = actOn('drawing', `i:${d.id}`)
            if (keys.length > 1) return void bulkDelete('drawing', keys)
            void removeDrawing(d)
          }
        }
      ]
      if (expandable)
        for (const l of engine.layouts()) {
          const cnt = p.lines.filter(x => x.drawingId === d.id && x.layoutId === l.id).length
          rows.push({
            key: `s:${l.id}`,
            depth: depth + 1,
            label: sheetName(l.name),
            icon: icon(l.isModel ? 'model' : 'sheet', 'ico xs'),
            extra: [scaleTag(d, l.id), multTag(d.sheetMultipliers?.[l.id], t('mult.sheetTip', { m: fmt(d.sheetMultipliers?.[l.id] ?? 1, 4) })), cnt ? h('span', { class: 'badge' }, cnt) : null],
            className: 'sheet' + (l.id === s.layoutId ? ' current' : ''),
            selected: false,
            onClick: () => void showSheet(l.id),
            onMenu: e =>
              openMenu({ x: e.clientX, y: e.clientY }, [
                { label: t('cmd.open'), icon: 'sheet', run: () => void showSheet(l.id) },
                { label: t('mult.sheetCmd'), icon: 'multiplier', disabled: store.readOnly, run: () => void drawingMultiplierDialog(d, { id: l.id, name: l.name }) }
              ])
          })
        }
      return rows
    }

    let rows: TreeRow[]
    if (filter) {
      rows = p.drawings
        .filter(d => d.name.toLowerCase().includes(filter) || drawingTitle(d).toLowerCase().includes(filter) || (d.relPath ?? '').toLowerCase().includes(filter))
        .flatMap(d => drawingRows(d, 0, true))
    } else {
      // project drawings in folders; xref sources not placed in a folder go to a virtual folder at the end
      const loose = p.drawings.filter(d => d.role === 'xref' && !store.folder('drawing', d.folderId))
      const tree = buildTree(p.drawingFolders, p.drawings.filter(d => !loose.includes(d)), d => d.folderId)
      const xrefFolder: Folder = { id: XREF_FOLDER, name: t('folder.xrefs'), createdAt: '' }
      if (loose.length) tree.push({ folder: xrefFolder, children: loose.map(d => ({ item: d, children: [] })) })
      rows = flattenTree(
        tree,
        id => collapsed.drawing.has(id),
        (node, depth) => {
          if (node.item) return drawingRows(node.item, depth)
          const f = node.folder!
          const virtual = f.id === XREF_FOLDER
          return {
            key: virtual ? f.id : `f:${f.id}`,
            depth,
            label: f.name,
            icon: icon(collapsed.drawing.has(f.id) ? 'folder' : 'folderOpen', 'ico sm'),
            extra: [h('span', { class: 'badge muted' }, countItems(node))],
            expandable: true,
            expanded: !collapsed.drawing.has(f.id),
            selected: !virtual && (treeSel.drawing.size > 1 ? treeSel.drawing.has(`f:${f.id}`) : s.drawingFolderId === f.id),
            className: 'folder' + (virtual ? ' virtual' : ''),
            draggable: !virtual,
            dropTarget: !virtual,
            onClick: e => {
              if (virtual) return session.set({ drawingFolderId: undefined })
              if (treeClick('drawing', `f:${f.id}`, e)) session.set({ drawingFolderId: f.id })
            },
            onToggle: () => toggleCollapsed('drawing', f.id),
            onMenu: virtual
              ? undefined
              : e => {
                  const keys = actOn('drawing', `f:${f.id}`)
                  if (keys.length > 1) return bulkMenu(e, 'drawing', keys)
                  folderMenu(e, 'drawing', f)
                },
            onRename: virtual ? undefined : () => void renameFolder('drawing', f),
            onDelete: virtual ? undefined : () => void deleteFolder('drawing', f)
          }
        }
      )
    }
    treeRows.drawing = rows
    renderTree(list, rows, {
      dragType: 'application/x-ql-drawing',
      onDrop: (keys, target) => dropOnTree('drawing', actOn('drawing', keys[0]), target),
      onBackgroundMenu: e =>
        openMenu({ x: e.clientX, y: e.clientY }, [
          cmds.item('drw.add'),
          { label: t('cmd.newFolder'), icon: 'folderPlus', run: () => void newFolder('drawing', undefined) },
          'sep',
          { label: t('tree.expandAll'), icon: 'chevronsDown', run: () => setAllCollapsed('drawing', false) },
          { label: t('tree.collapseAll'), icon: 'chevronsUp', run: () => setAllCollapsed('drawing', true) }
        ]),
      empty: h('div', { class: 'empty' }, filter ? t('drawings.noMatch') : projectOpen ? t('drawings.empty') : t('drawings.noProject'))
    })
  }

  /** Lock in the drawings tree when the drawing locks zones; the tooltip names them. */
  function lockMark(d: DrawingRef): Node | null {
    const locked = Object.entries(store.lockedZones(d.id))
    if (!locked.length) return null
    const cats = store.project.zoneCategories
    const zones = locked
      .map(([cat, z]) => {
        const c = cats.find(x => x.id === cat)
        return c ? `${zoneCategoryName(c)}: ${c.zones.find(x => x.id === z)?.name ?? '?'}` : ''
      })
      .filter(Boolean)
      .join('; ')
    return h('span', { class: 'tag locktag', dataset: { tip: t('zones.lockedTag', { zones }) } }, icon('lock', 'ico xs'))
  }

  function countItems<T>(node: TreeNode<T>): number {
    return node.children.reduce((n, c) => n + (c.item ? 1 : countItems(c)), 0)
  }

  function drawingMenu(e: MouseEvent, d: DrawingRef) {
    session.set({ drawingFolderId: d.folderId })
    openMenu({ x: e.clientX, y: e.clientY }, [
      { label: t('cmd.open'), icon: 'drawing', run: () => void openDrawing(d.id) },
      { label: t('cmd.renameDrawing'), icon: 'rename', keys: 'F2', run: () => void renameDrawing(d) },
      { label: t('rev.cmd.new'), icon: 'addDrawing', run: () => pickRevisionFile(d) },
      { label: t('rev.cmd.list'), icon: 'properties', run: () => revisionsDialog(d) },
      {
        label: t('cmd.drawingZonesDots'),
        icon: 'zones',
        run: () => drawingZonesPopup(d, document.querySelector<HTMLElement>(`#drawings .trow[data-key="${CSS.escape(`i:${d.id}`)}"]`) ?? new DOMRect(e.clientX, e.clientY, 0, 0), 'right')
      },
      { label: t('mult.drawingCmd'), icon: 'multiplier', disabled: store.readOnly, run: () => void drawingMultiplierDialog(d) },
      { label: t('cmd.moveTo'), icon: 'move', run: () => void moveDialog('drawing', [{ item: d.id }], d.folderId) },
      d.folderId ? { label: t('cmd.moveToRoot'), icon: 'chevronsUp', run: () => dropOnTree('drawing', [`i:${d.id}`], undefined) } : null,
      'sep',
      { label: t('drawings.remove.tip'), icon: 'trash', danger: true, run: () => void removeDrawing(d) }
    ].filter(Boolean) as MenuEntry[])
  }

  function folderMenu(e: MouseEvent, tree: FolderTree, f: Folder) {
    if (tree === 'group') session.set({ activeGroupFolderId: f.id, activeGroupId: undefined, selectedLineIds: [] })
    else session.set({ drawingFolderId: f.id })
    const entries: MenuEntry[] =
      tree === 'group'
        ? [
            { header: t('menu.newIn', { name: f.name }) },
            ...GROUP_KIND_LIST.map(k => ({ label: t(`cmd.newGroup.${k}`), icon: KIND_ICON[k], run: () => newGroup(k) })),
            { label: t('cmd.newSubfolder'), icon: 'folderPlus' as IconName, run: () => void newFolder('group', f.id) },
            'sep',
            { label: t('cmd.showOnDrawing'), icon: 'zoomSelection' as IconName, run: () => void showGroupOnDrawing(store.groupsInFolder(f.id).map(g => g.id)) }
          ]
        : [cmds.item('drw.add'), { label: t('cmd.newSubfolder'), icon: 'folderPlus', run: () => void newFolder('drawing', f.id) }]
    openMenu({ x: e.clientX, y: e.clientY }, [
      ...entries,
      'sep',
      { label: t('cmd.renameItem'), icon: 'rename', keys: 'F2', run: () => void renameFolder(tree, f) },
      { label: t('cmd.moveTo'), icon: 'move', run: () => void moveDialog(tree, [{ folder: f.id }], f.parentId) },
      { label: t('tree.expandAll'), icon: 'chevronsDown', run: () => setAllCollapsed(tree, false) },
      { label: t('tree.collapseAll'), icon: 'chevronsUp', run: () => setAllCollapsed(tree, true) },
      'sep',
      { label: t('cmd.deleteFolder'), icon: 'trash', danger: true, run: () => void deleteFolder(tree, f) }
    ])
  }

  // ------------------------------------------------------------------ groups tree
  function renderGroups() {
    const s = session.state
    const p = store.project
    // the selection follows the active group / folder when it is changed elsewhere (table, undo…)
    const primary = s.activeGroupId ? `i:${s.activeGroupId}` : s.activeGroupFolderId ? `f:${s.activeGroupFolderId}` : undefined
    for (const k of [...treeSel.group]) if (!(k.startsWith('i:') ? store.group(k.slice(2)) : store.folder('group', k.slice(2)))) treeSel.group.delete(k)
    if (!primary || !treeSel.group.has(primary)) {
      treeSel.group = new Set(primary ? [primary] : [])
      if (s.multiGroupIds) queueMicrotask(() => session.set({ multiGroupIds: undefined }))
    }
    const multi = treeSel.group.size > 1
    const totals = new Map<string, number>()
    const counts = new Map<string, number>()
    const manuals = new Map<string, number>()
    // derived quantities of the groups (perimeters, wall areas, volumes…): in the tooltip of the total
    const derivedSums = new Map<string, Partial<Record<DerivedKind, number>>>()
    const toCheck = new Map<string, number>()
    for (const l of p.lines) if (l.review) toCheck.set(l.groupId, (toCheck.get(l.groupId) ?? 0) + 1)
    const q = quantityOf(p)
    for (const l of p.lines) {
      if (!matchesZones(l, s.zoneFilter)) continue
      if (isCounted(l)) {
        totals.set(l.groupId, (totals.get(l.groupId) ?? 0) + q(l))
        const d = derivedOf(p, l, store.group(l.groupId))
        const f = l.value ? q(l) / l.value : 1
        const sums = derivedSums.get(l.groupId) ?? {}
        for (const [k, v] of Object.entries(d) as [DerivedKind, number][]) sums[k] = (sums[k] ?? 0) + v * f
        derivedSums.set(l.groupId, sums)
      }
      counts.set(l.groupId, (counts.get(l.groupId) ?? 0) + 1)
      if (l.method === 'manual' && isCounted(l)) manuals.set(l.groupId, (manuals.get(l.groupId) ?? 0) + 1)
    }
    const tree = buildTree(p.groupFolders, p.groups, g => g.parentId)
    const rows = flattenTree(
      tree,
      id => collapsed.group.has(id),
      (node, depth): TreeRow => {
        if (node.item) {
          const g = node.item
          const total = totals.get(g.id) ?? 0
          return {
            key: `i:${g.id}`,
            depth,
            label: groupName(g),
            icon: icon(KIND_ICON[g.kind], 'ico sm'),
            extra: [
              toCheck.get(g.id) ? h('span', { class: 'badge warnbadge', dataset: { tip: t('rev.groupPending', { n: toCheck.get(g.id)! }) } }, toCheck.get(g.id)!) : null,
              h(
                'span',
                { class: 'total' + (manuals.get(g.id) ? ' hasmanual' : ''), dataset: { tip: t('groups.lines', { n: counts.get(g.id) ?? 0 }) + (manuals.get(g.id) ? ` · ${t('groups.manual', { n: manuals.get(g.id)! })}` : '') + derivedText(derivedSums.get(g.id)) } },
                `${fmt(total, g.kind === 'count' ? 0 : 2)} ${t(`unit.${g.kind}`)}`
              ),
              h(
                'button',
                {
                  type: 'button',
                  class: 'swatchbtn',
                  'aria-label': t('cmd.groupProps'),
                  dataset: { tip: t('cmd.groupProps') },
                  onclick: (e: MouseEvent) => {
                    e.stopPropagation()
                    selectGroup(g)
                    groupPopup({ edit: g })
                  }
                },
                g.kind === 'count' ? markerIcon((g.marker ?? DEFAULT_MARKER).shape, g.color, 'ico sm') : h('span', { class: 'swatch', style: { background: g.color } })
              )
            ],
            selected: multi ? treeSel.group.has(`i:${g.id}`) : g.id === s.activeGroupId,
            className: 'group',
            title: t('groups.item.tip'),
            draggable: true,
            onClick: e => {
              if (treeClick('group', `i:${g.id}`, e)) selectGroup(g)
            },
            onDblClick: () => void showGroupOnDrawing([g.id]),
            onMenu: e => {
              const keys = actOn('group', `i:${g.id}`)
              if (keys.length > 1) return bulkMenu(e, 'group', keys)
              groupMenu(e, g)
            },
            onRename: () => renameGroup(g),
            onDelete: () => {
              const keys = actOn('group', `i:${g.id}`)
              if (keys.length > 1) return void bulkDelete('group', keys)
              void deleteGroup(g)
            }
          }
        }
        const f = node.folder!
        const n = countItems(node)
        // the total of the folder (with its sub-folders), one per unit: areas and lengths are not added up
        const kinds = folderKindTotals(store.groupsInFolder(f.id), totals)
        const kindText = (x: (typeof kinds)[number]) => `${fmt(x.total, x.kind === 'count' ? 0 : 2)} ${t(`unit.${x.kind}`)}`
        // the row shows what is measured; units with nothing yet stay in the tooltip
        const shown = kinds.filter(x => x.total !== 0)
        return {
          key: `f:${f.id}`,
          depth,
          label: f.name,
          icon: icon(collapsed.group.has(f.id) ? 'folder' : 'folderOpen', 'ico sm'),
          extra: [
            shown.length
              ? h(
                  'span',
                  { class: 'total foldertotal', dataset: { tip: [t('groups.folderTotal.tip'), ...kinds.map(x => t('groups.folderTotal.kind', { kind: t(`kind.${x.kind}`), n: x.groups, total: kindText(x) }))].join('\n') } },
                  shown.map(kindText).join(' · ')
                )
              : null,
            h('span', { class: 'badge muted', dataset: { tip: t('groups.inFolder', { n }) } }, n)
          ],
          expandable: true,
          expanded: !collapsed.group.has(f.id),
          selected: multi ? treeSel.group.has(`f:${f.id}`) : !s.activeGroupId && s.activeGroupFolderId === f.id,
          className: 'folder',
          draggable: true,
          dropTarget: true,
          onClick: e => {
            if (treeClick('group', `f:${f.id}`, e)) session.set({ activeGroupFolderId: f.id, activeGroupId: undefined, selectedLineIds: [], multiGroupIds: undefined })
          },
          onToggle: () => toggleCollapsed('group', f.id),
          onMenu: e => {
            const keys = actOn('group', `f:${f.id}`)
            if (keys.length > 1) return bulkMenu(e, 'group', keys)
            folderMenu(e, 'group', f)
          },
          onRename: () => void renameFolder('group', f),
          onDelete: () => {
            const keys = actOn('group', `f:${f.id}`)
            if (keys.length > 1) return void bulkDelete('group', keys)
            void deleteFolder('group', f)
          }
        }
      }
    )
    treeRows.group = rows
    renderTree($('#groups'), rows, {
      dragType: 'application/x-ql-group',
      onDrop: (keys, target) => dropOnTree('group', actOn('group', keys[0]), target),
      extraDrop: {
        type: LINES_DRAG,
        accepts: row => row.key.startsWith('i:'),
        onDrop: (data, row) => {
          let ids: unknown
          try {
            ids = JSON.parse(data)
          } catch {
            return
          }
          if (Array.isArray(ids)) moveLinesTo(ids.filter((x): x is string => typeof x === 'string').slice(0, 100_000), row.key.slice(2))
        }
      },
      onBackgroundMenu: e => {
        session.set({ activeGroupFolderId: undefined, activeGroupId: undefined, selectedLineIds: [] })
        openMenu({ x: e.clientX, y: e.clientY }, [
          ...GROUP_KIND_LIST.map(k => ({ label: t(`cmd.newGroup.${k}`), icon: KIND_ICON[k], run: () => newGroup(k) })),
          { label: t('cmd.newFolder'), icon: 'folderPlus', run: () => void newFolder('group', undefined) },
          'sep',
          { label: t('tree.expandAll'), icon: 'chevronsDown', run: () => setAllCollapsed('group', false) },
          { label: t('tree.collapseAll'), icon: 'chevronsUp', run: () => setAllCollapsed('group', true) }
        ])
      },
      empty: h('div', { class: 'empty' }, projectOpen ? t('groups.empty') : t('groups.noProject'))
    })
  }

  /** " · Perimeter: 18 m · Volume: 2 m³" for a tooltip. */
  function derivedText(d: Partial<Record<DerivedKind, number>> | undefined): string {
    if (!d) return ''
    return DERIVED_KINDS.filter(k => d[k] !== undefined)
      .map(k => ` · ${t(`derived.${k}`)}: ${fmt(d[k]!, 2)} ${t(`unit.${DERIVED_UNIT[k]}`)}`)
      .join('')
  }

  function groupMenu(e: MouseEvent, g: DimensionGroup) {
    selectGroup(g)
    openMenu({ x: e.clientX, y: e.clientY }, [
      { label: t('cmd.measureInto'), icon: 'measure', keys: 'M', disabled: !open() || !!session.state.viewingRevisionId, run: () => void tools.start('measure') },
      { label: t('cmd.manualInto'), icon: 'manual', keys: 'N', disabled: !open() || !!session.state.viewingRevisionId, run: () => void tools.start('manual') },
      { label: t('cmd.showOnDrawing'), icon: 'zoomSelection', run: () => void showGroupOnDrawing([g.id]) },
      'sep',
      { label: t('cmd.groupProps'), icon: 'properties', keys: 'F2', run: () => renameGroup(g) },
      { label: t('cmd.groupFormula'), icon: 'formula', disabled: store.readOnly, run: () => groupFormulaDialog(formulaDeps, g) },
      { label: t('cmd.duplicateGroup'), icon: 'copy', disabled: store.readOnly, run: () => duplicateGroupDialog(g) },
      { label: t('cmd.moveTo'), icon: 'move', run: () => void moveDialog('group', [{ item: g.id }], g.parentId) },
      g.parentId ? { label: t('cmd.moveToRoot'), icon: 'chevronsUp', run: () => dropOnTree('group', [`i:${g.id}`], undefined) } : null,
      'sep',
      { label: t('cmd.deleteGroup'), icon: 'trash', danger: true, run: () => void deleteGroup(g) }
    ].filter(Boolean) as MenuEntry[])
  }

  // ------------------------------------------------------------------ measurements table
  let lastClicked = -1
  /** Lines of the groups shown in the table (before filters). */
  const all0 = () => visibleGroupIds().flatMap(id => store.linesOf(id))
  function renderLines() {
    const s = session.state
    const p = store.project
    const head = $('#linesHead')
    const body = $('#linesBody')
    const cats = p.zoneCategories
    const groupIds = visibleGroupIds()
    const multiSel = (s.multiGroupIds?.length ?? 0) > 0
    const folder = !s.activeGroupId && !multiSel ? store.folder('group', s.activeGroupFolderId) : undefined
    const multi = !!folder || multiSel
    const factor = factorOf(p)
    const q = (l: MeasureLine) => l.value * factor(l)
    const rounds = p.rounding !== 'none'
    // the measured value and the multiplier get columns when a measurement of these groups is multiplied
    const withFactor = all0().some(l => factor(l) !== 1)
    // derived quantities (perimeter, wall area, volume…) get a column each when a shown measurement has one
    const derivedOfLine = new Map(all0().map(l => [l.id, derivedOf(p, l, store.group(l.groupId))]))
    const dKinds = DERIVED_KINDS.filter(k => [...derivedOfLine.values()].some(d => d[k] !== undefined))
    // the check status gets a column once a measurement has one beyond the first (or the table is filtered by it)
    const withStatus = usesStatuses(p) || !!s.statusFilter?.length
    const cols = 7 + cats.length + (multi ? 1 : 0) + (rounds ? 1 : 0) + (withFactor ? 2 : 0) + dKinds.length + (withStatus ? 1 : 0)
    replace(
      head,
      h(
        'tr',
        null,
        h('th', null, '#'),
        multi ? h('th', null, t('col.group')) : null,
        h('th', null, t('col.drawing')),
        h('th', null, t('col.sheet')),
        h('th', null, t('col.method')),
        ...cats.map(c => h('th', null, zoneCategoryName(c))),
        withFactor ? h('th', { class: 'num' }, t('col.measured')) : null,
        withFactor ? h('th', { class: 'num' }, t('col.factor')) : null,
        h('th', { class: 'num' }, t('col.exact')),
        rounds ? h('th', { class: 'num' }, t(p.rounding === 'cent' ? 'col.upCent' : 'col.up')) : null,
        h('th', null, t('col.unit')),
        ...dKinds.map(k => h('th', { class: 'num derived' }, `${t(`derived.${k}`)}, ${t(`unit.${DERIVED_UNIT[k]}`)}`)),
        h('th', null, t('col.note')),
        withStatus ? h('th', null, t('col.checkStatus')) : null,
        all0().some(l => l.review) ? h('th', null, t('col.status')) : null
      )
    )
    const g = activeGroup()
    const groups = groupIds.map(id => store.group(id)!).filter(Boolean)
    const all = groupIds.flatMap(id => store.linesOf(id))
    $('#linesCaption').textContent = multiSel
      ? t('lines.multiGroups', { n: groups.length, lines: all.length })
      : g
        ? `${groupName(g)} · ${all.length}`
        : folder
          ? `${folder.name} · ${t('groups.inFolder', { n: groups.length })} · ${all.length}`
          : ''
    if (!g && !folder && !multiSel) return replace(body, h('tr', null, h('td', { colspan: String(cols), class: 'empty' }, t('lines.pickGroup'))))
    const reviewing = all.some(l => l.review)
    const lines = all.filter(l => matchesZones(l, s.zoneFilter) && inScope(l) && (s.lineFilter !== 'review' || l.review) && statusShown(l))
    const sel = new Set(s.selectedLineIds)
    const zoneName = (catId: string, zid?: string) => cats.find(c => c.id === catId)?.zones.find(z => z.id === zid)?.name ?? ''
    if (!lines.length) {
      replace(body, h('tr', null, h('td', { colspan: String(cols), class: 'empty' }, all.length ? (s.lineFilter === 'review' && all.some(l => matchesZones(l, s.zoneFilter) && inScope(l)) ? t('lines.noReview') : t('lines.emptyFiltered')) : multi ? t('lines.emptyFolder') : t('lines.empty'))))
      return revealSelected()
    }
    const kinds = new Set(groups.map(x => x.kind))
    const kindOf = (l: MeasureLine) => store.group(l.groupId)!.kind
    replace(
      body,
      ...lines.map((l, i) => {
        const lg = store.group(l.groupId)!
        const f = factor(l)
        return h(
          'tr',
          {
            class: (sel.has(l.id) ? 'sel' : '') + (l.review ? ` rv-${l.review}` : '') + (l.excluded ? ' excluded' : ''),
            dataset: { id: l.id },
            onclick: (e: MouseEvent) => {
              if (e.ctrlKey || e.metaKey) {
                const ids = new Set(session.state.selectedLineIds)
                if (ids.has(l.id)) ids.delete(l.id)
                else ids.add(l.id)
                session.set({ selectedLineIds: [...ids] })
              } else if (e.shiftKey && lastClicked >= 0) {
                const [a, b] = [Math.min(lastClicked, i), Math.max(lastClicked, i)]
                session.set({ selectedLineIds: lines.slice(a, b + 1).map(x => x.id) })
              } else void selectLine(l)
              lastClicked = i
            },
            ondblclick: () => void selectLine(l, true),
            oncontextmenu: (e: MouseEvent) => {
              e.preventDefault()
              lineMenu(e, l)
            },
            draggable: 'true',
            ondragstart: (e: DragEvent) => {
              const ids = session.state.selectedLineIds.includes(l.id) ? session.state.selectedLineIds : [l.id]
              e.dataTransfer?.setData(LINES_DRAG, JSON.stringify(ids))
              if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
            }
          },
          h('td', { class: 'muted' }, i + 1),
          multi ? h('td', null, h('span', { class: 'row' }, groupSymbol(lg), groupName(lg))) : null,
          h('td', { title: store.drawing(l.drawingId)?.name ?? '' }, (() => {
            const ld = store.drawing(l.drawingId)
            return ld ? drawingTitle(ld) : '?'
          })()),
          h('td', null, sheetName(l.layoutName)),
          l.method === 'manual'
            ? h('td', { title: l.manual ? manualText(l.manual.input) : '' }, h('span', { class: 'badge manualbadge' }, icon('manual', 'ico xs'), t('method.manual')))
            : h('td', null, t(`method.${l.method}`), l.cutouts?.length ? h('span', { class: 'badge cutbadge', title: t('lines.cutouts', { n: l.cutouts.length }) }, icon('cutout', 'ico xs'), String(l.cutouts.length)) : null),
          ...cats.map(c => h('td', null, zoneName(c.id, l.zones[c.id]))),
          withFactor ? h('td', { class: 'num' + (l.method === 'manual' ? ' manual' : '') }, fmt(l.value, 3)) : null,
          withFactor ? h('td', { class: 'num factor', title: f !== 1 ? factorText(l) : '' }, f !== 1 ? `×${fmt(f, 4)}` : '') : null,
          h(
            'td',
            {
              class: 'num strong' + (l.method === 'manual' && !withFactor ? ' manual' : ''),
              title: [l.excluded ? t('lines.excluded.tip') : '', l.manual && !isPlainManual(l.manual.input) ? `${manualText(l.manual.input)} = ${fmt(l.value, 6)}` : f !== 1 ? `${fmt(l.value, 6)} ${factorText(l)}` : ''].filter(Boolean).join('\n')
            },
            l.excluded ? icon('excluded', 'ico xs exclico') : null,
            h('span', { class: 'qty' }, fmt(q(l), 3))
          ),
          rounds ? h('td', { class: 'num' }, roundedText(q(l))) : null,
          h('td', { class: 'muted' }, t(`unit.${kindOf(l)}`)),
          ...dKinds.map(k => {
            const v = derivedOfLine.get(l.id)?.[k]
            return h('td', { class: 'num derived' }, v === undefined ? '' : fmt(v * f, 3))
          }),
          h('td', { class: 'note' }, l.note ?? ''),
          withStatus ? h('td', null, statusChip(l)) : null,
          reviewing
            ? h(
                'td',
                { class: `review ${l.review ?? ''}`, title: l.reviewReason ? t(`review.reason.${l.reviewReason}`) : '' },
                l.review ? h('span', { class: 'row' }, icon(l.review === 'invalid' ? 'close' : 'info', 'ico xs'), t(`review.${l.review}`)) : null
              )
            : null
        )
      }),
      kinds.size === 1
        ? (() => {
            const counted = lines.filter(isCounted)
            const sum = counted.reduce((a, l) => a + q(l), 0)
            const pend = lines.filter(isPending)
            const excl = lines.filter(l => l.excluded)
            const unit = t(`unit.${[...kinds][0]}`)
            const man = counted.filter(l => l.method === 'manual')
            const caption =
              t('lines.total', { n: counted.length }) +
              (man.length ? ` · ${t('lines.manual', { n: man.length, value: fmt(man.reduce((a, l) => a + q(l), 0), 3), unit })}` : '') +
              (pend.length ? ` · ${t('lines.pending', { n: pend.length, value: fmt(pend.reduce((a, l) => a + q(l), 0), 3), unit })}` : '') +
              (excl.length ? ` · ${t('lines.excludedSum', { n: excl.length, value: fmt(excl.reduce((a, l) => a + q(l), 0), 3), unit })}` : '')
            return h(
              'tr',
              { class: 'sum' },
              h('td', { colspan: String(4 + cats.length + (multi ? 1 : 0) + (withFactor ? 2 : 0)) }, caption),
              h('td', { class: 'num' }, fmt(sum, 3)),
              rounds ? h('td', { class: 'num' }, roundedText(sum)) : null,
              h('td', null, unit),
              ...dKinds.map(k => {
                const withK = counted.filter(l => derivedOfLine.get(l.id)?.[k] !== undefined)
                return h('td', { class: 'num derived' }, withK.length ? fmt(withK.reduce((a, l) => a + derivedOfLine.get(l.id)![k]! * factor(l), 0), 3) : '')
              }),
              h('td'),
              withStatus ? h('td') : null
            )
          })()
        : h('tr', { class: 'sum' }, h('td', { colspan: String(cols) }, t('lines.mixedKinds', { n: lines.length })))
    )
    revealSelected()
  }

  /**
   * A measurement chosen on the drawing or by its ID: its row is scrolled into view. One the filters of the
   * table hide is said, with a way to show it.
   */
  let revealRow = false
  function revealSelected() {
    if (!revealRow) return
    revealRow = false
    const id = session.state.selectedLineIds.at(-1)
    if (!id) return
    const row = document.querySelector<HTMLElement>(`#linesBody tr[data-id="${CSS.escape(id)}"]`)
    if (row) return row.scrollIntoView({ block: 'nearest' })
    status(t('lines.hiddenByFilter'), 'info', { label: t('lines.clearFilters'), run: () => clearTableFilters(true) })
  }

  function clearTableFilters(reveal = false) {
    revealRow = reveal
    session.set({ zoneFilter: {}, sheetFilter: undefined, lineFilter: 'all', statusFilter: undefined })
  }

  /** Whether the check status filter of the table lets this measurement through. */
  function statusShown(l: MeasureLine): boolean {
    const f = session.state.statusFilter
    return !f?.length || f.includes(statusOf(store.project, l).id)
  }

  /** A coloured dot and the name of a measurement's check status (a lock when it freezes the measurement). */
  function statusChip(l: MeasureLine): Node {
    const st = statusOf(store.project, l)
    return h('span', { class: 'statuschip', dataset: st.locks ? { tip: t('lineStatus.locks.tip') } : {} }, h('span', { class: 'sdot', style: `background:${st.color}` }), statusName(st), st.locks ? icon('lock', 'ico xs') : null)
  }

  /** Menu of the check statuses for measurements: the one they all have is checked. */
  function statusMenuEntries(ids: readonly string[]): MenuEntry[] {
    const set = new Set(ids)
    const lines = store.project.lines.filter(l => set.has(l.id))
    const cur = new Set(lines.map(l => statusOf(store.project, l).id))
    return [
      { header: t('cmd.lineStatus') },
      ...statusesOf(store.project).map(st => ({ label: statusName(st) + (st.locks ? ` 🔒` : ''), icon: h('span', { class: 'ico sm menu-swatch', style: { background: st.color } }) as unknown as SVGElement, checked: cur.size === 1 && cur.has(st.id), disabled: !lines.length || store.readOnly, run: () => setLineStatus(ids, st.id) })),
      'sep',
      { label: t('cmd.statuses'), icon: 'properties', disabled: store.readOnly, run: () => statusesDialog() }
    ]
  }

  function setLineStatus(ids: readonly string[], statusId: string) {
    const st = statusesOf(store.project).find(x => x.id === statusId)
    const n = store.setLineStatus(ids, statusId)
    if (n && st) status(t('status.lineStatus', { n, status: statusName(st) }), 'info', undoAction())
  }

  /** Check status of the selected measurements in Details ("(different)" when they differ). */
  function statusEditor(lines: MeasureLine[]): Node | null {
    if (!lines.length || session.state.viewingRevisionId) return null
    const MIXED = '?mixed'
    const vals = new Set(lines.map(l => statusOf(store.project, l).id))
    const value = vals.size > 1 ? MIXED : [...vals][0]
    const sel = h(
      'select',
      { 'aria-label': t('col.checkStatus'), disabled: store.readOnly },
      vals.size > 1 ? h('option', { value: MIXED, selected: true, disabled: true }, t('zones.mixed')) : null,
      ...statusesOf(store.project).map(st => h('option', { value: st.id, selected: value === st.id }, statusName(st)))
    )
    sel.addEventListener('change', () => {
      setLineStatus(lines.map(l => l.id), sel.value)
      renderDetails()
    })
    const locked = lines.some(l => isLocked(store.project, l))
    return h('div', { class: 'dzones' }, h('label', { class: 'dzrow', dataset: { tip: t('cmd.lineStatus.tip') } }, h('span', null, t('col.checkStatus')), sel, locked ? icon('lock', 'ico xs') : h('span')), locked ? h('p', { class: 'muted small' }, t('lineStatus.lockedNote')) : null)
  }

  /** The check statuses of the project: names, colours, which one freezes its measurements, order. */
  function statusesDialog() {
    type Row = { id: string; name: string; color: string; builtin?: 'draft' | 'checked' | 'approved'; locks: boolean; renamed: boolean }
    let rows: Row[] = statusesOf(store.project).map(st => ({ id: st.id, name: statusName(st), color: st.color, builtin: st.builtin, locks: !!st.locks, renamed: false }))
    const list = h('tbody')
    const counts = new Map<string, number>()
    for (const l of store.project.lines) {
      const id = statusOf(store.project, l).id
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    const render = () =>
      replace(
        list,
        ...rows.map((r, i) => {
          const name = h('input', { value: r.name, maxlength: '60', 'aria-label': t('lineStatus.name') })
          name.addEventListener('input', () => {
            r.name = name.value
            r.renamed = true
          })
          const color = h('input', { type: 'color', value: r.color, 'aria-label': t('lineStatus.color') })
          color.addEventListener('input', () => (r.color = color.value))
          const locks = h('input', { type: 'checkbox', checked: r.locks, 'aria-label': t('lineStatus.locks'), dataset: { tip: t('lineStatus.locks.tip') } })
          locks.addEventListener('change', () => (r.locks = locks.checked))
          const removeRow = () => {
            rows = rows.filter(x => x !== r)
            if (rows[0].locks) rows[0].locks = false
            render()
          }
          const more = h('button', { type: 'button', class: 'iconbtn xs', 'aria-label': t('lineStatus.more'), dataset: { tip: t('lineStatus.more') } }, icon('more', 'ico xs'))
          more.addEventListener('click', () => openMenu(more, [{ label: t('lineStatus.delete'), icon: 'trash', danger: true, disabled: rows.length < 2, run: removeRow }], { parent: dlg }))
          const move = (d: number) => {
            const j = i + d
            if (j < 0 || j >= rows.length) return
            ;[rows[i], rows[j]] = [rows[j], rows[i]]
            if (rows[0].locks) rows[0].locks = false
            render()
          }
          return h(
            'tr',
            null,
            h('td', null, color),
            h('td', null, name),
            h('td', { class: 'st-lock' }, i === 0 ? h('span', { class: 'muted', dataset: { tip: t('lineStatus.firstNoLock') } }, t('lineStatus.first')) : locks),
            h('td', { class: 'num' }, String(counts.get(r.id) ?? 0)),
            h(
              'td',
              { class: 'st-act' },
              h('button', { type: 'button', class: 'iconbtn xs', 'aria-label': t('wb.up'), dataset: { tip: t('wb.up') }, disabled: i === 0, onclick: () => move(-1) }, icon('arrowUp', 'ico xs')),
              h('button', { type: 'button', class: 'iconbtn xs', 'aria-label': t('wb.down'), dataset: { tip: t('wb.down') }, disabled: i === rows.length - 1, onclick: () => move(1) }, icon('arrowDown', 'ico xs')),
              more
            )
          )
        })
      )
    render()
    const add = h('button', { type: 'button', class: 'btn', disabled: rows.length >= MAX_LINE_STATUSES, onclick: () => { if (rows.length >= MAX_LINE_STATUSES) return; rows.push({ id: newId(), name: t('lineStatus.new', { n: rows.length + 1 }), color: GROUP_COLORS[rows.length % GROUP_COLORS.length], locks: false, renamed: true }); render() } }, icon('plus', 'ico xs'), t('lineStatus.add'))
    const table = h(
      'table',
      { class: 'status-table' },
      h('thead', null, h('tr', null, h('th', null, t('lineStatus.color')), h('th', null, t('lineStatus.name')), h('th', null, t('lineStatus.locks')), h('th', { class: 'num' }, t('lineStatus.lines')), h('th'))),
      list
    )
    const body = h('div', { class: 'pd-wide' }, h('p', { class: 'pd-note' }, t('dlg.statuses.intro')), table, h('div', { class: 'status-add' }, add, h('span', { class: 'pd-note' }, t('lineStatus.deleteNote'))))
    const dlg = modal(t('dlg.statuses'), [body], ok => {
      closeMenu()
      if (!ok) return
      // a standard status keeps its translated name until it is really renamed
      const next = rows.map(r => {
        const keep = r.builtin && (!r.renamed || r.name.trim() === t(`lineStatus.${r.builtin}`))
        return { id: r.id, name: keep ? r.name.trim() || r.builtin! : r.name.trim(), color: r.color, builtin: keep ? r.builtin : undefined, locks: r.locks }
      })
      if (next.some(r => !r.name)) return status(t('lineStatus.emptyName'), 'warn')
      if (store.setStatuses(next)) status(t('status.statuses'), 'info', undoAction())
    }, t('cmd.save'))
    dlg.classList.add('print-dialog', 'statuses-dialog')
    dlg.showModal()
  }

  /** The rounded quantity as the project rounds it (whole numbers, or two decimals). */
  function roundedText(v: number): string {
    const r = roundQty(v, store.project.rounding)
    return r === undefined ? '' : fmt(r, store.project.rounding === 'cent' ? 2 : 0)
  }

  /** "×6 (measurement ×2 · drawing ×3)": the effective multiplier and where it comes from. */
  function factorText(l: MeasureLine): string {
    const d = store.drawing(l.drawingId)
    const parts: string[] = []
    if ((l.multiplier ?? 1) !== 1) parts.push(t('factor.own', { m: fmt(l.multiplier!, 4) }))
    if ((d?.multiplier ?? 1) !== 1) parts.push(t('factor.drawing', { m: fmt(d!.multiplier!, 4) }))
    const sm = d?.sheetMultipliers?.[l.layoutId]
    if (sm !== undefined && sm !== 1) parts.push(t('factor.sheet', { m: fmt(sm, 4) }))
    return `×${fmt(store.factor(l), 4)}${parts.length ? ` (${parts.join(' · ')})` : ''}`
  }

  /** Whether a measurement is in the drawings / sheets the table shows (`SessionState.sheetFilter`). */
  function inScope(l: MeasureLine): boolean {
    const s = session.state
    const f = s.sheetFilter
    if (!f) return true
    if (f.kind === 'fixed') return l.drawingId === f.drawingId && (!f.layoutId || l.layoutId === f.layoutId)
    // follows the drawing on screen; with none open there is nothing to follow
    if (!s.drawingId) return true
    return l.drawingId === s.drawingId && (f.kind === 'drawing' || l.layoutId === s.layoutId)
  }

  function scopeLabel(): string {
    const f = session.state.sheetFilter
    if (!f) return t('scope.all')
    if (f.kind === 'drawing') return t('scope.openDrawing')
    if (f.kind === 'sheet') return t('scope.openSheet')
    const d = store.drawing(f.drawingId)
    const name = d ? drawingTitle(d) : '?'
    const sheet = f.layoutId ? store.project.lines.find(l => l.drawingId === f.drawingId && l.layoutId === f.layoutId)?.layoutName : undefined
    return sheet ? `${name} / ${sheetName(sheet)}` : name
  }

  /** Drawing / sheet filter of the table: all, the drawing or sheet on screen, a chosen drawing and its sheets. */
  function openScopeMenu(anchor: HTMLElement) {
    const f = session.state.sheetFilter
    const set = (next: SheetFilter | undefined) => session.set({ sheetFilter: next })
    const shown = all0()
    const drawings = [...new Set(shown.map(l => l.drawingId))]
      .map(id => store.drawing(id))
      .filter((d): d is DrawingRef => !!d)
      .sort((a, b) => drawingTitle(a).localeCompare(drawingTitle(b), undefined, { numeric: true }))
    const entries: MenuEntry[] = [
      { label: t('scope.all'), checked: !f, run: () => set(undefined) },
      { label: t('scope.openDrawing'), checked: f?.kind === 'drawing', run: () => set({ kind: 'drawing' }) },
      { label: t('scope.openSheet'), checked: f?.kind === 'sheet', run: () => set({ kind: 'sheet' }) }
    ]
    if (drawings.length) entries.push('sep', { header: t('scope.drawings') }, ...drawings.map(d => ({ label: drawingTitle(d), checked: f?.kind === 'fixed' && f.drawingId === d.id && !f.layoutId, run: () => set({ kind: 'fixed', drawingId: d.id }) })))
    if (f?.kind === 'fixed') {
      const d = store.drawing(f.drawingId)
      const sheets = new Map<string, string>()
      for (const l of shown) if (l.drawingId === f.drawingId) sheets.set(l.layoutId, sheetName(l.layoutName))
      if (d && sheets.size > 1)
        entries.push(
          'sep',
          { header: t('scope.sheetsOf', { name: drawingTitle(d) }) },
          ...[...sheets].map(([id, name]) => ({ label: name, checked: f.layoutId === id, run: () => set({ kind: 'fixed', drawingId: f.drawingId, layoutId: id }) }))
        )
    }
    openMenu(anchor, entries, { minWidth: 220 })
  }

  /** The category shown on the Zones tab (its own tab); the first one when none was chosen or it is gone. */
  let zoneTab: string | undefined

  function newZoneCategory() {
    void askText(t('dlg.category'), t('dlg.categoryName')).then(n => {
      if (!n) return
      const c = store.addZoneCategory(n)
      if (c) zoneTab = c.id
      renderZones()
    })
  }

  /**
   * Zones tab: a tab for each category, and the totals of the measurements in the table by its zones, as a table
   * across the whole panel (like the measurements). A click on a zone filters by it; the zone menu makes it
   * current, renames or deletes it.
   */
  function renderZones() {
    const box = $('#zones')
    if (!projectOpen) return replace(box, h('p', { class: 'muted small zintro' }, t('zones.noProject')))
    const p = store.project
    const s = session.state
    const groupIds = visibleGroupIds()
    const groups = groupIds.map(id => store.group(id)).filter((g): g is DimensionGroup => !!g)
    const kinds = new Set(groups.map(g => g.kind))
    const kind = kinds.size === 1 ? [...kinds][0] : undefined
    const lines = groupIds.flatMap(id => store.linesOf(id)).filter(inScope)
    const q = quantityOf(p)
    const addCat = h('button', { class: 'ztab add', type: 'button', dataset: { tip: t('cmd.newCategory') }, disabled: store.readOnly, onclick: () => newZoneCategory() }, icon('plus', 'ico xs'), t('cmd.newCategory'))
    const c = p.zoneCategories.find(x => x.id === zoneTab) ?? p.zoneCategories[0]
    zoneTab = c?.id
    const tabs = h(
      'div',
      { class: 'ztabs', role: 'tablist' },
      ...p.zoneCategories.map(x => {
        const filtered = !!s.zoneFilter[x.id]?.length
        return h(
          'button',
          {
            type: 'button',
            role: 'tab',
            class: 'ztab' + (x === c ? ' active' : ''),
            'aria-selected': String(x === c),
            onclick: () => {
              zoneTab = x.id
              renderZones()
            },
            oncontextmenu: (ev: MouseEvent) => {
              ev.preventDefault()
              categoryMenu({ x: ev.clientX, y: ev.clientY }, x)
            }
          },
          h('span', null, zoneCategoryName(x)),
          h('span', { class: 'muted cnt' }, String(x.zones.length)),
          x.required ? h('span', { class: 'xtag', dataset: { tip: t('zones.required.tip') } }, t('zones.required')) : null,
          filtered ? icon('filter', 'ico xs') : null
        )
      }),
      addCat
    )
    if (!c) return replace(box, tabs, h('p', { class: 'muted small zintro' }, t('zones.noCategories')))
    const intro = !groups.length ? t('zones.intro.none') : kind ? t('zones.intro') : t('zones.intro.mixed')
    const others: ZoneFilter = { ...s.zoneFilter }
    delete others[c.id]
    const own = new Set(s.zoneFilter[c.id] ?? [])
    const sums = new Map<string, { n: number; v: number }>()
    for (const l of lines) {
      if (!matchesZones(l, others)) continue
      const k = l.zones[c.id] ?? NO_ZONE
      const e = sums.get(k) ?? { n: 0, v: 0 }
      e.n++
      if (isCounted(l)) e.v += q(l)
      sums.set(k, e)
    }
    const cur = p.currentZones[c.id]
    const unit = kind ? t(`unit.${kind}`) : ''
    const row = (id: string, label: string, z?: { id: string; name: string }) => {
      const e = sums.get(id) ?? { n: 0, v: 0 }
      return h(
        'tr',
        {
          class: (own.has(id) ? 'sel' : '') + (z && cur === z.id ? ' current' : '') + (z ? '' : ' nozone'),
          // a filter toggle (Enter / Space)
          role: 'button',
          tabindex: '0',
          'aria-pressed': String(own.has(id)),
          dataset: { tip: t('zones.row.tip') },
          onclick: (ev: MouseEvent) => {
            if ((ev.target as Element).closest('.iconbtn')) return
            toggleZoneFilter(c, id)
          },
          onkeydown: (ev: KeyboardEvent) => {
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault()
              toggleZoneFilter(c, id)
            }
          },
          oncontextmenu: z
            ? (ev: MouseEvent) => {
                ev.preventDefault()
                zoneMenu({ x: ev.clientX, y: ev.clientY }, c, z)
              }
            : undefined
        },
        h('td', { class: 'zdotcell' }, h('span', { class: 'zdot', dataset: z && cur === z.id ? { tip: t('zones.current.tip') } : {} })),
        h('td', { class: 'name' }, label),
        h('td', { class: 'num' }, String(e.n)),
        h('td', { class: 'num strong' }, kind ? fmt(e.v, kind === 'count' ? 0 : 2) : '—'),
        h('td', { class: 'unit muted' }, unit),
        h('td', { class: 'act' }, z ? h('button', { class: 'iconbtn xs', type: 'button', 'aria-label': t('zones.zoneMenu'), dataset: { tip: t('zones.zoneMenu') }, onclick: (ev: MouseEvent) => zoneMenu(ev.currentTarget as HTMLElement, c, z) }, icon('menu', 'ico xs')) : null)
      )
    }
    const rows = c.zones.map(z => row(z.id, z.name, z))
    if (sums.get(NO_ZONE)?.n || own.has(NO_ZONE)) rows.push(row(NO_ZONE, t('zones.without')))
    const bar = h(
      'div',
      { class: 'zbar' },
      h('span', { class: 'muted small grow' }, intro),
      own.size ? h('button', { class: 'linklike small', type: 'button', onclick: () => setZoneFilter(c, new Set()) }, t('zones.showAll')) : null,
      h('button', { class: 'btn small', type: 'button', disabled: store.readOnly, onclick: () => void newZone(c) }, icon('plus', 'ico xs'), t('cmd.newZone')),
      h('button', { class: 'iconbtn xs', type: 'button', 'aria-label': t('zones.categoryMenu'), dataset: { tip: t('zones.categoryMenu') }, onclick: (e: MouseEvent) => categoryMenu(e.currentTarget as HTMLElement, c) }, icon('menu', 'ico xs'))
    )
    const table = rows.length
      ? h(
          'table',
          { class: 'ztable' },
          h('thead', null, h('tr', null, h('th', { class: 'zdotcell' }), h('th', null, t('zones.col.zone')), h('th', { class: 'num' }, t('zones.col.measurements')), h('th', { class: 'num' }, t('zones.col.quantity')), h('th'), h('th', { class: 'act' }))),
          h('tbody', null, ...rows)
        )
      : h('p', { class: 'muted small zintro' }, t('zones.noZones'))
    replace(box, tabs, bar, table)
  }

  function setZoneFilter(c: ZoneCategory, next: Set<string>) {
    const all: ZoneFilter = { ...session.state.zoneFilter }
    if (next.size) all[c.id] = [...next]
    else delete all[c.id]
    session.set({ zoneFilter: all })
  }

  function toggleZoneFilter(c: ZoneCategory, id: string) {
    const next = new Set(session.state.zoneFilter[c.id] ?? [])
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setZoneFilter(c, next)
  }

  /** Zone filter chips above the measurements table, and the "filtered" mark of the groups pane. */
  function renderZoneFilterBar() {
    const p = store.project
    const f = session.state.zoneFilter
    const cats = p.zoneCategories.filter(c => c.zones.length || f[c.id]?.length)
    const active = cats.filter(c => f[c.id]?.length)
    const scoped = !!session.state.sheetFilter
    const scope = h(
      'button',
      { type: 'button', class: 'zfchip' + (scoped ? ' on' : ''), dataset: { tip: t('scope.tip') } },
      icon('drawing', 'ico xs'),
      h('span', null, `${t('col.drawing')}: ${scopeLabel()}`),
      icon('chevronDown', 'ico xs')
    )
    scope.addEventListener('click', () => openScopeMenu(scope))
    const sf = session.state.statusFilter ?? []
    const statusChipBtn = usesStatuses(p) || sf.length
      ? (() => {
          const b = h(
            'button',
            { type: 'button', class: 'zfchip' + (sf.length ? ' on' : ''), dataset: { tip: t('lineStatus.filter.tip') } },
            icon('checklist', 'ico xs'),
            h('span', null, `${t('col.checkStatus')}: ${sf.length ? statusesOf(p).filter(st => sf.includes(st.id)).map(statusName).join(', ') : t('zones.all')}`),
            icon('chevronDown', 'ico xs')
          )
          b.addEventListener('click', () => {
            const toggle = (id: string) => {
              const next = new Set(session.state.statusFilter ?? [])
              if (next.has(id)) next.delete(id)
              else next.add(id)
              session.set({ statusFilter: next.size ? [...next] : undefined })
            }
            openMenu(b, [{ label: t('zones.all'), checked: !sf.length, run: () => session.set({ statusFilter: undefined }) }, 'sep', ...statusesOf(p).map(st => ({ label: statusName(st), checked: sf.includes(st.id), run: () => toggle(st.id) }))], { minWidth: 200 })
          })
          return b
        })()
      : null
    replace(
      $('#zoneFilterBar'),
      p.drawings.length ? scope : null,
      statusChipBtn,
      ...cats.map(c => {
        const on = !!f[c.id]?.length
        const b = h(
          'button',
          { type: 'button', class: 'zfchip' + (on ? ' on' : ''), dataset: { tip: t('zones.filter.tip') } },
          icon('filter', 'ico xs'),
          h('span', null, `${zoneCategoryName(c)}: ${filterLabel(c)}`),
          icon('chevronDown', 'ico xs')
        )
        b.addEventListener('click', () => openZoneFilter(b, c))
        return b
      }),
      active.length || scoped || sf.length ? h('button', { type: 'button', class: 'iconbtn xs', 'aria-label': t('zones.clearFilter'), dataset: { tip: t('zones.clearFilter') }, onclick: () => session.set({ zoneFilter: {}, sheetFilter: undefined, statusFilter: undefined }) }, icon('close', 'ico xs')) : null
    )
    const tag = $('#groupFilterTag')
    tag.hidden = !active.length
    if (!active.length) tag.removeAttribute('aria-label')
    tag.onclick = () => session.set({ zoneFilter: {} })
    if (active.length) {
      const what = active.map(c => `${zoneCategoryName(c)}: ${filterLabel(c)}`).join('; ')
      tag.dataset.tip = t('zones.filteredTip', { what })
      tag.setAttribute('aria-label', tag.dataset.tip)
    }
  }

  function filterLabel(c: ZoneCategory): string {
    const f = session.state.zoneFilter[c.id] ?? []
    if (!f.length) return t('zones.all')
    if (f.length === 1) return f[0] === NO_ZONE ? t('zones.without') : c.zones.find(z => z.id === f[0])?.name ?? '?'
    return t('zones.nSelected', { n: f.length })
  }

  /** Filter by zones of a category: several can be ticked (any of them), and "without a zone". */
  function openZoneFilter(anchor: HTMLElement, c: ZoneCategory) {
    const f = new Set(session.state.zoneFilter[c.id] ?? [])
    const set = (next: Set<string>) => setZoneFilter(c, next)
    const toggle = (id: string) => {
      const next = new Set(f)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      set(next)
      // the menu stays open to tick several
      requestAnimationFrame(() => openZoneFilter(anchor, c))
    }
    openMenu(
      anchor,
      [
        { label: t('zones.all'), checked: !f.size, run: () => set(new Set()) },
        'sep',
        ...c.zones.map(z => ({ label: z.name, checked: f.has(z.id), run: () => toggle(z.id) })),
        { label: t('zones.without'), checked: f.has(NO_ZONE), run: () => toggle(NO_ZONE) }
      ],
      { minWidth: 200 }
    )
  }

  function categoryMenu(anchor: HTMLElement | { x: number; y: number }, c: ZoneCategory) {
    openMenu(anchor, [
      { label: t('cmd.rename'), icon: 'rename', run: async () => { const n = await askText(t('dlg.category'), t('dlg.categoryName'), zoneCategoryName(c)); if (n) store.renameZoneCategory(c.id, n) } },
      { label: t('zones.required'), checked: !!c.required, run: () => store.setZoneCategoryRequired(c.id, !c.required) },
      'sep',
      {
        label: t('zones.deleteCategory'),
        icon: 'trash',
        danger: true,
        run: async () => {
          const n = store.project.lines.filter(l => l.zones[c.id]).length
          if (await confirmDlg(t('zones.deleteCategory'), t('zones.deleteCategory.text', { name: zoneCategoryName(c), n }), t('cmd.delete'), { danger: true })) {
            store.removeZoneCategory(c.id)
            status(t('zones.categoryDeleted', { name: zoneCategoryName(c) }), 'info', undoAction())
          }
        }
      }
    ])
  }

  function zoneMenu(at: HTMLElement | { x: number; y: number }, c: ZoneCategory, z: { id: string; name: string }) {
    openMenu(at, [
      { label: t('zones.makeCurrent'), checked: store.project.currentZones[c.id] === z.id, run: () => store.setCurrentZone(c.id, z.id) },
      { label: t('cmd.rename'), icon: 'rename', run: async () => { const n = await askText(t('dlg.zone', { category: zoneCategoryName(c) }), t('dlg.zoneName'), z.name); if (n) store.renameZone(c.id, z.id, n) } },
      'sep',
      { label: t('zones.deleteZone'), icon: 'trash', danger: true, run: () => removeZoneDialog(c, z) }
    ])
  }

  /** Delete a zone: its measurements go to another zone of the category or stay without one. */
  function removeZoneDialog(c: ZoneCategory, z: { id: string; name: string }) {
    const n = store.project.lines.filter(l => l.zones[c.id] === z.id).length
    const others = c.zones.filter(x => x.id !== z.id)
    const name = `rz-${Math.random().toString(36).slice(2)}`
    const leave = h('input', { type: 'radio', name, checked: true })
    const move = h('input', { type: 'radio', name })
    const to = h('select', { 'aria-label': t('zones.moveTo') }, ...others.map(x => h('option', { value: x.id }, x.name)))
    to.addEventListener('focus', () => (move.checked = true))
    to.addEventListener('change', () => (move.checked = true))
    const rows: Node[] = [infoRow(t('zones.deleteZone.count'), String(n))]
    if (n && others.length)
      rows.push(
        h(
          'div',
          { class: 'pd-field top' },
          h('span', { class: 'pd-label' }, t('zones.deleteZone.lines')),
          h('div', null, h('label', { class: 'pd-check first' }, leave, h('span', null, t('zones.leaveWithout'))), h('label', { class: 'pd-check rz-move' }, move, h('span', null, t('zones.moveTo')), to))
        )
      )
    else if (n) rows.push(h('div', { class: 'pd-field' }, h('span'), h('p', { class: 'pd-note value-note' }, t('zones.deleteZone.noOther'))))
    const dlg = valueDialog(
      modal(
        t('zones.deleteZone.title', { name: z.name }),
        [h('div', { class: 'pd-wide' }, ...rows)],
        ok => {
          if (!ok) return
          store.removeZone(c.id, z.id, n && others.length && move.checked ? to.value : undefined)
          status(t('zones.zoneDeleted', { name: z.name }), 'info', undoAction())
        },
        t('zones.deleteZone')
      )
    )
    dlg.classList.add('dlg-danger')
    dlg.querySelector<HTMLButtonElement>('.dlg-buttons .btn.primary')?.classList.add('danger-fill')
    dlg.showModal()
    dlg.querySelector<HTMLButtonElement>('.dlg-buttons .btn:not(.primary)')?.focus()
  }

  /** Give measurements a zone of a category (or none); a drawing that locks the category keeps its own. */
  function assignZone(ids: string[], c: ZoneCategory, zoneId: string | undefined) {
    const r = store.setLineZones(ids, c.id, zoneId)
    status(r.locked ? t('zones.assignedLocked', { n: r.changed, locked: r.locked }) : t('zones.assigned', { n: r.changed }), r.locked ? 'warn' : 'info')
  }

  /** Menu of the zones of every category for the selected measurements. */
  function setZonesMenu(at: HTMLElement | { x: number; y: number }, ids: string[]) {
    const set = new Set(ids)
    const lines = store.project.lines.filter(l => set.has(l.id))
    const entries: MenuEntry[] = []
    for (const c of store.project.zoneCategories.filter(x => x.zones.length)) {
      const vals = new Set(lines.map(l => l.zones[c.id]))
      const only = vals.size === 1 ? [...vals][0] : null
      if (entries.length) entries.push('sep')
      entries.push(
        { header: zoneCategoryName(c) },
        ...c.zones.map(z => ({ label: z.name, checked: only === z.id, run: () => assignZone(ids, c, z.id) })),
        { label: t('zones.without'), checked: vals.size === 1 && only === undefined, run: () => assignZone(ids, c, undefined) }
      )
    }
    openMenu(at, entries, { minWidth: 200 })
  }

  async function setDrawingZone(d: DrawingRef, c: ZoneCategory, zoneId: string | undefined, locked: boolean) {
    const moving = locked ? store.project.lines.filter(l => l.drawingId === d.id && l.zones[c.id] !== zoneId).length : 0
    const zone = c.zones.find(z => z.id === zoneId)?.name ?? ''
    if (moving && !(await confirmDlg(t('zones.lockTitle'), t('zones.lockText', { n: moving, zone, name: drawingTitle(d) }), t('zones.lockOk')))) return
    const n = store.setDrawingZone(d.id, c.id, zoneId, locked)
    if (session.state.drawingId === d.id) store.applyDrawingZones(d.id)
    if (n) status(t('zones.moved', { n, zone }), 'info', undoAction())
  }

  /** A new measurement needs a zone in every required category (the guard of the measuring tools). */
  function zonesReady(): boolean {
    const id = session.state.drawingId
    if (!id) return true
    const missing = store.missingRequiredZones(id)
    if (!missing.length) return true
    // the zone chips of the measure bar show the missing ones in red
    status(t('zones.requiredMissing', { names: missing.map(zoneCategoryName).join(', ') }), 'warn')
    return false
  }

  function renderDetails() {
    const box = $('#details')
    const s = session.state
    const p = store.project
    const rows: [string, string][] = []
    const sh = sheet()
    if (sh) {
      const sc = store.scaleOf(sh.drawingId, sh.layoutId)
      const d = store.drawing(sh.drawingId)
      if (d) {
        rows.push([t('det.drawing'), drawingTitle(d)])
        if (d.title) rows.push([t('det.file'), d.name])
      }
      rows.push([t('det.sheet'), sheetName(sh.layoutName)])
      rows.push([t('det.scale'), t('det.scaleValue', { value: fmt(store.metresPerUnit(sh.drawingId, sh.layoutId), 6) })])
      rows.push([t('det.source'), sc && sc.source !== 'insunits' ? t(`det.src.${sc.source}` as MessageKey) : `INSUNITS (${insUnitsName(d?.insUnits)})`])
      rows.push([t('det.scaleCheck'), sheetTrustText(sh.drawingId, sh.layoutId)])
    }
    const l = s.selectedLineIds.length === 1 ? p.lines.find(x => x.id === s.selectedLineIds[0]) : undefined
    const kv = (r: [string, string][]) => h('table', { class: 'kv' }, ...r.map(([k, v]) => h('tr', null, h('th', null, k), h('td', null, v))))
    const children: (Node | null)[] = [kv(rows)]
    if (l) {
      const g = store.group(l.groupId)!
      const unit = t(`unit.${g.kind}`)
      const f = store.factor(l)
      const qv = l.value * f
      const when = (iso: string, who?: string) => `${new Date(iso).toLocaleString(intlLocale())}${who ? ` · ${who}` : ''}`
      const lr: [string, string][] = [
        [t('det.group'), groupName(g)],
        [t('det.method'), t(`method.${l.method}`)],
        ...((f !== 1
          ? [
              [t('det.measured'), `${fmt(l.value, 6)} ${unit}`],
              [t('det.factor'), factorText(l)]
            ]
          : []) as [string, string][]),
        [t('det.exact'), `${fmt(qv, 6)} ${unit}`],
        ...((store.project.rounding !== 'none' ? [[t(store.project.rounding === 'cent' ? 'det.upCent' : 'det.up'), `${roundedText(qv)} ${unit}`]] : []) as [string, string][])
      ]
      // cut-outs: the outline as measured and what they take away
      if (l.cutouts?.length) {
        const mpu = store.lineMetresPerUnit(l)
        const k = g.kind === 'volume' ? (lineHeight(g, l) ?? 1) : 1
        const taken = (l.cutArea ?? 0) * mpu * mpu * k
        lr.push([t('det.gross'), `${fmt(l.value + taken, 6)} ${unit}`], [t('det.cutouts'), `${l.cutouts.length} · −${fmt(taken, 6)} ${unit}`])
      }
      // height, width and what they give (times the multiplier, as the quantity)
      const lh = lineHeight(g, l)
      const lw = lineWidth(g, l)
      if (lh !== undefined) lr.push([t(g.kind === 'volume' ? 'gprops.depth' : 'gprops.height'), `${fmt(lh, 4)} ${t('unit.length')}${l.height === undefined ? ` ${t('det.ofGroup')}` : ''}`])
      if (lw !== undefined) lr.push([t('gprops.width'), `${fmt(lw, 4)} ${t('unit.length')}${l.width === undefined ? ` ${t('det.ofGroup')}` : ''}`])
      const dv = derivedOf(p, l, g)
      for (const k of DERIVED_KINDS) if (dv[k] !== undefined) lr.push([t(`derived.${k}`), `${fmt(dv[k]! * f, 6)} ${t(`unit.${DERIVED_UNIT[k]}`)}`])
      const valueRows = lr.length
      lr.push(
        ...((l.method === 'manual'
          ? [
              ...(l.manual ? [[t('det.input'), manualText(l.manual.input)]] : []),
              [t('det.place'), t(l.points.length ? 'det.placed' : 'det.notPlaced')]
            ]
          : [
              [t('det.raw'), fmt(l.rawValue, 4)],
              [t('det.points'), String(l.points.length)]
            ]) as [string, string][]),
        [t('det.created'), when(l.createdAt, l.author)],
        ...((l.updatedAt ? [[t('det.updated'), when(l.updatedAt, l.updatedBy)]] : []) as [string, string][])
      )
      const lreg = store.scaleRegion(l.scaleRegionId)
      const scaleRows: [string, string][] = []
      if (lreg) scaleRows.push([t('det.scaleRegion'), lreg.notToScale ? t('det.inNotToScale', { name: scaleRegionName(lreg) }) : t('det.regionValue', { name: scaleRegionName(lreg), scale: regionScaleText(store, lreg) })])
      const lineMpu = store.lineMetresPerUnit(l)
      // measured with another scale than it is computed by now: the value was recalculated
      if (l.takenScale && g.kind !== 'count' && !sameScale(l.takenScale.metresPerUnit, lineMpu)) {
        const ins = store.drawing(l.drawingId)?.insUnits
        scaleRows.push([t('det.takenScale'), t('det.takenScale.value', { was: mpuText(l.takenScale.metresPerUnit, ins), now: mpuText(lineMpu, ins) })])
      }
      lr.splice(valueRows, 0, ...scaleRows)
      if (l.objects?.length) {
        const o = l.objects[0]
        lr.push([t('det.object'), `${o.type}${o.blockName ? ` «${o.blockName}»` : ''}`])
        if (o.layer) lr.push([t('det.layer'), o.layer])
        if (o.path.length) lr.push([t('det.path'), o.path.join(' / ')])
      }
      const note = h('textarea', { rows: 2, maxlength: '500', placeholder: t('det.note') }) as HTMLTextAreaElement
      note.value = l.note ?? ''
      note.readOnly = store.readOnly
      note.addEventListener('change', () => store.setLineNote(l.id, note.value))
      children.push(h('h4', null, t('det.selected')), kv(lr))
      if (l.method === 'manual' && !s.viewingRevisionId && !store.readOnly) children.push(h('p', null, h('button', { type: 'button', class: 'btn small', onclick: () => void editManual(l) }, icon('manual', 'ico sm'), t('cmd.editManual'))))
      if (l.cutouts?.length && !s.viewingRevisionId && !store.readOnly) children.push(h('p', null, h('button', { type: 'button', class: 'btn small', onclick: () => cmds.run('ln.removeCutouts') }, icon('undo', 'ico sm'), t('cmd.removeCutouts'))))
      children.push(statusEditor([l]), multiplierEditor([l]), excludedEditor([l]), dimsEditor([l]), lineZonesEditor([l]), note)
      if (isEditable(l) && !s.viewingRevisionId) {
        children.push(h('p', { class: 'muted small' }, t(g.kind === 'count' ? 'edit.hintCount' : 'edit.hint')))
        if (l.cutouts?.length) children.push(h('p', { class: 'muted small' }, t('edit.hintCutouts')))
      }
    } else if (s.selectedLineIds.length > 1) {
      const ids = new Set(s.selectedLineIds)
      const sel = p.lines.filter(x => ids.has(x.id))
      children.push(h('p', { class: 'muted' }, t('det.multi', { n: s.selectedLineIds.length })), statusEditor(sel), multiplierEditor(sel), excludedEditor(sel), dimsEditor(sel), lineZonesEditor(sel))
    } else {
      // a group without a selected measurement: its total and derived quantities
      const g = activeGroup()
      if (g) {
        const unit = t(`unit.${g.kind}`)
        const gr: [string, string][] = [[t('det.group'), groupName(g)], [t('det.total'), `${fmt(store.total(g.id, s.zoneFilter), 4)} ${unit}`]]
        if (g.height !== undefined) gr.push([t(g.kind === 'volume' ? 'gprops.depth' : 'gprops.height'), `${fmt(g.height, 4)} ${t('unit.length')}`])
        if (g.width !== undefined) gr.push([t('gprops.width'), `${fmt(g.width, 4)} ${t('unit.length')}`])
        const dt = derivedTotalsOf([g.id])
        for (const k of DERIVED_KINDS) if (dt[k] !== undefined) gr.push([t(`derived.${k}`), `${fmt(dt[k]!, 4)} ${t(`unit.${DERIVED_UNIT[k]}`)}`])
        children.push(h('h4', null, t('det.groupTotals')), kv(gr))
      }
    }
    replace(box, ...children)
  }

  /** Derived totals of groups with the zone filter of the table. */
  function derivedTotalsOf(groupIds: string[]): Partial<Record<DerivedKind, number>> {
    const p = store.project
    const f = factorOf(p)
    const out: Partial<Record<DerivedKind, number>> = {}
    const ids = new Set(groupIds)
    for (const l of p.lines) {
      if (!ids.has(l.groupId) || l.review || !matchesZones(l, session.state.zoneFilter)) continue
      const d = derivedOf(p, l, store.group(l.groupId))
      for (const [k, v] of Object.entries(d) as [DerivedKind, number][]) out[k] = (out[k] ?? 0) + v * f(l)
    }
    return out
  }

  /**
   * The own multiplier of the selected measurements ("(different)" when they differ), with the multipliers of
   * their drawing and sheet under it. A change is one undo step.
   */
  function multiplierEditor(lines: MeasureLine[]): Node | null {
    if (!lines.length || session.state.viewingRevisionId) return null
    const own = new Set(lines.map(l => l.multiplier ?? 1))
    const input = h('input', { type: 'text', class: 'narrow', autocomplete: 'off', 'aria-label': t('det.multiplier'), value: own.size === 1 ? numText([...own][0]) : '', placeholder: own.size > 1 ? t('zones.mixed') : '1', disabled: store.readOnly })
    input.addEventListener('change', () => {
      if (!input.value.trim() && own.size > 1) return
      setLineMultiplier(lines.map(l => l.id), input.value)
    })
    const inherited = new Set(lines.map(l => store.factor({ ...l, multiplier: undefined })))
    const from = inherited.size === 1 && [...inherited][0] !== 1 ? t('det.factorInherited', { m: fmt([...inherited][0], 4) }) : inherited.size > 1 ? t('det.factorInheritedMixed') : ''
    return h(
      'div',
      { class: 'dzones dmult' },
      h('label', { class: 'dzrow', dataset: { tip: t('cmd.lineMultiplier.tip') } }, h('span', null, t('det.multiplier')), input, h('span')),
      from ? h('p', { class: 'muted small' }, from) : null
    )
  }

  /** "Count in totals" of the selected measurements (indeterminate when they differ). */
  function excludedEditor(lines: MeasureLine[]): Node | null {
    if (!lines.length || session.state.viewingRevisionId) return null
    const n = lines.filter(l => l.excluded).length
    const box = h('input', { type: 'checkbox', checked: n === 0, disabled: store.readOnly })
    box.indeterminate = n > 0 && n < lines.length
    box.addEventListener('change', () => setExcluded(lines.map(l => l.id), !box.checked))
    return h('div', { class: 'dzones dexcl' }, h('label', { class: 'dzrow', dataset: { tip: t('cmd.excludeLines.tip') } }, h('span', null, t('det.counted')), h('span', null, box), h('span')))
  }

  /** Leave measurements out of the totals, or count them again. */
  function setExcluded(ids: readonly string[], excluded: boolean) {
    try {
      const n = store.setExcluded(ids, excluded)
      if (n) status(t(excluded ? 'status.excluded' : 'status.included', { n }), 'info', undoAction())
    } catch (e) {
      status((e as Error).message, 'warn')
      renderDetails()
    }
  }

  /** "Not in totals" for the selected measurements: all of them excluded → count them again, else exclude them all. */
  function toggleExcluded(ids: readonly string[]) {
    const set = new Set(ids)
    const lines = store.project.lines.filter(l => set.has(l.id))
    if (lines.length) setExcluded(ids, !lines.every(l => l.excluded))
  }

  /** Give measurements a multiplier typed by the user (empty — none). */
  function setLineMultiplier(ids: string[], text: string) {
    const m = text.trim() ? parseMultiplier(text) : 1
    if (m === undefined) {
      status(t('err.badMultiplier'), 'warn')
      return renderDetails()
    }
    const n = store.setLineMultiplier(ids, m)
    if (n) status(t('status.lineMultiplier', { n, m: fmt(m, 4) }), 'info', undoAction())
  }

  /** "Multiplier…" for the selected measurements. */
  async function lineMultiplierDialog(ids: string[]) {
    const lines = store.project.lines.filter(l => ids.includes(l.id))
    if (!lines.length) return
    const own = new Set(lines.map(l => l.multiplier ?? 1))
    const v = await askValue({
      title: t('dlg.lineMultiplier'),
      info: [[t('dlg.selected'), t('dlg.selectedCount', { n: lines.length })]],
      label: t('dlg.multiplier.label'),
      initial: own.size === 1 ? numText([...own][0]) : '',
      unit: '×',
      note: t('dlg.multiplier.note'),
      short: true
    })
    if (v === null) return
    setLineMultiplier(ids, v)
  }

  /** Multiplier of a drawing as a whole, or of one of its sheets. */
  async function drawingMultiplierDialog(d: DrawingRef, sheetRef?: { id: string; name: string }) {
    const cur = sheetRef ? (d.sheetMultipliers?.[sheetRef.id] ?? 1) : (d.multiplier ?? 1)
    const info: [string, string][] = [[t('dlg.multiplier.drawing'), drawingTitle(d)]]
    if (sheetRef) info.push([t('dlg.multiplier.sheet'), sheetName(sheetRef.name)])
    const v = await askValue({
      title: t(sheetRef ? 'dlg.sheetMultiplier' : 'dlg.drawingMultiplier'),
      info,
      label: t('dlg.multiplier.label'),
      initial: numText(cur),
      unit: '×',
      note: t(sheetRef ? 'dlg.multiplier.noteSheet' : 'dlg.multiplier.noteDrawing'),
      short: true
    })
    if (v === null) return
    const m = v.trim() ? parseMultiplier(v) : 1
    if (m === undefined) return status(t('err.badMultiplier'), 'warn')
    if (store.setDrawingMultiplier(d.id, m, sheetRef?.id)) status(t('status.drawingMultiplier', { name: sheetRef ? `${drawingTitle(d)} / ${sheetRef.name}` : drawingTitle(d), m: fmt(m, 4) }), 'info', undoAction())
  }

  /** Ribbon "Multiplier": the open drawing, or the sheet on screen. */
  function drawingMultiplierMenu(): MenuEntry[] {
    const d = store.drawing(session.state.drawingId)
    if (!d) return []
    const sh = sheet()
    return [
      { header: t('cmd.drawingMultiplier') },
      { label: t('mult.drawing', { name: drawingTitle(d), m: fmt(d.multiplier ?? 1, 4) }), icon: 'drawing', run: () => void drawingMultiplierDialog(d) },
      sh ? { label: t('mult.sheet', { sheet: sheetName(sh.layoutName), m: fmt(d.sheetMultipliers?.[sh.layoutId] ?? 1, 4) }), icon: 'sheet', run: () => void drawingMultiplierDialog(d, { id: sh.layoutId, name: sh.layoutName }) } : null
    ].filter(Boolean) as MenuEntry[]
  }

  /** "×3" in the drawings tree for a drawing or sheet counted several times. */
  function multTag(m: number | undefined, tip: string): Node | null {
    return m !== undefined && m !== 1 ? h('span', { class: 'xtag multtag', dataset: { tip } }, `×${fmt(m, 4)}`) : null
  }

  /** At most this many IDs pasted at once are looked up. */
  const MAX_GOTO_IDS = 5000

  /**
   * Go to a measurement by its ID (as in the CSV and Excel exports): the whole ID or its beginning (at least 4
   * characters, when only one ID starts so). Its drawing and sheet open, the table shows its group and row.
   * Several IDs (a column copied from Excel) select every measurement found, by whole IDs only.
   */
  async function gotoLineDialog() {
    const v = await askValue({ title: t('dlg.gotoLine'), label: t('dlg.gotoLine.label'), note: t('dlg.gotoLine.note'), okLabel: t('dlg.gotoLine.ok'), maxLength: MAX_GOTO_IDS * 40, list: true })
    if (!v) return
    const keys = [...new Set(v.split(/[\s,;]+/).filter(Boolean))].slice(0, MAX_GOTO_IDS)
    if (keys.length > 1) return gotoLines(keys)
    const key = v.trim().toLowerCase()
    const lines = store.project.lines
    let l = lines.find(x => x.id.toLowerCase() === key)
    if (!l && key.length >= 4) {
      const found = lines.filter(x => x.id.toLowerCase().startsWith(key))
      if (found.length > 1) return status(t('status.gotoMany', { n: found.length, id: v.trim() }), 'warn')
      l = found[0]
    }
    if (!l) return status(t('status.gotoNone', { id: v.trim() }), 'warn')
    const target = l
    // the table shows its group, without the filters that would hide it
    if (hiddenInTable(target)) clearTableFilters()
    if (layout.hideBottom) setLayout({ hideBottom: false })
    if (bottomTab !== 'lines') showBottomTab('lines')
    session.set({ activeGroupId: target.groupId, activeGroupFolderId: undefined, multiGroupIds: undefined, selectedLineIds: [target.id] })
    revealRow = true
    await selectLine(target, true)
    revealRow = true
    scheduleRender(true)
    const d = store.drawing(target.drawingId)
    status(t('status.gotoFound', { group: groupName(store.group(target.groupId)!), drawing: d ? drawingTitle(d) : '?', sheet: sheetName(target.layoutName) }))
  }

  /** Would the filters of the table hide this measurement? */
  function hiddenInTable(l: MeasureLine): boolean {
    return !matchesZones(l, session.state.zoneFilter) || !inScope(l) || (session.state.lineFilter === 'review' && !l.review) || !statusShown(l)
  }

  /** Several IDs: every measurement found is selected; the drawing and sheet of the first open and show them. */
  async function gotoLines(keys: string[]) {
    const byId = new Map(store.project.lines.map(l => [l.id.toLowerCase(), l]))
    const found: MeasureLine[] = []
    const missing: string[] = []
    for (const k of keys) {
      const l = byId.get(k.toLowerCase())
      if (l) found.push(l)
      else missing.push(k)
    }
    if (!found.length) return status(t('status.gotoNoneOf', { n: keys.length }), 'warn')
    const first = found[0]
    if (found.some(hiddenInTable)) clearTableFilters()
    if (bottomTab !== 'lines') showBottomTab('lines')
    const groups = [...new Set(found.map(l => l.groupId))]
    await selectLine(first, true)
    if (session.state.drawingId !== first.drawingId) return
    session.set({ activeGroupId: groups.length === 1 ? groups[0] : undefined, activeGroupFolderId: undefined, multiGroupIds: groups.length > 1 ? groups : undefined, selectedLineIds: found.map(l => l.id) })
    zoomToLines(found)
    revealRow = true
    scheduleRender(true)
    const elsewhere = found.filter(l => l.drawingId !== first.drawingId || l.layoutId !== first.layoutId).length
    const text = [t('status.gotoFoundMany', { n: found.length }), elsewhere ? t('status.gotoElsewhere', { n: elsewhere }) : '', missing.length ? t('status.gotoMissing', { n: missing.length, ids: missing.slice(0, 3).join(', ') + (missing.length > 3 ? '…' : '') }) : '']
    status(text.filter(Boolean).join(' · '), missing.length ? 'warn' : 'info')
  }

  /** Turn the view of the sheet by 90° (this session; saved views keep their turn). */
  function rotateView() {
    const deg = ((engine.viewRotation?.() ?? 0) + 90) % 360
    if (!engine.setViewRotation?.(deg)) return status(t('why.noRotate'), 'warn')
    status(t('status.rotated', { deg }))
    renderSheetStatus()
    cmds.refresh()
  }

  /** Settings: the name kept with measurements (this browser) and the rounding of quantities (this project). */
  function settingsDialog() {
    const author = h('input', { type: 'text', maxlength: String(AUTHOR_MAX), value: store.author, autocomplete: 'name', placeholder: t('settings.authorPh') })
    const cur: Rounding = store.project.rounding ?? 'integer'
    const rounding = h('select', { disabled: store.readOnly }, ...ROUNDINGS.map(r => h('option', { value: r, selected: r === cur }, t(`settings.rounding.${r}`))))
    const field = (text: string, control: Node, note: string) =>
      h('div', null, h('label', { class: 'pd-field' }, h('span', { class: 'pd-label' }, text), control), h('div', { class: 'pd-field' }, h('span'), h('p', { class: 'pd-note settings-note' }, note)))
    const dlg = modal(
      t('settings.title'),
      [
        h('section', { class: 'pd-sec pd-wide' }, h('h4', null, t('settings.browser')), field(t('settings.author'), author, t('settings.authorTip'))),
        // the project's own settings only with a project open (the start screen's placeholder is never saved)
        projectOpen ? h('section', { class: 'pd-sec pd-wide' }, h('h4', null, t('settings.project', { name: projectName(store.project) })), field(t('settings.rounding'), rounding, t('settings.roundingTip'))) : null
      ].filter(Boolean) as Node[],
      ok => {
        if (!ok) return
        const name = author.value.trim().slice(0, AUTHOR_MAX)
        if (name !== store.author) {
          store.author = name
          writeLs(AUTHOR_KEY, name)
        }
        if (projectOpen && !store.readOnly) store.setRounding(rounding.value as Rounding)
        renderAll()
        status(t('settings.saved'))
      },
      t('cmd.save')
    )
    dlg.classList.add('print-dialog', 'report-dialog', 'settings-dialog')
    dlg.showModal()
    author.focus()
  }

  /** Zones of the selected measurements, one list per category; "(different)" when they differ. */
  function lineZonesEditor(lines: MeasureLine[]): Node | null {
    const cats = store.project.zoneCategories.filter(c => c.zones.length)
    if (!cats.length || !lines.length || session.state.viewingRevisionId) return null
    const ids = lines.map(l => l.id)
    const MIXED = '?mixed' // value of the "(different)" option; zone ids never look like this
    return h(
      'div',
      { class: 'dzones' },
      h('h4', null, t('det.zones')),
      ...cats.map(c => {
        const vals = new Set(lines.map(l => l.zones[c.id] ?? ''))
        const mixed = vals.size > 1
        const value = mixed ? MIXED : [...vals][0]
        const lockedAll = lines.every(l => store.lockedZones(l.drawingId)[c.id] !== undefined)
        const sel = h(
          'select',
          { 'aria-label': zoneCategoryName(c), disabled: lockedAll },
          mixed ? h('option', { value: MIXED, selected: true, disabled: true }, t('zones.mixed')) : null,
          h('option', { value: '', selected: value === '' }, t('zones.without')),
          ...c.zones.map(z => h('option', { value: z.id, selected: value === z.id }, z.name))
        )
        sel.addEventListener('change', () => assignZone(ids, c, sel.value || undefined))
        const d = store.drawing(lines[0].drawingId)
        return h('label', { class: 'dzrow', dataset: lockedAll && d ? { tip: t('zones.lockedHere', { name: drawingTitle(d) }) } : {} }, h('span', null, zoneCategoryName(c)), sel, lockedAll ? icon('lock', 'ico xs') : h('span'))
      })
    )
  }

  /**
   * Zones of a drawing in a small window: per category the zone made current when the drawing is opened,
   * and the lock that gives it to all its measurements. Changes apply at once (each one undoable).
   * Opened from the ribbon (Drawings), the drawing's menu in the tree and the zone menu of the measuring bar.
   */
  function drawingZonesPopup(d: DrawingRef, at?: HTMLElement | DOMRect, side: 'right' | 'below' = 'below') {
    const body = h('div', { class: 'dzones' })
    const title = h('b')
    const render = () => {
      const cur = store.drawing(d.id)
      if (!cur) return pop.close()
      title.textContent = t('zones.drawingTitle', { name: drawingTitle(cur) })
      const cats = store.project.zoneCategories.filter(c => c.zones.length)
      if (!cats.length) return replace(body, h('p', { class: 'muted small' }, t('zones.noZonesHint')))
      replace(
        body,
        h('p', { class: 'muted small' }, t('zones.ofDrawing.tip')),
        ...cats.map(c => {
          const dz = cur.zones?.[c.id]
          const sel = h('select', { 'aria-label': zoneCategoryName(c) }, h('option', { value: '' }, t('zones.noDefault')), ...c.zones.map(z => h('option', { value: z.id, selected: dz?.zoneId === z.id }, z.name)))
          const lock = h(
            'button',
            {
              type: 'button',
              class: 'iconbtn xs locktoggle' + (dz?.locked ? ' on' : ''),
              'aria-pressed': String(!!dz?.locked),
              'aria-label': t('zones.lock'),
              disabled: !dz?.zoneId,
              dataset: { tip: t('zones.lock.tip') }
            },
            icon('lock', 'ico xs')
          )
          sel.addEventListener('change', async () => {
            await setDrawingZone(cur, c, sel.value || undefined, !!dz?.locked && !!sel.value)
            render()
          })
          lock.addEventListener('click', async () => {
            await setDrawingZone(cur, c, dz?.zoneId, !dz?.locked)
            render()
          })
          return h('div', { class: 'dzrow' }, h('span', null, zoneCategoryName(c)), sel, lock)
        })
      )
    }
    const form = h(
      'div',
      { class: 'gpop dzpop' },
      h('div', { class: 'gpop-head' }, title),
      body,
      h('div', { class: 'dlg-buttons' }, h('button', { type: 'button', class: 'btn', onclick: () => pop.close() }, t('cmd.close')))
    )
    const button = ribbonButton('drw.zones')
    const anchor = at ?? button
    const v = $('#view').getBoundingClientRect()
    const usable = anchor && (!(anchor instanceof HTMLElement) || anchor.offsetParent)
    const pop = openPopover(usable ? anchor : new DOMRect(v.left + 16, v.top + 16, 0, 0), form, { side: usable ? side : 'below', label: t('cmd.drawingZones'), trigger: at ? undefined : button })
    render()
  }

  // ------------------------------------------------------------------ scale regions
  /** Paper sheets told about "Regions from viewports" in this session (measured before regions existed). */
  const viewportHinted = new Set<string>()

  /**
   * A paper sheet is shown. Its viewports become scale regions by themselves while nothing is measured on
   * it (no value changes); with measurements the user is told about the command instead. Regions that
   * follow their viewport take its frame and scale again (they change only with a new file).
   */
  function syncViewportRegions(layoutId: string) {
    const drawingId = session.state.drawingId
    if (!drawingId || session.state.viewingRevisionId || store.readOnly || !engine.isOpen || engine.activeLayoutId() !== layoutId) return
    const layouts = engine.layouts()
    const cur = layouts.find(l => l.id === layoutId)
    const model = layouts.find(l => l.isModel)
    const vps = engine.viewports?.() ?? []
    // a PDF page has no model sheet: its viewports state their scales themselves
    if (!cur || cur.isModel || (!model && !vps.some(v => v.metresPerUnit !== undefined))) return
    // no viewports and no regions made from them: nothing to do
    if (!vps.length && !store.scaleRegionsOf(drawingId, layoutId).some(r => r.viewportId)) return
    const done = store.viewportSheetDone(drawingId, layoutId)
    const measured = store.project.lines.some(l => l.drawingId === drawingId && l.layoutId === layoutId && l.method !== 'manual' && store.group(l.groupId)?.kind !== 'count')
    const key = `${drawingId}|${layoutId}`
    // a new file with another viewport scale would change frozen measurements: nothing is changed, the user is told
    // (the sheet still opens); "Regions from viewports" does it once their status allows
    const lockedKey = `vpLocked|${key}`
    let r: ReturnType<typeof store.syncViewportRegions>
    try {
      r = store.syncViewportRegions(drawingId, layoutId, model?.id, vps, { create: !done && !measured && vps.length > 0, record: false })
    } catch (e) {
      if (!(e instanceof LockedError)) throw e
      const message = t('status.viewportLocked', { sheet: cur.name, error: e.message })
      setNotice(lockedKey, { kind: 'warning', title: t('notice.viewportLocked', { sheet: cur.name }), message })
      if (!viewportHinted.has(lockedKey)) {
        viewportHinted.add(lockedKey)
        status(message, 'warn')
      }
      return cmds.refresh()
    }
    setNotice(lockedKey, undefined)
    if (r.recorded && r.changed) status(t('status.viewportRegionsChanged', { n: r.changed, sheet: cur.name }), 'warn', undoAction())
    else if (r.added) status(t('status.viewportRegions', { n: r.added, sheet: cur.name }))
    else if (!done && measured && vps.length && !viewportHinted.has(key)) {
      viewportHinted.add(key)
      status(t('status.viewportRegionsHint', { n: vps.length }))
    }
    const goneKey = `vpGone|${key}`
    if (r.orphans.length) {
      goneRegions.set(goneKey, r.orphans.map(x => x.id))
      setNotice(goneKey, { kind: 'warning', title: t('notice.viewportGone', { sheet: cur.name }), message: t('status.viewportGone', { names: r.orphans.map(x => scaleRegionName(x)).join(', '), n: r.orphans.length }) })
    } else if (goneRegions.delete(goneKey)) setNotice(goneKey, undefined)
    if (r.orphans.length && !viewportHinted.has(`${key}|gone`)) {
      viewportHinted.add(`${key}|gone`)
      status(t('status.viewportGone', { names: r.orphans.map(x => scaleRegionName(x)).join(', '), n: r.orphans.length }), 'warn')
    }
    cmds.refresh()
  }

  /** "Regions from viewports": regions for the viewports of this sheet that have none, as one undo step. */
  async function viewportRegionsCommand(beforeAsk?: () => void) {
    const sh = sheet()
    const model = engine.layouts().find(l => l.isModel)
    const vps = engine.viewports?.() ?? []
    if (!sh || (!model && !vps.some(v => v.metresPerUnit !== undefined)) || !vps.length) return status(t('why.noViewports'), 'warn')
    const r = await changeScale(t('dlg.scaleChange.viewports', { sheet: sheetName(sh.layoutName) }), () => store.syncViewportRegions(sh.drawingId, sh.layoutId, model?.id, vps, { create: true, record: true }), beforeAsk)
    if (!r) return
    status(r.added || r.updated || r.removed ? t('status.viewportRegionsMade', { n: r.added, changed: r.changed }) : t('status.viewportRegionsNone'), 'info', r.added || r.updated || r.removed ? undoAction() : undefined)
  }

  /** How a region gets its scale: 1:N (against the drawing units), by two points, or not to scale. */
  function askRegionScale(title: string, drawingId: string, initialRatio?: number): Promise<RegionScaleChoice | null> {
    return new Promise(resolve => {
      const units = insUnitsName(store.drawing(drawingId)?.insUnits)
      const name = `rs-${Math.random().toString(36).slice(2)}`
      const radio = (value: string, checked: boolean) => h('input', { type: 'radio', name, value, checked })
      const rRatio = radio('ratio', true)
      const rCal = radio('calibrate', false)
      const rNts = radio('notToScale', false)
      const n = h('input', { type: 'text', inputmode: 'decimal', value: initialRatio ? numText(initialRatio) : '', autocomplete: 'off', 'aria-label': t('dlg.regionScale.ratio'), class: 'value-short' })
      n.addEventListener('focus', () => (rRatio.checked = true))
      const option = (r: HTMLInputElement, head: Node | string, note: string) =>
        h('label', { class: 'pd-check described rs-opt' }, r, h('span', null, h('span', { class: 'rs-head' }, head), h('span', { class: 'pd-check-note' }, note)))
      const body = [
        h(
          'section',
          { class: 'pd-sec pd-wide' },
          h('h4', null, t('dlg.regionScale.how')),
          option(rRatio, h('span', { class: 'rs-ratio' }, t('dlg.regionScale.ratio'), h('span', null, t('dlg.regionScale.one')), n), t('dlg.regionScale.ratioTip', { units })),
          option(rCal, t('dlg.regionScale.calibrate'), t('dlg.regionScale.calibrateTip')),
          option(rNts, t('dlg.regionScale.notToScale'), t('dlg.regionScale.notToScaleTip'))
        )
      ]
      const dlg = valueDialog(modal(title, body, ok => {
        if (!ok) return resolve(null)
        if (rCal.checked) return resolve({ kind: 'calibrate' })
        if (rNts.checked) return resolve({ kind: 'notToScale' })
        const v = Number(n.value.replace(',', '.').replace(/\s/g, ''))
        if (!(v > 0) || !Number.isFinite(v)) {
          status(t('err.badScale'), 'warn')
          return resolve(null)
        }
        resolve({ kind: 'ratio', n: v })
      }, t('cmd.apply')), 'rs-dialog')
      dlg.showModal()
      n.focus()
      n.select()
    })
  }

  /** New scale of an existing region (from its window). */
  async function changeRegionScale(id: string) {
    const r = store.scaleRegion(id)
    if (!r) return
    const m = store.regionMetresPerUnit(r)
    const base = metresPerUnitFromInsUnits(store.drawing(r.drawingId)?.insUnits)
    const ratio = m !== undefined ? Number((m / base).toPrecision(6)) : undefined
    const choice = await askRegionScale(t('dlg.regionScaleOf', { name: scaleRegionName(r) }), r.drawingId, ratio)
    if (!choice) return
    if (choice.kind === 'calibrate') return startOnRegion('calibrate', id)
    const n = await changeScale(t('dlg.scaleChange.region', { name: scaleRegionName(r) }), () =>
      store.setScaleRegionScale(id, choice.kind === 'notToScale' ? { notToScale: true } : { metresPerUnit: choice.n * base, source: 'manual' })
    )
    if (n !== undefined) status(t('status.regionScaleSet', { name: scaleRegionName(r), scale: regionScaleText(store, store.scaleRegion(id)!), n }))
  }

  /** Calibrate or check the scale of a region chosen in its window. */
  async function startOnRegion(tool: 'calibrate' | 'check-scale', regionId: string) {
    targetRegionNext(regionId)
    await tools.start(tool)
    // the tool takes the target as it starts; one that did not start must not leave it for a later run
    targetRegionNext(undefined)
  }

  const SOURCE_KEY: Record<string, MessageKey> = { calibration: 'det.src.calibration', manual: 'det.src.manual', viewport: 'scaleRegion.src.viewport' }

  /** Scale regions of the sheet: list, scale, rename, delete, show; new region; regions from viewports. */
  function scaleRegionsPopup() {
    const sh = sheet()
    if (!sh) return status(t('status.openFirst'), 'warn')
    const body = h('div', { class: 'sregions' })
    const title = h('b')
    const render = () => {
      const cur = sheet()
      if (!cur || cur.drawingId !== sh.drawingId || cur.layoutId !== sh.layoutId) return pop.close()
      title.textContent = t('scaleRegion.title', { sheet: sheetName(cur.layoutName) })
      const regions = store.scaleRegionsOf(cur.drawingId, cur.layoutId)
      const btn = (ic: IconName, label: string, run: () => void) => h('button', { type: 'button', class: 'iconbtn xs', 'aria-label': label, dataset: { tip: label }, onclick: run }, icon(ic, 'ico xs'))
      const vpIds = new Set((engine.viewports?.() ?? []).map(v => v.id))
      const rows = regions.map(r => {
        const n = store.linesInRegion(r).length
        const gone = !!r.viewportId && !vpIds.has(r.viewportId)
        const trust = regionScaleTrust(store.project, r)
        return h(
          'div',
          { class: 'srrow' + (r.notToScale ? ' nts' : '') },
          h('span', { class: 'srname' }, scaleRegionName(r)),
          h('span', { class: 'srscale' }, regionScaleText(store, r)),
          h(
            'span',
            { class: 'muted small' },
            t('scaleRegion.info', { source: t(SOURCE_KEY[r.source]), lines: t('scaleRegion.lines', { n }) }),
            // the source already says "manual": an entered scale only adds that it is not checked
            trust === 'notToScale'
              ? null
              : h(
                  'span',
                  // a checked region tells when and by what distance in its tooltip
                  { class: trust === 'unchecked' ? 'warntext' : undefined, dataset: trust === 'checked' ? { tip: trustText(trust, regionCheck(store.project, r)) } : {} },
                  ` · ${t(trust === 'manual' ? 'scale.trust.unchecked' : TRUST_SHORT[trust])}`
                ),
            gone ? t('scaleRegion.viewportGone') : null
          ),
          h(
            'span',
            { class: 'srbtns' },
            btn('zoomSelection', t('scaleRegion.show'), () => {
              const b = boxOf(r.polygon)
              if (b) engine.zoomToBox(b)
            }),
            r.notToScale
              ? null
              : btn('checkScale', t('cmd.checkScale'), () => {
                  pop.close()
                  void startOnRegion('check-scale', r.id)
                }),
            btn('scale', t('scaleRegion.setScale'), () => {
              pop.close()
              void changeRegionScale(r.id)
            }),
            // a viewport region follows its viewport: its frame is not edited by hand
            r.source === 'viewport' || store.readOnly
              ? null
              : btn('move', t('scaleRegion.editFrame'), () => {
                  pop.close()
                  void editRegionFrame(r.id)
                }),
            btn('rename', t('cmd.rename'), async () => {
              pop.close()
              const v = await askText(t('cmd.rename'), t('scaleRegion.name'), scaleRegionName(r))
              if (v !== null) store.renameScaleRegion(r.id, v)
            }),
            btn('trash', t('cmd.delete'), async () => {
              // the window closes before the list of changes is shown (Esc there must reach the dialog)
              const changed = await changeScale(t('dlg.scaleChange.removeRegion', { name: scaleRegionName(r) }), () => store.removeScaleRegion(r.id), () => pop.close())
              if (changed !== undefined) status(t('status.regionRemoved', { name: scaleRegionName(r), n: changed }), 'info', undoAction())
            })
          )
        )
      })
      const show = h('input', { type: 'checkbox', checked: overlay.showRegions })
      show.addEventListener('change', () => {
        overlay.showRegions = show.checked
        writeLs(SHOW_REGIONS_KEY, show.checked)
        overlay.redraw()
      })
      const hasVps = (engine.viewports?.().length ?? 0) > 0
      replace(
        body,
        regions.length ? h('div', { class: 'srlist' }, ...rows) : h('p', { class: 'muted small' }, t('scaleRegion.none')),
        h('p', { class: 'muted small' }, t('scaleRegion.tip')),
        h('label', { class: 'check-row' }, show, h('span', null, t('scaleRegion.showOnDrawing')))
      )
      replace(
        buttons,
        h('button', { type: 'button', class: 'btn', onclick: () => { pop.close(); void tools.start('scale-region') } }, t('cmd.scaleRegion')),
        hasVps ? h('button', { type: 'button', class: 'btn', onclick: () => void viewportRegionsCommand(() => pop.close()) }, t('cmd.viewportRegions')) : null,
        h('button', { type: 'button', class: 'btn primary', onclick: () => pop.close() }, t('cmd.close'))
      )
    }
    const buttons = h('div', { class: 'dlg-buttons' })
    const form = h('div', { class: 'gpop srpop' }, h('div', { class: 'gpop-head' }, title), body, buttons)
    const button = ribbonButton('drw.scaleRegions')
    const v = $('#view').getBoundingClientRect()
    const pop = openPopover(button ?? new DOMRect(v.left + 16, v.top + 16, 0, 0), form, { side: 'below', label: t('cmd.scaleRegions'), trigger: button })
    const unsub = store.subscribe(() => render())
    const prevClose = pop.close
    pop.close = () => {
      unsub()
      prevClose()
    }
    render()
  }

  function renderSheetStatus() {
    const sh = sheet()
    const dr = sh ? store.drawing(sh.drawingId) : undefined
    const viewing = dr && session.state.viewingRevisionId ? store.revisionsOf(dr).find(r => r.id === session.state.viewingRevisionId) : undefined
    const rev = dr ? (viewing ?? (store.revisionsOf(dr).length > 1 ? store.currentRevision(dr) : undefined)) : undefined
    const sDrawing = $('#sDrawing')
    sDrawing.textContent = dr ? `${drawingTitle(dr)}${rev ? ` · ${t('status.revision', { label: rev.label })}` : ''}` : ''
    sDrawing.title = dr?.name ?? ''
    const factor = sh && dr ? (dr.multiplier ?? 1) * (dr.sheetMultipliers?.[sh.layoutId] ?? 1) : 1
    const turn = sh ? (engine.viewRotation?.() ?? 0) : 0
    $('#sSheet').textContent = sh ? `${sheetName(sh.layoutName)}${factor !== 1 ? ` ×${fmt(factor, 4)}` : ''}${turn ? ` · ${turn}°` : ''}` : ''
    cursorScaleKey = ''
    renderCursorScale()
    const b = $('#sCheck')
    const d = sh && store.drawing(sh.drawingId)
    const st = sh && d ? sheetScaleStatus(store.project, sh.drawingId, sh.layoutId) : undefined
    b.hidden = !st || st.ok
    b.textContent = t('scale.notChecked')
    b.dataset.tip = st && d && !st.ok ? uncheckedTip(d, st) : ''
    syncScaleNotice(sh && d && st ? { sh, d, st } : undefined)
  }

  /** Key of the scale message in the engine's notification centre (about the sheet on screen). */
  let scaleNotice: string | undefined
  /**
   * The engine's notification centre (the bell on the drawing) keeps "scale not checked" while the sheet on
   * screen has measurements, or measuring was started on it. It goes when the scale is checked or another
   * sheet is shown. The actions to check or calibrate are passed along, but the built-in bell of mlightcad
   * (1.7.8, 1.8.2) does not draw them (only a centre of our own, `acapSetNotificationCenter`, would): the way to act is
   * the "Scale not checked" button of the status bar, and the message says what to do.
   */
  function syncScaleNotice(at: { sh: Sheet; d: DrawingRef; st: SheetScaleStatus } | undefined) {
    if (!engine.notify) return
    const key = at ? `scale|${at.sh.drawingId}|${at.sh.layoutId}` : undefined
    const measured =
      !!at && (scaleNudged.has(`${at.sh.drawingId}|${at.sh.layoutId}`) || store.project.lines.some(l => l.drawingId === at.sh.drawingId && l.layoutId === at.sh.layoutId && l.method !== 'manual' && store.group(l.groupId)?.kind !== 'count'))
    const want = at && !at.st.ok && measured ? key : undefined
    if (scaleNotice && scaleNotice !== want) engine.dismissNotification?.(scaleNotice)
    scaleNotice = want
    if (!want || !at) return
    engine.notify({
      key: want,
      kind: 'warning',
      title: t('scale.noticeTitle', { sheet: sheetName(at.sh.layoutName) }),
      message: uncheckedTip(at.d, at.st),
      actions: [
        { label: t('cmd.checkScale'), run: () => void tools.start('check-scale'), primary: true },
        { label: t('cmd.calibrate'), run: () => void tools.start('calibrate') }
      ]
    })
  }

  let lastCursor = 0
  function renderCursor() {
    const now = performance.now()
    if (now - lastCursor < 50) return
    lastCursor = now
    const c = session.state.cursor
    const sh = sheet()
    if (!c || !sh) return void ($('#sCoord').textContent = '')
    const m = metresPerUnitAt(c)
    $('#sCoord').textContent = t('status.cursor', { x: fmt(c.x * m, 3), y: fmt(c.y * m, 3) })
    renderCursorScale()
  }

  /** The scale a measurement would get under the cursor: of the scale region there, or of the sheet. */
  let cursorScaleKey = ''
  function renderCursorScale() {
    const el = $('#sScale')
    const sh = sheet()
    if (!sh) {
      cursorScaleKey = ''
      el.textContent = ''
      return
    }
    const c = session.state.cursor
    const region = c ? store.scaleFor(sh.drawingId, sh.layoutId, [c]).region : undefined
    const key = `${sh.drawingId}|${sh.layoutId}|${region?.id ?? ''}|${store.project.rev ?? 0}`
    if (key === cursorScaleKey) return
    cursorScaleKey = key
    const ins = store.drawing(sh.drawingId)?.insUnits
    el.textContent = region ? `${scaleRegionName(region)}: ${regionScaleText(store, region)}` : t('status.sheetScale', { scale: mpuText(store.metresPerUnit(sh.drawingId, sh.layoutId), ins) })
    el.classList.toggle('inregion', !!region)
    el.title = t('status.scaleTip')
  }

  async function renderStorage() {
    const u = await local.usage()
    if (u) $('#sStore').textContent = t('status.storage', { mb: fmt(u.usage / 1048576, 1) })
  }
  setInterval(() => void renderStorage(), 10000)
  onLocaleChange(() => void renderStorage())
  void renderStorage()

  renderSnapStatus()
  renderAll()
  status(t('app.ready'))
  if (loadError) {
    // the last project could not be read: say so and let the user choose (it is not overwritten)
    status(t('load.failed', { error: loadError }), 'error', undefined, 'storage')
    void projectsDialog()
    closeMenu()
    return
  }
  if (last?.repaired) status(t('load.repaired', last.repaired), 'warn')
  if (store.project.groups[0]) session.set({ activeGroupId: store.project.groups[0].id })
  await checkMissing()
  // reopen the drawing the user worked on last time
  const lastSheet = await local.getMeta<{ projectId: string; drawingId: string; layoutId?: string }>('lastSheet')
  // Not a user gesture: no permission prompt here; without access a banner offers "Allow access".
  // A failure here must never break the start of the app.
  if (lastSheet?.projectId === store.project.id && store.drawing(lastSheet.drawingId)) {
    try {
      await openDrawing(lastSheet.drawingId, lastSheet.layoutId, false)
    } catch (e) {
      console.error(e)
      status(t('status.openFailed', { name: store.drawing(lastSheet.drawingId)?.name ?? '', error: errorText(e) }), 'error', undefined, 'drawing')
    }
  }
  closeMenu()
}

// ------------------------------------------------------------------ static shell
// Static text is marked with data-i18n (textContent), data-i18n-tip (tooltip), data-i18n-ph (placeholder)
// and retranslated in place when the language changes.

function translateStatic(): void {
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach(el => (el.textContent = t(el.dataset.i18n as MessageKey)))
  document.querySelectorAll<HTMLElement>('[data-i18n-tip]').forEach(el => {
    el.dataset.tip = t(el.dataset.i18nTip as MessageKey)
    // a button with a visible label keeps it as its name
    if (!(el instanceof HTMLButtonElement && el.querySelector('[data-i18n]'))) el.setAttribute('aria-label', el.dataset.tip)
  })
  document.querySelectorAll<HTMLInputElement>('[data-i18n-ph]').forEach(el => (el.placeholder = t(el.dataset.i18nPh as MessageKey)))
}

const L = (key: MessageKey, cls?: string) => h('span', { class: cls, dataset: { i18n: key } })

/** Ribbon layout: groups of big buttons and stacks of up to three small buttons. */
type Ctl = string | { stack: (string | Node)[] } | { split: [string, string] } | Node
interface RGroup {
  title: MessageKey
  ctls: Ctl[]
}

function buildShell(cmds: Commands): HTMLElement {
  const ctl = (c: Ctl): Node => {
    if (typeof c === 'string') return cmds.button(c, 'big')
    if (c instanceof Node) return c
    if ('split' in c) return cmds.split(c.split[0], c.split[1], 'big')
    return h('div', { class: 'stack' }, ...c.stack.map(x => (typeof x === 'string' ? cmds.button(x, 'small') : x)))
  }
  const group = (g: RGroup) => ribbonGroup(cmds, g.title, g.ctls.map(ctl))
  const navigate: RGroup = { title: 'grp.navigation', ctls: [{ stack: ['nav.select', 'nav.pan', 'nav.window'] }, 'nav.fit', { stack: ['nav.zoomIn', 'nav.zoomOut', 'nav.zoomSel'] }, { stack: ['view.rotate'] }] }
  const layers: RGroup = { title: 'grp.layers', ctls: ['lay.panel', { stack: ['lay.showAll', 'lay.hideAll', 'lay.invert'] }, { stack: ['lay.hideClick', 'lay.isolateClick'] }] }
  const tabs: { id: string; label: MessageKey; groups: RGroup[] }[] = [
    {
      id: 'home',
      label: 'tab.home',
      groups: [
        { title: 'grp.drawing', ctls: ['drw.add', { stack: ['drw.newFolder', 'drw.missing', 'drw.rename'] }] },
        navigate,
        { title: 'grp.newGroup', ctls: ['grp.new.area', 'grp.new.length', 'grp.new.count', 'grp.new.volume'] },
        { title: 'grp.measure', ctls: ['ms.measure', 'ms.manual', 'ms.cutout', { stack: ['ms.byPoints', 'ms.byRect', 'ms.byObject'] }, { stack: [cmds.split('snap.toggle', 'snap.modes', 'small')] }] },
        { title: 'grp.layers', ctls: ['lay.panel', { stack: ['lay.showAll', 'lay.invert', 'lay.hideClick'] }] },
        { title: 'grp.edit', ctls: [{ stack: [cmds.split('ed.undo', 'ed.undoMenu', 'small'), cmds.split('ed.redo', 'ed.redoMenu', 'small'), 'ed.deleteLines'] }, { stack: ['ln.copy', 'ln.paste'] }] }
      ]
    },
    {
      id: 'drawings',
      label: 'tab.drawings',
      groups: [
        { title: 'grp.drawing', ctls: ['drw.add', 'drw.newFolder', { stack: ['drw.rename', 'drw.missing', 'view.fonts'] }] },
        { title: 'grp.scale', ctls: ['drw.calibrate', 'drw.checkScale', 'drw.scaleRegion', { stack: ['drw.scale', 'drw.scaleRegions', 'drw.viewportRegions'] }] },
        { title: 'pane.zones', ctls: ['drw.zones'] },
        { title: 'grp.multiplier', ctls: ['drw.multiplier'] },
        layers,
        navigate
      ]
    },
    {
      id: 'measure',
      label: 'tab.measure',
      groups: [
        { title: 'grp.newGroup', ctls: ['grp.new.area', 'grp.new.length', 'grp.new.count', 'grp.new.volume', { stack: ['grp.rename', 'grp.delete', 'grp.more'] }] },
        { title: 'grp.style', ctls: ['grp.color', 'grp.marker'] },
        { title: 'grp.measure', ctls: ['ms.measure', 'ms.manual', { stack: ['ms.byPoints', 'ms.byRect', 'ms.byObject'] }, { stack: ['ms.finish', 'ms.undoPoint'] }] },
        { title: 'grp.areas', ctls: ['ms.cutout', 'ms.room', { stack: ['ln.mergeAreas', 'ln.removeCutouts'] }, { stack: ['ms.roomGap', 'ms.overlaps'] }] },
        { title: 'grp.snap', ctls: ['snap.toggle', { stack: ['snap.modes', 'snap.ortho', 'snap.polar'] }, { stack: ['snap.polarStep'] }] },
        { title: 'grp.auto', ctls: ['ms.countSame', { stack: ['ms.countExact'] }] },
        { title: 'grp.lines', ctls: [{ stack: ['ln.move', 'ln.copy', 'ln.paste'] }, { stack: ['ed.deleteLines', 'nav.zoomSel', 'ln.more'] }] }
      ]
    },
    {
      id: 'view',
      label: 'tab.view',
      groups: [
        navigate,
        { title: 'grp.views', ctls: ['view.save', 'view.views'] },
        layers,
        { title: 'grp.display', ctls: ['view.background', 'view.monochrome', { stack: ['view.labels', 'view.labelNames', 'view.fonts'] }] },
        { title: 'grp.workArea', ctls: ['view.workArea', { stack: ['view.clearWorkArea'] }] },
        { title: 'grp.panels', ctls: [{ stack: ['view.left', 'view.bottom', 'view.details'] }, { stack: ['view.reset', 'view.ribbon'] }] }
      ]
    },
    {
      id: 'revisions',
      label: 'tab.revisions',
      groups: [
        { title: 'grp.revision', ctls: ['rev.new', 'rev.list', { stack: ['rev.back'] }] },
        { title: 'grp.compare', ctls: ['rev.changes', 'rev.overlay'] },
        { title: 'grp.check', ctls: ['rev.next', 'rev.accept', { stack: ['rev.acceptUntouched', 'rev.deleteInvalid', 'rev.restore'] }, 'rev.filter'] },
        { title: 'grp.lineStatus', ctls: ['ln.status', { stack: ['ln.statuses'] }] },
        { title: 'grp.release', ctls: ['rev.releases', 'rev.totals'] }
      ]
    },
    {
      id: 'project',
      label: 'tab.project',
      groups: [
        { title: 'grp.project', ctls: ['prj.projects', { stack: ['prj.new', 'prj.rename', 'prj.close'] }] },
        { title: 'grp.package', ctls: ['prj.importPackage', 'prj.exportPackage'] },
        { title: 'grp.exchange', ctls: ['prj.import', 'prj.export', { stack: ['prj.csv', 'prj.xlsx', 'prj.quantities'] }] },
        { title: 'grp.workbook', ctls: ['wb.panel', { stack: ['prj.variables', 'prj.boq'] }] },
        { title: 'grp.output', ctls: ['prj.print', 'chk.panel', { stack: ['app.errorLog'] }] },
        { title: 'grp.templates', ctls: ['tpl.manage', { stack: ['grp.importCsv'] }] },
        { title: 'grp.settings', ctls: ['app.settings'] },
        { title: 'grp.help', ctls: ['app.shortcuts', 'app.about', { stack: ['app.clearCache'] }] }
      ]
    }
  ]
  const lang = h('select', { id: 'lang', dataset: { i18nTip: 'app.language' } }, ...Object.entries(LOCALES).map(([code, l]) => h('option', { value: code }, l.name)))

  return h(
    'div',
    { class: 'shell' },
    h(
      'header',
      { id: 'topbar' },
      h('span', { class: 'logo', 'aria-hidden': 'true' }),
      h('b', { class: 'brand' }, 'QuantLibre'),
      h('div', { class: 'qat', role: 'toolbar', dataset: { i18nTip: 'qat.title' } }, cmds.button('app.file', 'small', 'cmd.file'), h('span', { class: 'qsep' }), cmds.split('ed.undo', 'ed.undoMenu', 'icon'), cmds.split('ed.redo', 'ed.redoMenu', 'icon'), cmds.button('prj.export', 'icon')),
      h('nav', { id: 'tabs', role: 'tablist' }, ...tabs.map(tb => h('button', { type: 'button', role: 'tab', dataset: { tab: tb.id } }, L(tb.label)))),
      h(
        'div',
        { id: 'modeSwitch', class: 'seg', role: 'group' },
        h('button', { type: 'button', class: 'active', 'aria-pressed': 'true', dataset: { mode: 'drawing', i18nTip: 'mode.drawing.tip' } }, icon('drawing', 'ico sm'), L('mode.drawing')),
        h('button', { type: 'button', 'aria-pressed': 'false', dataset: { mode: 'workbook', i18nTip: 'mode.workbook.tip' } }, icon('workbook', 'ico sm'), L('pane.workbook'))
      ),
      h('div', { class: 'doctitle' }, h('button', { id: 'projTitle', class: 'linklike', dataset: { i18nTip: 'cmd.renameProject.tip' } }), h('span', { id: 'docSep', class: 'muted', hidden: true }, '/'), h('span', { id: 'docTitle' })),
      h('span', { class: 'spacer' }),
      h('label', { class: 'langbox' }, icon('globe', 'ico sm'), lang),
      cmds.button('app.shortcuts', 'icon'),
      cmds.button('view.ribbon', 'icon')
    ),
    h('div', { id: 'ribbon', role: 'toolbar' }, ...tabs.map(tb => h('div', { class: 'panel', role: 'tabpanel', dataset: { tab: tb.id }, hidden: true }, ...tb.groups.map(group)))),
    h(
      'aside',
      { id: 'left' },
      h(
        'section',
        { id: 'drawPane' },
        h('h2', null, L('pane.drawings'), h('span', { class: 'row' }, cmds.button('drw.newFolder', 'icon'), cmds.button('drw.add', 'icon'))),
        h('div', { class: 'searchbox' }, icon('search', 'ico xs'), h('input', { id: 'filter', type: 'search', dataset: { i18nPh: 'pane.search' } })),
        h('div', { id: 'drawings', class: 'list tree' })
      ),
      h(
        'section',
        { id: 'groupPane' },
        h('h2', null, h('span', { class: 'row' }, L('pane.groups'), h('button', { id: 'groupFilterTag', type: 'button', class: 'ftag', hidden: true }, icon('filter', 'ico xs'))), h('span', { class: 'row' }, cmds.button('grp.newFolder', 'icon'), ...GROUP_KIND_LIST.map(k => cmds.button(`grp.new.${k}`, 'icon')))),
        h('div', { id: 'groups', class: 'list tree' })
      )
    ),
    h(
      'main',
      { id: 'view' },
      h('div', { id: 'cad' }),
      h('div', { id: 'viewEmpty' }, h('div', null, icon('drawing', 'ico xl'), h('b', { dataset: { i18n: 'view.emptyTitle' } }), h('p', { dataset: { i18n: 'view.emptyText' } }), h('div', { class: 'row center' }, h('button', { class: 'btn primary', dataset: { act: 'addDrawing' } }, icon('addDrawing', 'ico sm white'), L('cmd.addDrawing')), h('button', { class: 'btn', dataset: { act: 'openPackage' } }, L('pkg.cmd.import')), h('button', { class: 'btn', dataset: { act: 'openDemo', i18nTip: 'demo.open.tip' } }, L('demo.open'))))),
      h(
        'div',
        { id: 'viewTools', role: 'toolbar', hidden: true },
        cmds.button('nav.select', 'icon'),
        cmds.button('nav.pan', 'icon'),
        cmds.button('nav.window', 'icon'),
        h('span', { class: 'sep' }),
        cmds.button('nav.fit', 'icon'),
        cmds.button('nav.zoomIn', 'icon'),
        cmds.button('nav.zoomOut', 'icon'),
        cmds.button('view.rotate', 'icon'),
        h('span', { class: 'sep' }),
        cmds.button('ms.ruler', 'icon'),
        h('span', { class: 'sep' }),
        cmds.button('lay.panel', 'icon'),
        cmds.button('view.background', 'icon')
      ),
      h(
        'div',
        { id: 'layersPanel', hidden: true },
        h('div', { class: 'lp-head' }, icon('layers', 'ico sm'), h('b', { dataset: { i18n: 'layers.title' } }), h('span', { class: 'spacer' }), cmds.button('lay.panel', 'icon')),
        h('div', { class: 'searchbox' }, icon('search', 'ico xs'), h('input', { id: 'layerSearch', type: 'search', dataset: { i18nPh: 'layers.search' } })),
        h('div', { class: 'lp-tools' }, cmds.button('lay.showAll', 'small'), cmds.button('lay.hideAll', 'small'), cmds.button('lay.invert', 'small')),
        h('div', { id: 'layerList' }),
        h('div', { class: 'lp-foot' }, cmds.button('lay.hideClick', 'small'), cmds.button('lay.isolateClick', 'small'), h('span', { id: 'layerCount', class: 'muted' }))
      ),
      h('div', { id: 'roBanner', class: 'banner', hidden: true }),
      h('div', { id: 'xrefBanner', class: 'banner', hidden: true }),
      h('div', { id: 'missingBanner', class: 'banner', hidden: true }),
      h('div', { id: 'revBanner', class: 'banner', hidden: true }),
      h('div', { id: 'measureBar', hidden: true }),
      h('div', { id: 'hint', hidden: true }),
      h('div', { id: 'busy', hidden: true }),
      h('div', { id: 'dropHint', dataset: { i18n: 'view.drop' } })
    ),
    h('section', { id: 'wbView', hidden: true }),
    h(
      'section',
      { id: 'bottom' },
      h(
        'div',
        { id: 'bottomMain' },
        h(
          'div',
          { id: 'bottomTabs', role: 'tablist' },
          h('button', { class: 'active', dataset: { pane: 'lines' } }, L('pane.lines')),
          h('button', { dataset: { pane: 'zones' } }, L('pane.zones')),
          h('button', { dataset: { pane: 'checks' } }, L('pane.checks'), h('span', { id: 'checksBadge', class: 'badge', hidden: true })),
          h('span', { id: 'zoneFilterBar', class: 'zfbar' }),
          h('span', { class: 'spacer' }),
          h(
            'span',
            { id: 'linesTools', class: 'tabtools' },
            h('span', { id: 'linesCaption', class: 'muted' }),
            cmds.button('rev.filter', 'icon'),
            cmds.button('nav.zoomSel', 'icon'),
            cmds.button('ln.goto', 'icon'),
            cmds.button('ln.move', 'icon'),
            cmds.button('ed.deleteLines', 'icon'),
            cmds.button('prj.csv', 'icon')
          ),
          cmds.button('view.bottom', 'icon')
        ),
        h('div', { class: 'bpanel tablewrap', dataset: { pane: 'lines' } }, h('table', { id: 'lines' }, h('thead', { id: 'linesHead' }), h('tbody', { id: 'linesBody' }))),
        h('div', { class: 'bpanel', dataset: { pane: 'zones' }, hidden: true }, h('div', { id: 'zones' })),
        h('div', { class: 'bpanel', dataset: { pane: 'checks' }, hidden: true }, h('div', { id: 'checks' }))
      ),
      h('aside', { id: 'detailPane' }, h('h2', null, L('pane.details'), cmds.button('view.details', 'icon')), h('div', { id: 'details' }))
    ),
    h(
      'footer',
      { id: 'statusbar' },
      h('span', { id: 'sMsg' }),
      h('button', { id: 'sAct', type: 'button', class: 'sbtn act', hidden: true }),
      h('span', { id: 'sDrawing' }),
      h('span', { id: 'sSheet' }),
      h('span', { id: 'sScale' }),
      h('button', { id: 'sCheck', type: 'button', class: 'sbtn warnbtn', hidden: true }),
      h('button', { id: 'sLog', type: 'button', class: 'sbtn warnbtn', hidden: true, dataset: { i18nTip: 'cmd.errorLog.tip' } }),
      h('span', { id: 'sCoord' }),
      h('span', { class: 'spacer' }),
      h('button', { id: 'sFonts', type: 'button', class: 'sbtn', hidden: true, dataset: { i18nTip: 'fonts.cmd.tip' } }),
      h('button', { id: 'sSnap', type: 'button', class: 'sbtn', dataset: { i18nTip: 'cmd.snap.tip' } }),
      L('status.keys', 'muted'),
      h('span', { id: 'sStore' })
    ),
    h('input', { id: 'fileInput', type: 'file', accept: ACCEPT.join(','), multiple: true, hidden: true }),
    h('input', { id: 'projInput', type: 'file', accept: '.json', hidden: true }),
    h('input', { id: 'xrefInput', type: 'file', accept: XREF_ACCEPT.join(','), multiple: true, hidden: true })
  )
}
