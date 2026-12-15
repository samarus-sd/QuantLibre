import { describe, expect, it } from 'vitest'

import { projectFromJson, projectToJson } from '../src/core/exchange'
import type { Pt } from '../src/core/model'
import {
  mergeDashChains,
  PDF_MARKUPS_LAYER,
  PDF_PT_MM,
  PDF_UNGROUPED_LAYER,
  pdfLayers,
  pdfLayerTree,
  pdfPageContent,
  pdfStandardHelvetica,
  pdfViewportIds,
  pdfViewportScales,
  type PdfDocJson,
  type PdfPageJson,
  type PdfSubpath
} from '../src/core/pdfPage'
import { emptyProject, ProjectStore } from '../src/core/project'
import { regionScaleTrust } from '../src/core/scaleCheck'
import { regionMetresPerUnit } from '../src/core/scaleRegions'

const MOVE = 2
const LINE = 0
const CLOSE = 4

/** Writes a page buffer of the extractor's layout (version 2); numbers in points. */
class Buf {
  private w: number[] = []
  private f = new Set<number>()
  constructor(width = 842, height = 595) {
    this.u(0x47504c51, 2).n(width, height)
  }
  u(...v: number[]): this {
    this.w.push(...v)
    return this
  }
  n(...v: number[]): this {
    for (const x of v) {
      this.f.add(this.w.length)
      this.w.push(x)
    }
    return this
  }
  private shape(pts: [number, number, number][]): this {
    for (const [x, y] of pts) this.n(x, y)
    const types = pts.map(p => p[2])
    for (let k = 0; k < types.length; k += 4) this.u(types[k] | ((types[k + 1] ?? 0) << 8) | ((types[k + 2] ?? 0) << 16) | ((types[k + 3] ?? 0) << 24))
    return this
  }
  /** flags: 1 stroke, 2 fill. */
  path(pts: [number, number, number][], o: { flags?: number; stroke?: number; fill?: number; width?: number; layer?: number; clip?: number; dash?: number; paint?: number } = {}): this {
    this.u(1, pts.length, o.flags ?? 1, o.stroke ?? 0xff000000, o.fill ?? 0xff000000)
      .n(o.width ?? 1)
      .u(o.layer ?? 0, o.clip ?? 0, 0, o.dash ?? 0, o.paint ?? 0)
    return this.shape(pts)
  }
  clip(id: number, parent: number, loops: [number, number, number][][]): this {
    this.u(7, id, parent, loops.length, 0)
    for (const l of loops) this.u(1, l.length).shape(l)
    return this
  }
  text(chars: { u: number; x: number; y: number }[], o: { size?: number; mode?: number; layer?: number; end?: [number, number] } = {}): this {
    this.u(2, chars.length, o.layer ?? 0, 0, 0, 0xff000000, 1, o.mode ?? 0).n(o.size ?? 10, 1, 0, 0, 1, 0, 0, ...(o.end ?? [chars[0].x + 30, chars[0].y]))
    for (const c of chars) this.u(c.u).n(c.x, c.y)
    return this
  }
  shading(paint: number, box: [number, number, number, number], o: { layer?: number; clip?: number } = {}): this {
    return this.u(4, o.layer ?? 0, o.clip ?? 0, 0, paint).n(...box)
  }
  form(m: [number, number, number, number, number, number]): this {
    return this.u(5, 99, 1, 0, 0).n(...m)
  }
  formEnd(): this {
    return this.u(6)
  }
  words(): Uint32Array {
    const out = new Uint32Array(this.w.length)
    const f32 = new Float32Array(out.buffer)
    this.w.forEach((v, i) => (this.f.has(i) ? (f32[i] = v) : (out[i] = v >>> 0)))
    return out
  }
}

const rectPts = (x0: number, y0: number, x1: number, y1: number): [number, number, number][] => [
  [x0, y0, MOVE],
  [x1, y0, LINE],
  [x1, y1, LINE],
  [x0, y1, LINE | CLOSE]
]

const page = (over: Partial<PdfPageJson> = {}): PdfPageJson => ({ layers: [], fonts: [], dashes: [], paints: [], rotate: 0, pageMatrix: [1, 0, 0, 1, 0, 0], vp: null, multi: [], stats: {}, ...over })
const ref = (n: number) => ({ ref: n })
const doc = (ocgs: Record<string, string> = {}, D: Record<string, unknown> = {}): PdfDocJson => ({ pages: 1, ocProperties: { D }, ocgs })
const mm = (v: number) => v * PDF_PT_MM

describe('PDF page layers', () => {
  it('groups become layers with their initial visibility; membership dictionaries and markups get their own', () => {
    const p = page({
      layers: [
        { id: 1, obj: 5, type: 'OCG', name: 'Walls' },
        { id: 2, obj: 6, type: 'OCG', name: 'Doors' },
        { id: 3, type: 'OCMD', name: '', ocgs: [ref(5)] },
        { id: 4, type: 'OCMD', name: '', ocgs: [ref(5), ref(6)], p: '/AllOn' },
        { id: 5, type: 'Annot', name: '' },
        { id: 6, obj: 7, type: 'OCG', name: 'A/B:C' }
      ]
    })
    const d = doc({ 5: 'Walls', 6: 'Doors', 7: 'A/B:C' }, { OFF: [ref(6)] })
    const { byId, layers } = pdfLayers(p, d, ['Walls'])
    // a name taken by the drawing gets a suffix; a one-group membership dictionary shares its group's layer
    expect(byId.get(1)).toBe('Walls_PDF')
    expect(byId.get(3)).toBe('Walls_PDF')
    expect(byId.get(4)).toBe('Walls + Doors')
    expect(byId.get(5)).toBe(PDF_MARKUPS_LAYER)
    expect(byId.get(6)).toBe('A_B_C')
    const vis = Object.fromEntries(layers.map(l => [l.name, l.visible]))
    expect(vis).toMatchObject({ Walls_PDF: true, Doors: false, 'Walls + Doors': false, [PDF_MARKUPS_LAYER]: true })
  })

  it('base state OFF and visibility expressions', () => {
    const p = page({
      layers: [
        { id: 1, obj: 5, type: 'OCG', name: 'On' },
        { id: 2, obj: 6, type: 'OCG', name: 'Off' },
        { id: 3, type: 'OCMD', name: '', ocgs: [ref(5), ref(6)], ve: ['/Not', ref(6)] }
      ]
    })
    const { layers } = pdfLayers(p, doc({ 5: 'On', 6: 'Off' }, { BaseState: '/OFF', ON: [ref(5)] }))
    const vis = Object.fromEntries(layers.map(l => [l.name, l.visible]))
    expect(vis).toEqual({ On: true, Off: false, 'On + Off': true })
  })

  it('the /Order tree: children after their parent, labelled branches', () => {
    const d = doc({ 5: 'Building', 6: 'Walls', 7: 'Doors', 8: 'Fills', 9: 'Hidden' }, { Order: [ref(5), [ref(6), ref(7)], ref(8), ['Notes', ref(9)]] })
    const tree = pdfLayerTree(d, g => (g === 9 ? undefined : d.ocgs[String(g)]))
    expect(tree).toEqual([
      { layer: 'Building', children: [{ layer: 'Walls', children: [] }, { layer: 'Doors', children: [] }] },
      { layer: 'Fills', children: [] },
      { label: 'Notes', children: [{ label: 'Hidden', children: [] }] }
    ])
  })
})

describe('PDF standard fonts', () => {
  it('draws Helvetica the file does not hold with Arial, other fonts as they are', () => {
    for (const name of ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique', 'ABCDEF+Helvetica']) expect(pdfStandardHelvetica({ name })).toBe(true)
    // embedded: the file's own font
    expect(pdfStandardHelvetica({ name: 'Helvetica', embedded: true })).toBe(false)
    for (const name of ['Times-Roman', 'Courier', 'Helvetica-Narrow', 'HelveticaNeue', 'ArialMT', '']) expect(pdfStandardHelvetica({ name })).toBe(false)
    expect(pdfStandardHelvetica(undefined)).toBe(false)
  })
})

describe('PDF viewport scales', () => {
  it('a rectilinear measure gives metres per paper millimetre', () => {
    const vp = [
      { BBox: [50, 50, 400, 300], Name: 'Plan', Measure: { Subtype: '/RL', R: '1:100', X: [{ U: 'm', C: 0.0352778 }] } },
      { BBox: [0, 0, 10, 10], Measure: { Subtype: '/RL', X: [{ U: '', C: 1 }] } },
      { BBox: [0, 0, 10, 10], Measure: { Subtype: '/GEO' } }
    ]
    const v = pdfViewportScales(page({ vp }))
    expect(v).toHaveLength(2)
    expect(v[0].name).toBe('Plan')
    expect(v[0].ratio).toBe('1:100')
    // the writer's rounded factor is taken as the whole ratio it stands for
    expect(v[0].metresPerUnit).toBe(0.1)
    expect(v[0].polygon[0].x).toBeCloseTo(mm(50), 9)
    expect(v[0].polygon[2].y).toBeCloseTo(mm(300), 9)
    const near = pdfViewportScales(page({ vp: [{ BBox: [0, 0, 1, 1], Measure: { Subtype: '/RL', X: [{ U: 'm', C: 0.0070539 }] } }, { BBox: [0, 0, 1, 1], Measure: { Subtype: '/RL', X: [{ U: 'm', C: 0.025 }] } }] }))
    expect(near[0].metresPerUnit).toBe(0.02)
    expect(near[1].metresPerUnit).toBeCloseTo(0.025 / PDF_PT_MM, 12) // 1:70.87, not a whole ratio
    // no unit: millimetres assumed and said so
    expect(v[1].unitKnown).toBe(false)
    expect(v[1].metresPerUnit).toBeCloseTo(0.001 / PDF_PT_MM, 9)
  })
})

describe('PDF dash chains', () => {
  const dash = (x0: number, x1: number, y = 0, over: Partial<PdfSubpath> = {}): PdfSubpath => ({ points: [{ x: x0, y }, { x: x1, y }], stroked: true, color: '#000000', ...over })

  it('regular collinear dashes become one dashed line', () => {
    const dashes = [0, 3, 6, 9, 12, 15].map(x => dash(x, x + 2))
    const r = mergeDashChains([...dashes, dash(0, 50, 20)])
    expect(r.merged).toBe(6)
    expect(r.lines).toBe(1)
    expect(r.subpaths).toHaveLength(2)
    const line = r.subpaths[0]
    expect(line.points).toEqual([
      { x: 0, y: 0 },
      { x: 17, y: 0 }
    ])
    expect(line.dashPattern![0]).toBeCloseTo(2, 9)
    expect(line.dashPattern![1]).toBeCloseTo(1, 9)
  })

  it('too few, irregular, long or differently styled pieces stay apart', () => {
    expect(mergeDashChains([0, 3, 6].map(x => dash(x, x + 2))).merged).toBe(0)
    expect(mergeDashChains([0, 3, 10, 13].map(x => dash(x, x + 2))).merged).toBe(0)
    expect(mergeDashChains([0, 20, 40, 60].map(x => dash(x, x + 15))).merged).toBe(0)
    expect(mergeDashChains([0, 3, 6, 9].map((x, i) => dash(x, x + 2, 0, { color: i ? '#000000' : '#ff0000' }))).merged).toBe(0)
  })
})

describe('PDF page content', () => {
  it('reads paths, layers, clips, texts, shadings and forms', () => {
    const p = page({
      layers: [{ id: 1, obj: 5, type: 'OCG', name: 'Walls' }],
      paints: [{ kind: 2, c0: 0xff0000ff, c1: 0xffff0000, angle: 0 }]
    })
    const words = new Buf()
      .path(rectPts(0, 0, 100, 50), { layer: 1 })
      .path(rectPts(200, 0, 300, 50), { flags: 2, fill: 0x8000ff00 })
      .clip(1, 0, [rectPts(0, 100, 100, 200)])
      .path(
        [
          [-50, 150, MOVE],
          [150, 150, LINE]
        ],
        { clip: 1 }
      )
      .path(
        [
          [500, 500, MOVE],
          [600, 500, LINE]
        ],
        { clip: 1 }
      )
      .text(
        [
          { u: 0x40000041, x: 10, y: 300 },
          { u: 0x42, x: 16, y: 300 }
        ],
        { size: 12 }
      )
      .text([{ u: 0x43, x: 10, y: 320 }], { mode: 3 })
      .shading(1, [0, 400, 100, 450])
      .form([0, 1, -1, 0, 400, 100])
      .path(rectPts(0, 0, 20, 20))
      .formEnd()
      .words()
    const r = pdfPageContent(words, p, doc({ 5: 'Walls' }))
    expect(r.width).toBeCloseTo(mm(842), 4)
    expect(r.layers.map(l => l.name)).toEqual(['Walls', PDF_UNGROUPED_LAYER])

    const [wall, fill, cut, shade, inForm] = r.content.subpaths
    expect(wall.layerName).toBe('Walls')
    expect(wall.points).toHaveLength(5)
    expect(wall.points[2]).toEqual({ x: expect.closeTo(mm(100), 4), y: expect.closeTo(mm(50), 4) })
    expect(fill.filled).toBe(true)
    expect(fill.fillColor).toBe('#00ff00')
    expect(fill.fillAlpha).toBeCloseTo(128 / 255, 6)
    expect(fill.layerName).toBe(PDF_UNGROUPED_LAYER)
    // the line is cut at the clip; the one outside is gone
    expect(cut.points[0].x).toBeCloseTo(0, 4)
    expect(cut.points[cut.points.length - 1].x).toBeCloseTo(mm(100), 4)
    expect(r.stats.clippedCut).toBe(1)
    expect(r.stats.clippedAway).toBe(1)
    // a shading: filled box of the average colour with its gradient
    expect(shade.fillColor).toBe('#800080')
    expect(shade.gradient).toEqual({ radial: false, c0: '#ff0000', c1: '#0000ff', angle: 0 })
    expect(inForm.formInstance).toBe(0)
    expect(r.content.formInstances[0].toCad).toMatchObject({ a: 0, b: 1, c: -1, d: 0 })
    expect(r.content.formInstances[0].toCad.e).toBeCloseTo(mm(400), 4)

    // invisible text is left out; recovered characters are counted
    expect(r.content.texts).toHaveLength(1)
    const t = r.content.texts[0]
    expect(t.text).toBe('AB')
    expect(t.height).toBeCloseTo(12 * PDF_PT_MM, 6)
    expect(t.width).toBeCloseTo(mm(30), 4)
    expect(t.rotation).toBe(0)
    expect(r.stats.recoveredChars).toBe(1)
  })

  it('refuses a buffer of another layout or with an unknown record', () => {
    expect(() => pdfPageContent(new Uint32Array([1, 2, 0, 0]), page(), doc())).toThrow(/unknown layout/)
    expect(() => pdfPageContent(new Buf().u(42).words(), page(), doc())).toThrow(/unknown record/)
  })

  it('refuses a record that runs past the end of the buffer', () => {
    // a path of 3 points with 2 written; a path claiming 2^31 points; a text cut in its header; a clip cut in a loop
    const cut = new Buf().path(rectPts(0, 0, 10, 10).slice(0, 3)).words()
    expect(() => pdfPageContent(cut.slice(0, cut.length - 3), page(), doc())).toThrow(/runs past the end/)
    expect(() => pdfPageContent(new Buf().u(1, 0x80000000, 1, 0, 0).n(1).u(0, 0, 0, 0, 0).words(), page(), doc())).toThrow(/runs past the end/)
    expect(() => pdfPageContent(new Buf().u(2, 1, 0).words(), page(), doc())).toThrow(/runs past the end/)
    const clip = new Buf().clip(1, 0, [rectPts(0, 0, 10, 10)]).words()
    expect(() => pdfPageContent(clip.slice(0, clip.length - 2), page(), doc())).toThrow(/runs past the end/)
  })
})

describe('PDF viewport ids', () => {
  const box = (x0: number, y0: number, x1: number, y1: number) => ({ polygon: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] })

  it('follow the frame, not the order on the page; equal frames are told apart', () => {
    const a = box(10, 10, 200, 150)
    const b = box(220.2, 10, 400, 150.4)
    const [ia, ib] = pdfViewportIds([a, b])
    expect(ia).toBe('pdf-vp:10,10,200,150')
    // a revision with a new viewport first: the old ones keep their ids
    expect(pdfViewportIds([box(0, 200, 100, 300), a, b]).slice(1)).toEqual([ia, ib])
    expect(pdfViewportIds([a, a])).toEqual([ia, ia + '#2'])
  })
})

describe('PDF viewport regions in the project', () => {
  const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 }
  ]

  it('a stated scale needs no model sheet, measures, is unchecked and survives a reload', () => {
    const st = new ProjectStore(emptyProject('t'))
    const d = st.addDrawing({ name: 'a.pdf', fileId: 'f1', size: 10, insUnits: 4 })
    const length = st.addGroup('length')
    const vps = [{ id: 'pdf-vp-1', frame: { minX: 0, minY: 0, maxX: 200, maxY: 100 }, scale: 0.01, metresPerUnit: 0.1 }]
    expect(st.syncViewportRegions(d.id, 'page-1', undefined, vps, { create: true, record: false }).added).toBe(1)
    const r = st.scaleRegionsOf(d.id, 'page-1')[0]
    expect(r.modelLayoutId).toBeUndefined()
    expect(regionMetresPerUnit(st.project, r)).toBeCloseTo(0.1, 12)
    expect(regionScaleTrust(st.project, r)).toBe('unchecked')
    const l = st.addLine({ groupId: length.id, drawingId: d.id, layoutId: 'page-1', layoutName: 'Page 1', method: 'points', points: rect(10, 10, 20, 10).slice(0, 2), rawValue: 10 })
    expect(l.value).toBeCloseTo(1, 12)
    expect(st.syncViewportRegions(d.id, 'page-1', undefined, vps, { create: false, record: false }).updated).toBe(0)

    const loaded = projectFromJson(projectToJson(st.project))
    expect(loaded.scaleRegions).toHaveLength(1)
    expect(loaded.scaleRegions![0].metresPerUnit).toBeCloseTo(0.1, 12)
  })
})
