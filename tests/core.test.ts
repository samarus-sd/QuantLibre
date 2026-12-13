import { describe, expect, it } from 'vitest'

import {
  bulgePolylineArea,
  bulgePolylineLength,
  isSelfIntersecting,
  polygonArea,
  polylineLength,
  tessellateBulgePolyline
} from '../src/core/geometry'
import { csvCell, projectFromJson, projectToJson, quantitiesCsv } from '../src/core/exchange'
import { emptyProject, ProjectStore } from '../src/core/project'
import { metresPerUnitFromInsUnits, roundUp, toProjectUnits } from '../src/core/units'
import { quantityOf } from '../src/app/quantity'
import { SCHEMA_VERSION } from '../src/core/model'

const sq = [
  { x: 0, y: 0 },
  { x: 1000, y: 0 },
  { x: 1000, y: 1000 },
  { x: 0, y: 1000 }
]

describe('geometry', () => {
  it('polygon area and perimeter', () => {
    expect(polygonArea(sq)).toBe(1e6)
    expect(polylineLength(sq, true)).toBe(4000)
    expect(polylineLength(sq, false)).toBe(3000)
  })

  it('half-circle bulge: length πr, area πr²/2', () => {
    // two vertices, bulge 1 = 180° arc each way → full circle of r = 1
    const v = [
      { x: -1, y: 0, bulge: 1 },
      { x: 1, y: 0, bulge: 1 }
    ]
    expect(bulgePolylineLength(v, true)).toBeCloseTo(2 * Math.PI, 10)
    expect(bulgePolylineArea(v)).toBeCloseTo(Math.PI, 10)
  })

  it('square with one rounded side (CCW, outward bulge)', () => {
    const v = [
      { x: 0, y: 0, bulge: 0 },
      { x: 2, y: 0, bulge: 1 }, // half circle r=1 to the right (outward of CCW square)
      { x: 2, y: 2, bulge: 0 },
      { x: 0, y: 2, bulge: 0 }
    ]
    expect(bulgePolylineArea(v)).toBeCloseTo(4 + Math.PI / 2, 10)
    expect(bulgePolylineLength(v, true)).toBeCloseTo(6 + Math.PI, 10)
  })

  it('tessellated arc lies on the circle', () => {
    const pts = tessellateBulgePolyline([{ x: -1, y: 0, bulge: 1 }, { x: 1, y: 0 }], false)
    for (const p of pts) expect(Math.hypot(p.x, p.y)).toBeCloseTo(1, 9)
    expect(pts.some(p => p.y < -0.5)).toBe(true) // positive bulge from (-1,0) to (1,0) goes CCW → through y<0
  })

  it('detects self-intersection', () => {
    expect(isSelfIntersecting(sq)).toBe(false)
    expect(isSelfIntersecting([sq[0], sq[2], sq[1], sq[3]])).toBe(true)
  })
})

describe('units and rounding', () => {
  it('converts by INSUNITS', () => {
    expect(metresPerUnitFromInsUnits(4)).toBe(0.001)
    expect(metresPerUnitFromInsUnits(6)).toBe(1)
    expect(toProjectUnits('area', 1e6, 0.001)).toBeCloseTo(1, 12)
    expect(toProjectUnits('length', 4000, 0.001)).toBeCloseTo(4, 12)
    expect(toProjectUnits('count', 3, 0.001)).toBe(3)
  })
  it('rounds up tolerant to float noise', () => {
    expect(roundUp(3.0000000001)).toBe(3)
    expect(roundUp(3.01)).toBe(4)
    expect(roundUp(0.2)).toBe(1)
  })
})

describe('project store', () => {
  function setup() {
    const st = new ProjectStore(emptyProject('t'))
    const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 10, insUnits: 4 })
    const g = st.addGroup('area')
    return { st, d, g }
  }

  it('adds lines with exact values and totals', () => {
    const { st, d, g } = setup()
    st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'M', layoutName: 'Model', method: 'points', points: sq, rawValue: 1e6 })
    st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'M', layoutName: 'Model', method: 'points', points: sq, rawValue: 5e5 })
    expect(st.total(g.id)).toBeCloseTo(1.5, 12)
  })

  it('undo / redo', () => {
    const { st, d, g } = setup()
    st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'M', layoutName: 'Model', method: 'points', points: sq, rawValue: 1e6 })
    expect(st.project.lines).toHaveLength(1)
    st.undo()
    expect(st.project.lines).toHaveLength(0)
    st.redo()
    expect(st.project.lines).toHaveLength(1)
    expect(st.project.history.at(-1)?.action).toMatch(/^Redo/)
  })

  it('calibration recomputes lines of the sheet only', () => {
    const { st, d, g } = setup()
    const l1 = st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'P1', layoutName: 'P1', method: 'points', points: sq, rawValue: 100 })
    st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'P2', layoutName: 'P2', method: 'points', points: sq, rawValue: 100 })
    st.setScale(d.id, 'P1', 0.1, 'calibration')
    const lines = st.project.lines
    expect(lines.find(l => l.id === l1.id)!.value).toBeCloseTo(1, 12) // 100 * 0.1²
    expect(lines.find(l => l.layoutId === 'P2')!.value).toBeCloseTo(100e-6, 12)
  })

  it('zones: lines inherit current zones, totals filter by zone', () => {
    const { st, d, g } = setup()
    const cat = st.project.zoneCategories[0]
    const z1 = st.addZone(cat.id, 'Этаж 1')
    st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'M', layoutName: 'M', method: 'points', points: sq, rawValue: 1e6 })
    const z2 = st.addZone(cat.id, 'Этаж 2')
    st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'M', layoutName: 'M', method: 'points', points: sq, rawValue: 2e6 })
    expect(st.total(g.id, { [cat.id]: [z1] })).toBeCloseTo(1, 12)
    expect(st.total(g.id, { [cat.id]: [z2] })).toBeCloseTo(2, 12)
    expect(st.total(g.id)).toBeCloseTo(3, 12)
  })

  it('duplicate protection by object path', () => {
    const { st, d } = setup()
    const g = st.addGroup('count')
    st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'M', layoutName: 'M', method: 'count', points: [{ x: 0, y: 0 }], rawValue: 1, objects: [{ path: ['A1', 'B2'], type: 'Line' }] })
    expect(st.findLineWithObject(g.id, ['A1', 'B2'])).toBeTruthy()
    expect(st.findLineWithObject(g.id, ['A1'])).toBeUndefined()
  })

  it('an object measured a part at a time: only the same part is a duplicate', () => {
    const { st, d } = setup()
    const g = st.addGroup('area')
    const left = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]
    const right = [{ x: 20, y: 0 }, { x: 24, y: 0 }, { x: 24, y: 4 }, { x: 20, y: 4 }]
    st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'M', layoutName: 'M', method: 'object', points: left, rawValue: 100, objects: [{ path: ['H1'], type: 'Hatch' }] })
    expect(st.findLineWithObject(g.id, ['H1'], left.map(p => ({ x: p.x + 1e-9, y: p.y })))).toBeTruthy()
    expect(st.findLineWithObject(g.id, ['H1'], right)).toBeUndefined()
    expect(st.findLineWithObject(g.id, ['H1'])).toBeTruthy()
  })
})

describe('exchange', () => {
  it('JSON round trip', () => {
    const st = new ProjectStore(emptyProject('round'))
    const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 1 })
    const g = st.addGroup('length')
    st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'M', layoutName: 'Model', method: 'points', points: sq, rawValue: 3000 })
    const back = projectFromJson(projectToJson(st.project))
    expect(back.lines[0].value).toBeCloseTo(st.project.lines[0].value, 12)
    expect(back.groups[0].name).toBe(g.name)
  })

  it('rejects malformed and hostile input', () => {
    expect(() => projectFromJson('not json')).toThrow()
    expect(() => projectFromJson('{"format":"other"}')).toThrow()
    const p = JSON.parse(projectToJson(emptyProject('x')))
    p.groups = [{ id: 'g', name: 'n', kind: 'area', color: 'red;background:url(x)', createdAt: '' }]
    expect(() => projectFromJson(JSON.stringify(p))).toThrow(/rrggbb/)
    p.groups = [{ id: 'g', name: 'n', kind: 'evil', color: '#000000', createdAt: '' }]
    expect(() => projectFromJson(JSON.stringify(p))).toThrow()
  })

  it('drops lines pointing to unknown groups', () => {
    const p = JSON.parse(projectToJson(emptyProject('x')))
    p.lines = [{ id: 'l', groupId: 'nope', drawingId: 'nope', layoutId: 'M', layoutName: 'M', method: 'points', points: [], value: 1, rawValue: 1, zones: {}, createdAt: '' }]
    expect(projectFromJson(JSON.stringify(p)).lines).toHaveLength(0)
  })

  it('CSV neutralises formulas', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`)
    expect(csvCell('+1')).toBe("'+1")
    expect(csvCell(-5)).toBe('-5')
    expect(csvCell('a;b')).toBe('"a;b"')
  })

  it('CSV contains totals with exact and rounded values', () => {
    const st = new ProjectStore(emptyProject('csv'))
    const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 1, insUnits: 4 })
    const g = st.addGroup('area', 'Полы')
    st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'M', layoutName: 'Model', method: 'points', points: sq, rawValue: 1.2e6 })
    const csv = quantitiesCsv(st.project)
    expect(csv).toContain('Полы;Area;Total')
    expect(csv).toContain(';1.2;2;m²')
  })
})

describe('object quantities', () => {
  it('circle', () => {
    const q = quantityOf({ kind: 'circle', center: { x: 0, y: 0 }, radius: 2 })
    expect(q.area).toBeCloseTo(4 * Math.PI, 12)
    expect(q.length).toBeCloseTo(4 * Math.PI, 12)
  })
  it('open polyline has no area; closed by coincident endpoints has', () => {
    expect(quantityOf({ kind: 'curve', vertices: sq, closed: false }).area).toBeUndefined()
    const q = quantityOf({ kind: 'curve', vertices: [...sq, sq[0]], closed: false })
    expect(q.area).toBe(1e6)
    expect(q.length).toBe(4000)
  })
  it('arc length', () => {
    expect(quantityOf({ kind: 'arc', center: { x: 0, y: 0 }, radius: 1, start: 0, end: Math.PI / 2 }).length).toBeCloseTo(Math.PI / 2, 12)
  })
})

describe('only the current project file version is read', () => {
  it('refuses a file of an older schema and of another format', () => {
    const raw = JSON.parse(projectToJson(emptyProject('old')))
    expect(() => projectFromJson(JSON.stringify({ ...raw, schema: SCHEMA_VERSION - 1 }))).toThrow(/schema/)
    expect(() => projectFromJson(JSON.stringify({ ...raw, format: 'qslibre-project' }))).toThrow()
    expect(() => projectFromJson(JSON.stringify({ ...raw, format: undefined }))).toThrow()
    expect(projectFromJson(JSON.stringify(raw)).name).toBe('old')
  })
})
