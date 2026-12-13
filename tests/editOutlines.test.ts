import { describe, expect, it } from 'vitest'

import { handleAtRings, lineRings } from '../src/app/edit'
import type { Pt } from '../src/core/model'
import { emptyProject, LockedError, ProjectStore } from '../src/core/project'
import { t } from '../src/i18n'

const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 }
]

/** A millimetre drawing (0.001 m per unit) with a 10 m × 10 m area. */
function setup() {
  const st = new ProjectStore(emptyProject('t'))
  const d = st.addDrawing({ name: 'a.dwg', fileId: 'f1', size: 1, insUnits: 4 })
  const g = st.addGroup('area', 'Floor')
  const len = st.addGroup('length', 'Wall')
  const on = { drawingId: d.id, layoutId: 'M', layoutName: 'Model' }
  const l = st.addLine({ groupId: g.id, ...on, method: 'points', points: rect(0, 0, 10000, 10000), rawValue: 1e8 })
  return { st, d, g, len, on, l }
}
const line = (st: ProjectStore, id: string) => st.project.lines.find(x => x.id === id)!

describe('editing a cut-out by its points', () => {
  it('moves a corner of a cut-out: the value is the outline less the new cut-out, one undo step', () => {
    const { st, l } = setup()
    st.cutAreas([l.id], rect(1000, 1000, 3000, 3000))
    expect(line(st, l.id).value).toBeCloseTo(96, 9)
    const steps = st.undoLabels().length
    const r = st.editLineCutout(l.id, 0, rect(1000, 1000, 4000, 3000))
    expect('line' in r).toBe(true)
    expect(line(st, l.id).value).toBeCloseTo(94, 9)
    expect(line(st, l.id).cutArea).toBeCloseTo(6e6, 3)
    expect(line(st, l.id).points).toEqual(rect(0, 0, 10000, 10000))
    expect(st.undoLabels().length).toBe(steps + 1)
    st.undo()
    expect(line(st, l.id).value).toBeCloseTo(96, 9)
  })

  it('keeps the exact outline area of an object (an outline with arcs is more than its polygon)', () => {
    const { st, g, on } = setup()
    // the polygon is 100 m², the object's own area 101 m²
    const o = st.addLine({ groupId: g.id, ...on, method: 'object', points: rect(0, 0, 10000, 10000), rawValue: 1.01e8, objects: [{ path: ['A'], type: 'Polyline' }] })
    st.cutAreas([o.id], rect(1000, 1000, 2000, 2000))
    expect(line(st, o.id).value).toBeCloseTo(100, 9)
    st.editLineCutout(o.id, 0, rect(1000, 1000, 3000, 2000))
    expect(line(st, o.id).value).toBeCloseTo(99, 9)
    expect(line(st, o.id).method).toBe('object')
  })

  it('refuses a cut-out that would leave the area in pieces or take all of it', () => {
    const { st, l } = setup()
    st.cutAreas([l.id], rect(1000, 1000, 3000, 3000))
    expect(st.editLineCutout(l.id, 0, rect(4000, -1000, 6000, 11000))).toEqual({ refused: 'split' })
    expect(st.editLineCutout(l.id, 0, rect(-1, -1, 10001, 10001))).toEqual({ refused: 'empty' })
    expect(st.editLineCutout(l.id, 0, [{ x: 0, y: 0 }, { x: 1, y: 1 }])).toEqual({ refused: 'degenerate' })
    expect(st.editLineCutout(l.id, 5, rect(1, 1, 2, 2))).toEqual({ refused: 'bad' })
    expect(line(st, l.id).value).toBeCloseTo(96, 9)
  })

  it('takes one cut-out back, the others stay', () => {
    const { st, l } = setup()
    st.cutAreas([l.id], rect(1000, 1000, 2000, 2000))
    st.cutAreas([l.id], rect(5000, 5000, 7000, 7000))
    expect(line(st, l.id).value).toBeCloseTo(95, 9)
    st.editLineCutout(l.id, 0, null)
    expect(line(st, l.id).cutouts).toHaveLength(1)
    expect(line(st, l.id).value).toBeCloseTo(96, 9)
    st.editLineCutout(l.id, 0, null)
    expect(line(st, l.id).cutouts).toBeUndefined()
    expect(line(st, l.id).cutArea).toBeUndefined()
    expect(line(st, l.id).value).toBeCloseTo(100, 9)
  })

  it('an approved (frozen) area cannot have its cut-outs changed', () => {
    const { st, l } = setup()
    st.cutAreas([l.id], rect(1000, 1000, 2000, 2000))
    st.setLineStatus([l.id], 'approved')
    expect(() => st.editLineCutout(l.id, 0, rect(1000, 1000, 3000, 2000))).toThrow(LockedError)
  })
})

describe('cut-out across sheets', () => {
  it('cuts the same outline from areas of several sheets at the same coordinates', () => {
    const { st, g, on, l } = setup()
    const other = st.addLine({ groupId: g.id, ...on, layoutId: 'L2', layoutName: 'Floor 2', method: 'points', points: rect(0, 0, 10000, 10000), rawValue: 1e8 })
    const r = st.cutAreas([l.id, other.id], rect(1000, 1000, 3000, 3000))
    expect(r.changed).toBe(2)
    expect(line(st, other.id).value).toBeCloseTo(96, 9)
  })
})

describe('the frame of a scale region', () => {
  it('a new outline: the measurements of the sheet are computed by where they lie now', () => {
    const { st, len, on } = setup()
    const { region } = st.addScaleRegion(on.drawingId, 'M', rect(20000, 0, 30000, 10000), { metresPerUnit: 0.01, source: 'manual' })
    // 1000 units: outside the region (sheet scale 0.001) — 1 m
    const w = st.addLine({ groupId: len.id, ...on, method: 'points', points: [{ x: 11000, y: 100 }, { x: 12000, y: 100 }], rawValue: 1000 })
    expect(line(st, w.id).value).toBeCloseTo(1, 9)
    // the frame drawn as a polygon over the wall: 10 m
    const n = st.setScaleRegionPolygon(region.id, [{ x: 10500, y: 0 }, { x: 30000, y: 0 }, { x: 30000, y: 10000 }, { x: 10500, y: 500 }])
    expect(n).toBe(1)
    expect(line(st, w.id).value).toBeCloseTo(10, 9)
    expect(line(st, w.id).scaleRegionId).toBe(region.id)
    st.undo()
    expect(line(st, w.id).value).toBeCloseTo(1, 9)
  })

  it('refuses a frame that is empty, of a viewport region, or that takes measurements into "not to scale"', () => {
    const { st, len, on } = setup()
    const { region } = st.addScaleRegion(on.drawingId, 'M', rect(20000, 0, 30000, 10000), { notToScale: true })
    st.addLine({ groupId: len.id, ...on, method: 'points', points: [{ x: 11000, y: 100 }, { x: 12000, y: 100 }], rawValue: 1000 })
    expect(() => st.setScaleRegionPolygon(region.id, [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }])).toThrow()
    expect(() => st.setScaleRegionPolygon(region.id, rect(10000, 0, 30000, 10000))).toThrow()
    expect(st.scaleRegion(region.id)!.polygon).toEqual(rect(20000, 0, 30000, 10000))
    expect(st.setScaleRegionPolygon(region.id, rect(20000, 0, 30000, 10000))).toBe(0)
  })
})

describe('handles of several outlines', () => {
  it('a corner of any outline wins over a side middle; cut-outs are rings 0, 1, ...', () => {
    const l = { points: rect(0, 0, 100, 100), cutouts: [rect(40, 40, 60, 60)] }
    const rings = lineRings(l, 'area')
    expect(rings.map(r => r.ring)).toEqual([-1, 0])
    const id = (p: Pt) => p
    expect(handleAtRings(rings, { x: 41, y: 41 }, id)).toEqual({ ring: 0, hit: { kind: 'vertex', index: 0 } })
    expect(handleAtRings(rings, { x: 50, y: 1 }, id)).toMatchObject({ ring: -1, hit: { kind: 'mid', after: 0 } })
    expect(handleAtRings(rings, { x: 50, y: 59 }, id)).toMatchObject({ ring: 0, hit: { kind: 'mid', after: 2 } })
    expect(handleAtRings(rings, { x: 20, y: 20 }, id)).toBeNull()
    expect(lineRings(l, 'length').map(r => r.ring)).toEqual([-1])
  })
})

describe('review fixes', () => {
  it('a frame that takes one measurement out of "not to scale" and another in is still refused', () => {
    const s0 = setup()
    const { len, on } = s0
    const { region } = s0.st.addScaleRegion(on.drawingId, 'M', rect(20000, 0, 30000, 10000), { metresPerUnit: 0.01, source: 'manual' })
    // A is in the region, B is outside; then the region is not to scale with A in it (as in a project from a file)
    s0.st.addLine({ groupId: len.id, ...on, method: 'points', points: [{ x: 21000, y: 100 }, { x: 22000, y: 100 }], rawValue: 1000 })
    s0.st.addLine({ groupId: len.id, ...on, method: 'points', points: [{ x: 11000, y: 100 }, { x: 12000, y: 100 }], rawValue: 1000 })
    const p = structuredClone(s0.st.project)
    p.scaleRegions![0].notToScale = true
    const st = new ProjectStore(p)
    // the new frame leaves A out and takes B in: the count stays 1, but B is new there
    expect(() => st.setScaleRegionPolygon(region.id, rect(10500, 0, 20500, 10000))).toThrow()
    expect(st.scaleRegion(region.id)!.polygon).toEqual(rect(20000, 0, 30000, 10000))
  })

  it('a cut-out moved off the area, or squeezed to a line, is refused with its own reason', () => {
    const { st, l } = setup()
    st.cutAreas([l.id], rect(1000, 1000, 3000, 3000))
    expect(st.editLineCutout(l.id, 0, rect(20000, 20000, 22000, 22000))).toEqual({ refused: 'nothing' })
    expect(st.editLineCutout(l.id, 0, [{ x: 1000, y: 1000 }, { x: 2000, y: 2000 }, { x: 3000, y: 3000 }])).toEqual({ refused: 'degenerate' })
    st.cutAreas([l.id], rect(5000, 5000, 8000, 8000))
    // moved inside the other cut-out: it takes nothing more either
    expect(st.editLineCutout(l.id, 0, rect(6000, 6000, 7000, 7000))).toEqual({ refused: 'nothing' })
    expect(line(st, l.id).value).toBeCloseTo(87, 9)
  })

  it('what cut-outs take is worked out by one rule (cutoutsTake)', async () => {
    const { cutoutsTake } = await import('../src/core/derived')
    const outline = rect(0, 0, 10000, 10000)
    expect(cutoutsTake(outline, [])).toEqual({ taken: 0 })
    expect((cutoutsTake(outline, [rect(1000, 1000, 3000, 3000)]) as { taken: number }).taken).toBeCloseTo(4e6, 3)
    expect(cutoutsTake(outline, [rect(4000, -1, 6000, 10001)])).toEqual({ refused: 'split' })
    expect(cutoutsTake(outline, [rect(-1, -1, 10001, 10001)])).toEqual({ refused: 'empty' })
  })

  describe('cut-out with areas selected on other sheets', () => {
    async function run(st: ProjectStore, sheet: { drawingId: string; layoutId: string; layoutName: string }, selected: string[], answer: boolean, asked: string[], msgs: string[]) {
      const { Session } = await import('../src/app/session')
      const { cutoutTool } = await import('../src/app/tools')
      const session = new Session()
      session.set({ drawingId: sheet.drawingId, layoutId: sheet.layoutId, selectedLineIds: selected })
      const engine = { getPoint: async () => ({ kind: 'cancel' }), cancelInput: () => {} }
      const ctx = {
        engine,
        store: st,
        session,
        status: (m: string) => msgs.push(m),
        hint: () => {},
        sheet: () => sheet,
        snapModes: () => [],
        confirm: async (title: string) => (asked.push(title), answer)
      } as never
      await cutoutTool.run(ctx, { cancelled: false, finish: false, undoPoint: false })
    }

    it('asks once for the same selection (a change of mode restarts the tool)', async () => {
      const { st, g, on, l } = setup()
      const other = st.addLine({ groupId: g.id, ...on, layoutId: 'L2', layoutName: 'Floor 2', method: 'points', points: rect(0, 0, 10000, 10000), rawValue: 1e8 })
      const asked: string[] = []
      const msgs: string[] = []
      await run(st, on, [l.id, other.id], true, asked, msgs)
      await run(st, on, [l.id, other.id], true, asked, msgs)
      expect(asked).toHaveLength(1)
      // another selection: asked again
      const third = st.addLine({ groupId: g.id, ...on, layoutId: 'L3', layoutName: 'Floor 3', method: 'points', points: rect(0, 0, 10000, 10000), rawValue: 1e8 })
      await run(st, on, [l.id, third.id], true, asked, msgs)
      expect(asked).toHaveLength(2)
    })

    it('"No" with nothing selected on this sheet stops with a message instead of cutting the whole group', async () => {
      const { st, g, on } = setup()
      const other = st.addLine({ groupId: g.id, ...on, layoutId: 'L4', layoutName: 'Floor 4', method: 'points', points: rect(0, 0, 10000, 10000), rawValue: 1e8 })
      const asked: string[] = []
      const msgs: string[] = []
      await run(st, on, [other.id], false, asked, msgs)
      expect(asked).toHaveLength(1)
      expect(msgs).toEqual([t('tool.cutout.noneHere')])
    })
  })
})
