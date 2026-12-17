// Icon set after the QS mockups: 24×24 line icons (shapes after Lucide, ISC licence),
// stroke with the brand gradient #2563EB → #5B48D9 → #8B3FB5, light "glass" fill on closed shapes.
// Built with createElementNS — no innerHTML.
import { markerSvgPath } from '../app/markers'
import type { MarkerShape } from '../core/model'

const NS = 'http://www.w3.org/2000/svg'

type Shape = [tag: string, attrs: Record<string, string | number>]

const P = (d: string): Shape => ['path', { d }]
const R = (x: number, y: number, w: number, h: number, rx = 1, extra: Record<string, string | number> = {}): Shape => [
  'rect',
  { x, y, width: w, height: h, rx, ...extra }
]
const C = (cx: number, cy: number, r: number, extra: Record<string, string | number> = {}): Shape => ['circle', { cx, cy, r, ...extra }]
const FILL = { fill: 'url(#ql-glass)' }

const ICONS: Record<string, Shape[]> = {
  // navigation
  pan: [P('M5 9 2 12l3 3'), P('M9 5l3-3 3 3'), P('M15 19l-3 3-3-3'), P('M19 9l3 3-3 3'), P('M2 12h20'), P('M12 2v20')],
  window: [R(3, 3, 18, 18, 2, { 'stroke-dasharray': '3 3' })],
  extents: [P('M8 3H5a2 2 0 0 0-2 2v3'), P('M21 8V5a2 2 0 0 0-2-2h-3'), P('M3 16v3a2 2 0 0 0 2 2h3'), P('M16 21h3a2 2 0 0 0 2-2v-3'), R(8, 8, 8, 8, 1, FILL)],
  zoomIn: [C(11, 11, 7, FILL), P('m21 21-4.3-4.3'), P('M11 8v6'), P('M8 11h6')],
  zoomOut: [C(11, 11, 7, FILL), P('m21 21-4.3-4.3'), P('M8 11h6')],
  // measure
  measure: [
    P('M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.7 8.7a2.4 2.4 0 0 1 0-3.4l2.6-2.6a2.4 2.4 0 0 1 3.4 0Z'),
    P('m14.5 12.5 2-2'),
    P('m11.5 9.5 2-2'),
    P('m8.5 6.5 2-2'),
    P('m17.5 15.5 2-2')
  ],
  area: [P('M12 3 21 9.5 17.5 20h-11L3 9.5Z'), ['path', { d: 'M12 3 21 9.5 17.5 20h-11L3 9.5Z', ...FILL, stroke: 'none' }], C(12, 3, 1.4, { fill: '#fff' }), C(21, 9.5, 1.4, { fill: '#fff' }), C(17.5, 20, 1.4, { fill: '#fff' }), C(6.5, 20, 1.4, { fill: '#fff' }), C(3, 9.5, 1.4, { fill: '#fff' })],
  length: [P('M5 19 19 5'), C(5, 19, 1.8, { fill: '#fff' }), C(19, 5, 1.8, { fill: '#fff' })],
  count: [P('M4 9h16'), P('M4 15h16'), P('M10 3 8 21'), P('M16 3l-2 18')],
  // a value typed by hand: an input box with a pencil
  manual: [R(2, 8, 13, 10, 2, FILL), P('M5.5 13h3'), P('M19.6 3.4a1.9 1.9 0 0 1 2.7 2.7L13 15.4l-3.5.9.9-3.5Z')],
  calibrate: [P('M3 15v5'), P('M21 15v5'), P('M3 17.5h18'), P('M12 3v9'), P('m9 9 3 3 3-3')],
  checkScale: [P('M3 15v5'), P('M21 15v5'), P('M3 17.5h18'), P('m7.5 7.5 3 3 6-6.5')],
  warning: [P('M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z'), P('M12 9v4'), P('M12 17h.01')],
  blocks: [R(3, 3, 7, 7, 1, FILL), R(14, 3, 7, 7, 1), R(14, 14, 7, 7, 1, FILL), R(3, 14, 7, 7, 1)],
  scaleRegion: [R(3, 3, 18, 18, 2, { 'stroke-dasharray': '3 2.5' }), P('M7 14h10'), P('M7 12v4'), P('M17 12v4'), P('M12 12.5v3')],
  viewportRegions: [R(2, 4, 20, 16, 2), R(5, 7, 8, 10, 1, FILL), R(15, 7, 4, 5, 1, FILL)],
  scale: [P('M21 4h-7'), P('M10 4H3'), P('M21 12h-9'), P('M8 12H3'), P('M21 20h-5'), P('M12 20H3'), P('M14 2v4'), P('M8 10v4'), P('M16 18v4')],
  zones: [R(3, 3, 7, 7, 1, FILL), R(14, 14, 7, 7, 1, FILL), P('M10 6.5h4.5V14')],
  // drawings
  drawing: [P('M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z'), ['path', { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z', ...FILL, stroke: 'none' }], P('M14 2v4a2 2 0 0 0 2 2h4'), P('M8 18l3-4 2 2 3-4')],
  addDrawing: [P('M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z'), P('M14 2v4a2 2 0 0 0 2 2h4'), P('M12 12v6'), P('M9 15h6')],
  sheet: [R(3, 5, 18, 14, 1.5), P('M14 15h4')],
  model: [P('M21 8a2 2 0 0 0-1-1.7l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.7l7 4a2 2 0 0 0 2 0l7-4a2 2 0 0 0 1-1.7Z'), P('m3.3 7 8.7 5 8.7-5'), P('M12 22V12')],
  layers: [P('M12.8 2.2a2 2 0 0 0-1.6 0L2.6 6.1a1 1 0 0 0 0 1.8l8.6 3.9a2 2 0 0 0 1.6 0l8.6-3.9a1 1 0 0 0 0-1.8Z'), P('m22 17.6-9.2 4.2a2 2 0 0 1-1.6 0L2 17.6'), P('m22 12.6-9.2 4.2a2 2 0 0 1-1.6 0L2 12.6')],
  // files and project
  import: [P('M12 15V3'), P('m7 8 5-5 5 5'), P('M5 21h14')],
  export: [P('M12 3v12'), P('m7 10 5 5 5-5'), P('M5 21h14')],
  save: [P('M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z'), P('M17 21v-8H7v8'), P('M7 3v5h8')],
  report: [P('M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z'), P('M14 2v4a2 2 0 0 0 2 2h4'), P('M8 13h8'), P('M8 17h8'), P('M8 9h2')],
  folder: [P('M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z')],
  newProject: [P('M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z'), P('M12 10v6'), P('M9 13h6')],
  rename: [P('M12 20h9'), P('M16.4 3.6a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z')],
  // edit
  undo: [P('M3 7v6h6'), P('M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13')],
  redo: [P('M21 7v6h-6'), P('M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3L21 13')],
  deleteLine: [P('M3 6h18'), P('M8 12h8'), P('M10 18h4'), P('m17 15 4 4'), P('m21 15-4 4')],
  trash: [P('M3 6h18'), P('M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6'), P('M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2')],
  // interface
  search: [C(11, 11, 7), P('m21 21-4.3-4.3')],
  plus: [P('M5 12h14'), P('M12 5v14')],
  minus: [P('M5 12h14')],
  close: [P('M18 6 6 18'), P('m6 6 12 12')],
  check: [P('M20 6 9 17l-5-5')],
  chevronRight: [P('m9 18 6-6-6-6')],
  chevronDown: [P('m6 9 6 6 6-6')],
  globe: [C(12, 12, 10), P('M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20'), P('M2 12h20')],
  info: [C(12, 12, 10), P('M12 16v-4'), P('M12 8h.01')],
  pointer: [P('m3 3 7 17 2.5-7.4L20 10Z')],
  folderLink: [P('M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z'), ['path', { d: 'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z', fill: 'url(#ql-glass)', stroke: 'none' }], P('M10 14.5a2 2 0 0 1 0-2.8l1-1a2 2 0 0 1 2.8 2.8l-.5.5'), P('M14 12.5a2 2 0 0 1 0 2.8l-1 1a2 2 0 0 1-2.8-2.8l.5-.5')],
  refresh: [P('M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8'), P('M21 3v5h-5'), P('M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16'), P('M8 16H3v5')],
  magnet: [P('m6 15-4-4 6.75-6.77a7.79 7.79 0 0 1 11 11L13 22l-4-4 6.39-6.36a2.14 2.14 0 0 0-3-3L6 15'), P('m5 8 4 4'), P('m12 15 4 4')],
  contrast: [C(12, 12, 9), ['path', { d: 'M12 3a9 9 0 0 1 0 18Z', fill: 'url(#ql-grad)' }]],
  // layers and view
  eye: [P('M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z'), C(12, 12, 3, FILL)],
  eyeOff: [P('M10.7 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-2.2 3.1'), P('M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6'), P('M9.9 9.9a3 3 0 0 0 4.2 4.2'), P('m2 2 20 20')],
  invert: [P('M7 3v18'), P('m3 7 4-4 4 4'), P('M17 21V3'), P('m21 17-4 4-4-4')],
  layerOff: [P('M12.8 2.2a2 2 0 0 0-1.6 0L2.6 6.1a1 1 0 0 0 0 1.8l8.6 3.9a2 2 0 0 0 1.6 0l8.6-3.9a1 1 0 0 0 0-1.8Z'), P('m22 12.6-9.2 4.2a2 2 0 0 1-1.6 0L2 12.6'), P('m15 16 6 6'), P('m21 16-6 6')],
  layerIsolate: [P('M12.8 2.2a2 2 0 0 0-1.6 0L2.6 6.1a1 1 0 0 0 0 1.8l8.6 3.9a2 2 0 0 0 1.6 0l8.6-3.9a1 1 0 0 0 0-1.8Z', ), ['path', { d: 'M12.8 2.2a2 2 0 0 0-1.6 0L2.6 6.1a1 1 0 0 0 0 1.8l8.6 3.9a2 2 0 0 0 1.6 0l8.6-3.9a1 1 0 0 0 0-1.8Z', ...FILL, stroke: 'none' }], P('m22 12.6-9.2 4.2a2 2 0 0 1-1.6 0L2 12.6'), P('m22 17.6-9.2 4.2a2 2 0 0 1-1.6 0L2 17.6', ), C(19, 4, 2.5, { fill: '#fff' })],
  folderPlus: [P('M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z'), P('M12 10v6'), P('M9 13h6')],
  folderOpen: [P('m6 14 1.5-2.9A2 2 0 0 1 9.2 10H20a2 2 0 0 1 1.9 2.5l-1.5 6a2 2 0 0 1-2 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.7.9l.8 1.2a2 2 0 0 0 1.7.9H18a2 2 0 0 1 2 2v2')],
  panelLeft: [R(3, 3, 18, 18, 2), P('M9 3v18'), ['path', { d: 'M4 4h5v16H4Z', ...FILL, stroke: 'none' }]],
  panelBottom: [R(3, 3, 18, 18, 2), P('M3 15h18'), ['path', { d: 'M4 15h16v5H4Z', ...FILL, stroke: 'none' }]],
  panelRight: [R(3, 3, 18, 18, 2), P('M15 3v18'), ['path', { d: 'M15 4h5v16h-5Z', ...FILL, stroke: 'none' }]],
  layoutReset: [R(3, 3, 18, 18, 2), P('M9 3v18'), P('M9 15h12')],
  chevronUp: [P('m18 15-6-6-6 6')],
  chevronsUp: [P('m17 11-5-5-5 5'), P('m17 18-5-5-5 5')],
  chevronsDown: [P('m7 6 5 5 5-5'), P('m7 13 5 5 5-5')],
  menu: [P('M4 6h16'), P('M4 12h16'), P('M4 18h16')],
  properties: [P('M3 5h18'), P('M3 12h18'), P('M3 19h12'), C(19, 19, 2, FILL)],
  zoomSelection: [P('M8 3H5a2 2 0 0 0-2 2v3'), P('M21 8V5a2 2 0 0 0-2-2h-3'), P('M3 16v3a2 2 0 0 0 2 2h3'), P('M16 21h3a2 2 0 0 0 2-2v-3'), C(12, 12, 3.5, FILL)],
  keyboard: [R(2, 6, 20, 12, 2), P('M6 10h.01'), P('M10 10h.01'), P('M14 10h.01'), P('M18 10h.01'), P('M7 14h10')],
  move: [P('M5 12h14'), P('m13 6 6 6-6 6'), P('M5 5v14')],
  marker: [P('M12 3 21 19H3Z'), ['path', { d: 'M12 3 21 19H3Z', ...FILL, stroke: 'none' }]],
  type: [P('M4 7V4h16v3'), P('M9 20h6'), P('M12 4v16')],
  lock: [['rect', { x: '5', y: '11', width: '14', height: '10', rx: '2' }], P('M8 11V7a4 4 0 0 1 8 0v4')],
  filter: [P('M3 4h18l-7 8.5V19l-4 2v-8.5Z'), ['path', { d: 'M3 4h18l-7 8.5V19l-4 2v-8.5Z', ...FILL, stroke: 'none' }]],
  bookmark: [P('m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2Z'), ['path', { d: 'm19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2Z', ...FILL, stroke: 'none' }]],
  palette: [C(13.5, 6.5, 1.2, { fill: '#fff' }), C(17.5, 10.5, 1.2, { fill: '#fff' }), C(8.5, 7.5, 1.2, { fill: '#fff' }), C(6.5, 12.5, 1.2, { fill: '#fff' }), P('M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.9 0 1.7-.8 1.7-1.7 0-.4-.2-.8-.4-1.1-.3-.3-.4-.7-.4-1.1a1.6 1.6 0 0 1 1.6-1.7h2c3.1 0 5.6-2.5 5.6-5.6C22 6 17.5 2 12 2Z')],
  rotate: [P('M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8'), P('M21 3v5h-5')],
  multiplier: [R(8, 8, 13, 13, 2, FILL), P('M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2'), P('m12 12 5 5'), P('m17 12-5 5')],
  // Σ struck through: not counted in the totals
  excluded: [P('M17 7V5H7l5 7-5 7h10v-2'), P('m4 4 16 16')],
  hash: [P('M4 9h16'), P('M4 15h16'), P('M10 3 8 21'), P('m16 3-2 18')],
  settings: [P('M20 7h-9'), P('M14 17H5'), C(17, 17, 3, FILL), C(7, 7, 3, FILL)],
  // object snap modes (shapes of the snap markers on the drawing)
  snapEnd: [R(5, 5, 14, 14, 0)],
  snapMid: [P('M12 4 20 19H4Z')],
  snapCenter: [C(12, 12, 7)],
  snapQuadrant: [P('M12 4l8 8-8 8-8-8Z')],
  snapIntersection: [P('m5 5 14 14'), P('M19 5 5 19')],
  snapPerpendicular: [P('M5 19h14'), P('M12 19V5'), P('M12 15h4v4')],
  snapNearest: [P('M5 5h14L5 19h14Z')],
  snapTangent: [C(12, 14, 6, FILL), P('M3 8h18')],
  // stage B: volume, cut-out, copy / paste, templates, overlaps, working area, monochrome, ortho, polar, room
  volume: [P('M12 2 21 7v10l-9 5-9-5V7Z'), ['path', { d: 'M12 2 21 7 12 12 3 7Z', ...FILL }], P('M12 12v10')],
  cutout: [R(3, 3, 18, 18, 2, FILL), R(8, 8, 8, 8, 1, { fill: '#fff', 'stroke-dasharray': '2 2' })],
  copy: [R(8, 8, 13, 13, 2, FILL), P('M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2')],
  paste: [R(5, 4, 14, 18, 2, FILL), R(9, 2, 6, 4, 1, { fill: '#fff' }), P('M9 12h6'), P('M9 16h4')],
  template: [R(3, 3, 18, 18, 2), R(3, 3, 18, 5, 2, FILL), P('M9 8v13'), P('M14 13h4'), P('M14 17h4')],
  overlap: [R(3, 3, 12, 12, 1), R(9, 9, 12, 12, 1), R(9, 9, 6, 6, 0, FILL)],
  workArea: [R(4, 4, 16, 16, 1, { 'stroke-dasharray': '3 2' }), R(8, 8, 8, 8, 1, FILL)],
  monochrome: [C(12, 12, 9), ['path', { d: 'M12 3a9 9 0 0 0 0 18Z', fill: 'currentColor' }]],
  ortho: [P('M5 4v15h15'), P('M5 15h4v4')],
  polar: [P('M4 20h16'), P('M4 20 17 7'), P('M10 20a6 6 0 0 0-1.8-4.2')],
  room: [P('M3 21V5l9-3 9 3v16Z'), R(7, 9, 10, 9, 1, FILL), C(12, 13.5, 1.5, { fill: '#fff' })],
  rectangle: [R(4, 6, 16, 12, 1, FILL), C(4, 6, 1.6, { fill: '#fff' }), C(20, 18, 1.6, { fill: '#fff' })],
  merge: [['path', { d: 'M3 4h10v5h8v11H11v-5H3Z', ...FILL }], P('M13 9v6H3'), P('M11 15v-6h10')],
  // tape measure: the case with its reel and the tape pulled out to the hook
  tape: [R(3, 6, 12, 12, 3, FILL), C(9, 12, 2.5), P('M15 15h6v-2.5')],
  more: [C(5, 12, 1), C(12, 12, 1), C(19, 12, 1)],
  tag: [P('M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9Z'), C(7.5, 7.5, 1.5, { fill: '#fff' })],
  // workbook: a sheet of rows with a sum column
  workbook: [R(3, 3, 18, 18, 2), R(3, 3, 18, 4.5, 2, FILL), P('M3 12h18'), P('M3 16.5h18'), P('M15 7.5V21')],
  // spreadsheet file
  xlsx: [P('M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z'), P('M14 2v4a2 2 0 0 0 2 2h4'), R(7, 11, 10, 7, 1, FILL), P('M7 14.5h10'), P('M12 11v7')],
  formula: [P('M16 4h-3.5a2.5 2.5 0 0 0-2.5 2.2L8.6 18a2.5 2.5 0 0 1-2.5 2H5'), P('M7 10h7'), P('m15 13 5 6'), P('m20 13-5 6')],
  variable: [P('M8 4C5.5 4 5 6 5 8s-1 4-2 4c1 0 2 2 2 4s.5 4 3 4'), P('M16 4c2.5 0 3 2 3 4s1 4 2 4c-1 0-2 2-2 4s-.5 4-3 4'), P('m10 9 4 6'), P('m14 9-4 6')],
  indent: [P('M21 6H11'), P('M21 12H11'), P('M21 18H11'), P('m3 8 4 4-4 4')],
  outdent: [P('M21 6H11'), P('M21 12H11'), P('M21 18H11'), P('M7 8 3 12l4 4')],
  rowAdd: [R(3, 4, 18, 6, 1.5, FILL), P('M3 16h9'), P('M18 13v6'), P('M15 16h6')],
  rowChild: [R(3, 3, 18, 6, 1.5, FILL), P('M7 9v6a2 2 0 0 0 2 2h4'), P('M18 14v6'), P('M15 17h6')],
  arrowUp: [P('m6 11 6-6 6 6'), P('M12 5v14')],
  arrowDown: [P('m6 13 6 6 6-6'), P('M12 19V5')],
  swap: [P('m16 3 4 4-4 4'), P('M20 7H4'), P('m8 21-4-4 4-4'), P('M4 17h16')],
  printer: [P('M6 9V2h12v7'), R(2, 9, 20, 9, 2, FILL), R(6, 14, 12, 8, 1, { fill: '#fff' }), C(18, 12.5, 0.6)],
  checklist: [P('m3 6 2 2 3.5-3.5'), P('m3 13 2 2 3.5-3.5'), P('M12 6.5h9'), P('M12 13.5h9'), P('M12 20h9'), C(5.5, 20, 1.5)],
  log: [R(4, 3, 16, 18, 2, FILL), P('M8 8h8'), P('M8 12h8'), P('M8 16h5')],
  link: [P('M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7'), P('M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7')],
  snapInsertion: [R(4, 4, 8, 8, 0), R(12, 12, 8, 8, 0)]
}

export type IconName = keyof typeof ICONS

/** Shared gradient definitions; inserted once into the document. */
export function installIconDefs(): void {
  if (document.getElementById('ql-icon-defs')) return
  const svg = document.createElementNS(NS, 'svg')
  svg.id = 'ql-icon-defs'
  svg.setAttribute('width', '0')
  svg.setAttribute('height', '0')
  svg.setAttribute('aria-hidden', 'true')
  svg.style.position = 'absolute'
  const defs = document.createElementNS(NS, 'defs')
  const grad = (id: string, opacity: number) => {
    const g = document.createElementNS(NS, 'linearGradient')
    g.id = id
    for (const [k, v] of Object.entries({ x1: '2', y1: '2', x2: '22', y2: '22', gradientUnits: 'userSpaceOnUse' })) g.setAttribute(k, v)
    for (const [offset, color] of [
      ['0', '#2563EB'],
      ['0.55', '#5B48D9'],
      ['1', '#8B3FB5']
    ]) {
      const s = document.createElementNS(NS, 'stop')
      s.setAttribute('offset', offset)
      s.setAttribute('stop-color', color)
      s.setAttribute('stop-opacity', String(opacity))
      g.append(s)
    }
    return g
  }
  defs.append(grad('ql-grad', 1), grad('ql-glass', 0.14))
  svg.append(defs)
  document.body.prepend(svg)
}

/** Count marker as a small solid icon in the group colour (shared geometry with the overlay). */
export function markerIcon(shape: MarkerShape, color: string, cls = 'ico sm'): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('class', cls + ' marker-ico')
  svg.setAttribute('aria-hidden', 'true')
  const m = markerSvgPath(shape)
  const p = document.createElementNS(NS, 'path')
  p.setAttribute('d', m.d)
  if (m.stroke) {
    p.setAttribute('fill', 'none')
    p.setAttribute('stroke', color)
    p.setAttribute('stroke-width', '4')
    p.setAttribute('stroke-linecap', 'round')
  } else {
    p.setAttribute('fill', color)
    p.setAttribute('stroke', 'rgba(0,0,0,.25)')
    p.setAttribute('stroke-width', '1')
  }
  svg.append(p)
  return svg
}

export function icon(name: IconName, cls = 'ico'): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('class', cls)
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'url(#ql-grad)')
  svg.setAttribute('stroke-width', '1.8')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  for (const [tag, attrs] of ICONS[name] ?? []) {
    const el = document.createElementNS(NS, tag)
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v))
    svg.append(el)
  }
  return svg
}
