// Coordinates typed into the point box next to the cursor (two fields, X and Y).
import type { Pt } from './model'

/** A number as people type it: `12`, `-1.5`, `1,5` (decimal comma), `.5`, `2e3`. */
function num(s: string): number | null {
  const t = s.trim()
  if (!/^[+-]?(\d+([.,]\d*)?|[.,]\d+)(e[+-]?\d+)?$/i.test(t)) return null
  const v = Number(t.replace(',', '.'))
  return Number.isFinite(v) ? v : null
}

/** Strip the leading `@` (relative), `#` (absolute) and `*` (world; the same here) marks. */
function prefixes(s: string): { body: string; relative: boolean } {
  let body = s.trim()
  let relative = false
  let absolute = false
  for (;;) {
    const c = body[0]
    if (c === '@') relative = !absolute
    else if (c === '#') {
      absolute = true
      relative = false
    } else if (c !== '*') break
    body = body.slice(1).trim()
  }
  return { body, relative }
}

/**
 * The point typed into the box, in the box's coordinates; null when it cannot be read.
 *
 * - `x` and `y`: the text of the fields. `yTyped`: the user typed in the Y field (otherwise it shows the
 *   cursor and counts only when X is a plain number).
 * - X and Y as numbers (a decimal comma is fine in either field).
 * - `@` before X (or Y): relative to `ref`, the last point of the figure.
 * - `distance<angle` in X: polar, the angle in degrees counter-clockwise from the X axis; `@` makes it
 *   relative. Y is ignored.
 * - One `x,y` or `x;y` in X with Y untouched: the comma separates, as in CAD programs (`;` lets the numbers
 *   keep a decimal comma: `1,5;2,5`); a third number (Z) is ignored. With `decimalComma` (the UI writes 1,5,
 *   and so does the box) the comma is always the decimal sign and only `;` separates.
 * - `#` before X: absolute even so (the `@` of a habit); `*` is accepted and changes nothing.
 */
export function parseTypedPoint(x: string, y: string, yTyped: boolean, ref?: Pt, o: { decimalComma?: boolean } = {}): Pt | null {
  const px = prefixes(x)
  const py = yTyped ? prefixes(y) : { body: y.trim(), relative: false }
  const relative = px.relative || py.relative
  if (relative && !ref) return null
  const base = relative ? ref! : { x: 0, y: 0 }
  const at = (dx: number, dy: number): Pt => ({ x: base.x + dx, y: base.y + dy })
  const body = px.body
  const lt = body.indexOf('<')
  if (lt >= 0) {
    const d = num(body.slice(0, lt))
    const a = num(body.slice(lt + 1))
    if (d === null || a === null) return null
    const r = (a * Math.PI) / 180
    return at(d * Math.cos(r), d * Math.sin(r))
  }
  if (!yTyped || !py.body) {
    const sep = body.includes(';') ? ';' : body.includes(',') && !o.decimalComma ? ',' : ''
    if (sep) {
      const parts = body.split(sep)
      if (parts.length < 2 || parts.length > 3) return null
      const a = num(parts[0])
      const b = num(parts[1])
      return a === null || b === null ? null : at(a, b)
    }
    if (yTyped || relative) return null
  }
  const a = num(body)
  const b = num(py.body)
  return a === null || b === null ? null : at(a, b)
}
