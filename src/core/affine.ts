// 2D affine transforms for nested block references: x' = a·x + c·y + e, y' = b·x + d·y + f.
import type { Pt } from './model'

export type Affine = readonly [a: number, b: number, c: number, d: number, e: number, f: number]

export const IDENTITY: Affine = [1, 0, 0, 1, 0, 0]

/** From a column-major 4×4 matrix (three.js / mlightcad AcGeMatrix3d.elements). */
export function fromMatrix4(el: ArrayLike<number>): Affine {
  return [el[0], el[1], el[4], el[5], el[12], el[13]]
}

export function apply(m: Affine, p: Pt): Pt {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] }
}

/** m ∘ n: first n, then m. */
export function compose(m: Affine, n: Affine): Affine {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5]
  ]
}

export const determinant = (m: Affine): number => m[0] * m[3] - m[1] * m[2]
