import { describe, expect, it } from 'vitest'
import { parseTypedPoint } from '../src/core/typedPoint'
import { fmtInput } from '../src/core/units'
import { getLocale, setLocale } from '../src/i18n'
import { emptyProject, ProjectStore } from '../src/core/project'
import { Session } from '../src/app/session'
import { measureTool, rulerTool } from '../src/app/tools'
import type { GetPointOptions, PointResult } from '../src/cad/engine'

const ref = { x: 10, y: 20 }

describe('parseTypedPoint', () => {
  it('reads X and Y, with a decimal point or comma', () => {
    expect(parseTypedPoint('12', '-3.5', true)).toEqual({ x: 12, y: -3.5 })
    expect(parseTypedPoint('1,5', '2,25', true)).toEqual({ x: 1.5, y: 2.25 })
    expect(parseTypedPoint(' .5 ', '2e3', true)).toEqual({ x: 0.5, y: 2000 })
  })

  it('takes Y from the box when only X was typed', () => {
    expect(parseTypedPoint('7', '4.25', false)).toEqual({ x: 7, y: 4.25 })
  })

  it('reads x,y or x;y typed in X alone (the comma separates, as in CAD programs)', () => {
    expect(parseTypedPoint('3,4', '99', false)).toEqual({ x: 3, y: 4 })
    expect(parseTypedPoint('1,5;2,5', '99', false)).toEqual({ x: 1.5, y: 2.5 })
    expect(parseTypedPoint('1,2,3', '99', false)).toEqual({ x: 1, y: 2 })
  })

  it('counts @ from the reference point', () => {
    expect(parseTypedPoint('@5', '-2', true, ref)).toEqual({ x: 15, y: 18 })
    expect(parseTypedPoint('5', '@-2', true, ref)).toEqual({ x: 15, y: 18 })
    expect(parseTypedPoint('@5,0', '99', false, ref)).toEqual({ x: 15, y: 20 })
    expect(parseTypedPoint('#5', '1', true, ref)).toEqual({ x: 5, y: 1 })
    expect(parseTypedPoint('*@1', '1', true, ref)).toEqual({ x: 11, y: 21 })
  })

  it('reads distance<angle, absolute and relative', () => {
    const p = parseTypedPoint('@10<90', '99', false, ref)!
    expect(p.x).toBeCloseTo(10)
    expect(p.y).toBeCloseTo(30)
    const q = parseTypedPoint('2<180', '', true)!
    expect(q.x).toBeCloseTo(-2)
    expect(q.y).toBeCloseTo(0)
    expect(parseTypedPoint('1,5<0', '', false)).toEqual({ x: 1.5, y: 0 })
  })

  it('with a decimal comma (the UI writes 1,5) the comma is decimal and only ; separates', () => {
    const dc = { decimalComma: true }
    expect(parseTypedPoint('3,5', '7', false, undefined, dc)).toEqual({ x: 3.5, y: 7 })
    expect(parseTypedPoint('3,5;2,25', '7', false, undefined, dc)).toEqual({ x: 3.5, y: 2.25 })
    expect(parseTypedPoint('@2,5', '0', true, ref, dc)).toEqual({ x: 12.5, y: 20 })
    expect(parseTypedPoint('@2,5', '7', false, ref, dc)).toBeNull() // relative X alone: Y untouched shows the cursor
    expect(parseTypedPoint('@1;2', '7', false, ref, dc)).toEqual({ x: 11, y: 22 })
  })

  it('refuses what it cannot read', () => {
    expect(parseTypedPoint('abc', '1', true)).toBeNull()
    expect(parseTypedPoint('1', '', true)).toBeNull() // Y emptied
    expect(parseTypedPoint('@5', '1', true)).toBeNull() // relative with nothing to count from
    expect(parseTypedPoint('@5', '99', false, ref)).toBeNull() // relative X alone: Y untouched shows the cursor
    expect(parseTypedPoint('10<', '', false)).toBeNull()
    expect(parseTypedPoint('<45', '', false)).toBeNull()
    expect(parseTypedPoint('1,2,3,4', '', false)).toBeNull()
    expect(parseTypedPoint('1..2', '3', true)).toBeNull()
    expect(parseTypedPoint('1e999', '3', true)).toBeNull()
  })
})

describe('numbers shown in the coordinate box', () => {
  it('use the decimal sign of the UI, no grouping, a plain minus, and read back', () => {
    const was = getLocale()
    try {
      setLocale('ru')
      expect(fmtInput(-12345.6789)).toBe('-12345,679')
      expect(parseTypedPoint(fmtInput(-12345.6789), fmtInput(0.5), true)).toEqual({ x: -12345.679, y: 0.5 })
      setLocale('en')
      expect(fmtInput(1234.5)).toBe('1234.5')
    } finally {
      setLocale(was)
    }
  })
})

describe('a typed point in a tool', () => {
  it('is exact (no snap) and the next prompt counts @ from the last point', async () => {
    const st = new ProjectStore(emptyProject())
    const d = st.addDrawing({ name: 'a.dxf', fileId: 'f1', size: 1, insUnits: 6 })
    const sheet = { drawingId: d.id, layoutId: 'L', layoutName: 'Model' }
    const session = new Session()
    session.set({ drawingId: d.id, layoutId: 'L', snapOn: true })
    const answers: PointResult[] = [
      { kind: 'point', p: { x: 0.01, y: 0 } }, // clicked: snaps to 0, 0
      { kind: 'point', p: { x: 10.004, y: 0 }, typed: true }, // typed: kept as is
      { kind: 'done' },
      { kind: 'cancel' }
    ]
    const asked: GetPointOptions[] = []
    const engine = {
      getPoint: async (o: GetPointOptions) => (asked.push(o), answers.shift() ?? { kind: 'cancel' }),
      cancelInput: () => {},
      snapAt: (p: { x: number; y: number }) => ({ p: { x: Math.round(p.x), y: Math.round(p.y) }, kind: 'end' })
    }
    let ruler: unknown
    const ctx = {
      engine,
      store: st,
      session: new Proxy(session, {
        get(s, k) {
          if (k === 'setPreview')
            return (p: { ruler?: unknown }) => {
              if (p.ruler) ruler = p.ruler
              s.setPreview(p as never)
            }
          const v = Reflect.get(s, k)
          return typeof v === 'function' ? v.bind(s) : v
        }
      }),
      status: () => {},
      hint: () => {},
      sheet: () => sheet,
      snapModes: () => ['end']
    } as never
    await rulerTool.run(ctx, { cancelled: false, finish: false, undoPoint: false })
    expect((ruler as { points: unknown }).points).toEqual([
      { x: 0, y: 0 },
      { x: 10.004, y: 0 }
    ])
    expect(asked[0].ref).toBeUndefined()
    expect(asked[1].ref).toEqual({ x: 0, y: 0 })
  })
})

describe('closing an outline by typing its first point', () => {
  it('closes within the tolerance of the box, not beyond it', async () => {
    for (const [dx, closes] of [[0.0003, true], [0.002, false]] as const) {
      const st = new ProjectStore(emptyProject())
      const d = st.addDrawing({ name: 'a.dxf', fileId: 'f1', size: 1, insUnits: 6 })
      const g = st.addGroup('area', 'A')
      const sheet = { drawingId: d.id, layoutId: 'L', layoutName: 'Model' }
      const session = new Session()
      session.set({ drawingId: d.id, layoutId: 'L', activeGroupId: g.id })
      const typed = (x: number, y: number): PointResult => ({ kind: 'point', p: { x, y }, typed: true, tol: 0.0005 })
      const answers: PointResult[] = [typed(0, 0), typed(10, 0), typed(10, 5), typed(dx, 0), { kind: 'cancel' }, { kind: 'cancel' }]
      const engine = {
        getPoint: async () => answers.shift() ?? { kind: 'cancel' },
        cancelInput: () => {},
        worldToScreen: (p: { x: number; y: number }) => p
      }
      const ctx = { engine, store: st, session, status: () => {}, hint: () => {}, sheet: () => sheet, snapModes: () => [], overlapsAfter: () => {} } as never
      await measureTool.run(ctx, { cancelled: false, finish: false, undoPoint: false })
      const lines = st.linesOf(g.id)
      expect(lines).toHaveLength(closes ? 1 : 0)
      if (closes) expect(lines[0].points).toHaveLength(3)
    }
  })
})

