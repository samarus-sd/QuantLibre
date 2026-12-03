// A screen picture of a drawing made fit for paper: the background becomes white; on a dark background
// lightness is turned over (white lines print black, colours keep their hue); in monochrome every line is
// black, fading with its distance from the background (smooth edges stay smooth). Pure: works on RGBA bytes.

export type PaperMode = 'colour' | 'mono'

export type Rgb = readonly [number, number, number]

/** Relative lightness of a colour, 0…1. */
export function luminance([r, g, b]: Rgb): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
}

/** Turns HSL lightness over: L' = 1 − L, hue and saturation kept. */
export function invertLightness(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  // L' = 1 − L, with the same hue: every channel moves by the same amount, 255 − max − min
  const shift = 255 - max - min
  return [r + shift, g + shift, b + shift]
}

/**
 * Converts an RGBA picture in place. `background` — the colour behind the drawing on screen. Pixels within
 * `tolerance` (0…255, per channel) of the background become white.
 */
export function toPaper(data: Uint8ClampedArray | Uint8Array, background: Rgb, mode: PaperMode, tolerance = 6): void {
  const [br, bg, bb] = background
  const dark = luminance(background) < 0.5
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    const dr = Math.abs(r - br)
    const dg = Math.abs(g - bg)
    const db = Math.abs(b - bb)
    // transparent (nothing drawn) or the background colour: paper
    if (data[i + 3] < 8 || (dr <= tolerance && dg <= tolerance && db <= tolerance)) {
      data[i] = data[i + 1] = data[i + 2] = 255
    } else if (mode === 'mono') {
      // the farther from the background, the darker: a full line is black, its smooth edge grey
      const t = Math.min(1, Math.max(dr, dg, db) / 96)
      data[i] = data[i + 1] = data[i + 2] = Math.round(255 * (1 - t))
    } else if (dark) {
      const [nr, ng, nb] = invertLightness(r, g, b)
      data[i] = nr
      data[i + 1] = ng
      data[i + 2] = nb
    }
    data[i + 3] = 255
  }
}

/** RGB bytes of an RGBA picture laid over white. */
export function rgbOf(data: Uint8ClampedArray | Uint8Array): Uint8Array {
  const out = new Uint8Array((data.length / 4) * 3)
  for (let i = 0, o = 0; i < data.length; i += 4, o += 3) {
    const a = data[i + 3] / 255
    out[o] = Math.round(data[i] * a + 255 * (1 - a))
    out[o + 1] = Math.round(data[i + 1] * a + 255 * (1 - a))
    out[o + 2] = Math.round(data[i + 2] * a + 255 * (1 - a))
  }
  return out
}

/** A CSS colour (`#rgb`, `#rrggbb`, `rgb(r, g, b)`) as numbers; undefined if not one of these. */
export function parseRgb(css: string): Rgb | undefined {
  const s = css.trim().toLowerCase()
  let m = /^#([0-9a-f]{3})$/.exec(s)
  if (m) return [0, 1, 2].map(i => parseInt(m![1][i] + m![1][i], 16)) as unknown as Rgb
  m = /^#([0-9a-f]{6})$/.exec(s)
  if (m) return [0, 2, 4].map(i => parseInt(m![1].slice(i, i + 2), 16)) as unknown as Rgb
  m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(s)
  if (m) return [+m[1], +m[2], +m[3]].map(v => Math.min(255, v)) as unknown as Rgb
  return undefined
}
