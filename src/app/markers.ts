// Count markers: one geometry for the drawing overlay (canvas) and for the UI (SVG icons).
// Shapes are given in a unit box [-1, 1]²; y grows downwards (screen coordinates).
import type { MarkerShape, Pt } from '../core/model'

export interface MarkerGeometry {
  /** Closed outlines (filled). */
  polys: Pt[][]
  /** Circle of radius 1 instead of polygons. */
  circle?: boolean
  /** Open strokes (cross, x): drawn thick, not filled. */
  strokes?: Pt[][]
}

const regular = (n: number, r: number, rot: number): Pt[] =>
  Array.from({ length: n }, (_, i) => {
    const a = rot + (i * 2 * Math.PI) / n
    return { x: r * Math.cos(a), y: r * Math.sin(a) }
  })

function star(): Pt[] {
  const out: Pt[] = []
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5
    const r = i % 2 ? 0.45 : 1
    out.push({ x: r * Math.cos(a), y: r * Math.sin(a) })
  }
  return out
}

export function markerGeometry(shape: MarkerShape): MarkerGeometry {
  switch (shape) {
    case 'circle':
      return { polys: [], circle: true }
    case 'square':
      return { polys: [[{ x: -0.85, y: -0.85 }, { x: 0.85, y: -0.85 }, { x: 0.85, y: 0.85 }, { x: -0.85, y: 0.85 }]] }
    case 'triangle':
      return { polys: [[{ x: 0, y: -1 }, { x: 1, y: 0.8 }, { x: -1, y: 0.8 }]] }
    case 'diamond':
      return { polys: [[{ x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }]] }
    case 'hexagon':
      return { polys: [regular(6, 1, 0)] }
    case 'star':
      return { polys: [star()] }
    case 'cross':
      return { polys: [], strokes: [[{ x: 0, y: -1 }, { x: 0, y: 1 }], [{ x: -1, y: 0 }, { x: 1, y: 0 }]] }
    case 'x':
      return { polys: [], strokes: [[{ x: -0.8, y: -0.8 }, { x: 0.8, y: 0.8 }], [{ x: 0.8, y: -0.8 }, { x: -0.8, y: 0.8 }]] }
  }
}

/** Draw a marker centred at `p` (CSS pixels); `size` — full width. */
export function drawMarker(ctx: CanvasRenderingContext2D, shape: MarkerShape, p: Pt, size: number, color: string, opts: { halo?: boolean } = {}): void {
  const g = markerGeometry(shape)
  const r = size / 2
  const path = () => {
    ctx.beginPath()
    if (g.circle) ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
    for (const poly of g.polys) {
      poly.forEach((q, i) => (i ? ctx.lineTo(p.x + q.x * r, p.y + q.y * r) : ctx.moveTo(p.x + q.x * r, p.y + q.y * r)))
      ctx.closePath()
    }
  }
  const strokes = () => {
    ctx.beginPath()
    for (const s of g.strokes ?? []) s.forEach((q, i) => (i ? ctx.lineTo(p.x + q.x * r, p.y + q.y * r) : ctx.moveTo(p.x + q.x * r, p.y + q.y * r)))
  }
  ctx.save()
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  if (g.strokes) {
    const w = Math.max(2, size / 5)
    strokes()
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = w + (opts.halo ? 5 : 2.5)
    ctx.stroke()
    ctx.strokeStyle = color
    ctx.lineWidth = w
    ctx.stroke()
  } else {
    path()
    ctx.fillStyle = color
    ctx.fill()
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = opts.halo ? 3 : 1.25
    ctx.stroke()
  }
  ctx.restore()
}

/** SVG path data of a marker in a 24×24 box (UI icons). */
export function markerSvgPath(shape: MarkerShape): { d: string; stroke: boolean } {
  const g = markerGeometry(shape)
  const k = (q: Pt) => `${(12 + q.x * 9).toFixed(2)} ${(12 + q.y * 9).toFixed(2)}`
  if (g.circle) return { d: 'M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0Z', stroke: false }
  if (g.strokes) return { d: g.strokes.map(s => `M${s.map(k).join('L')}`).join(''), stroke: true }
  return { d: g.polys.map(poly => `M${poly.map(k).join('L')}Z`).join(''), stroke: false }
}
