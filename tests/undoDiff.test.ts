import { describe, expect, it } from 'vitest'

import { applyChanges, diffState } from '../src/core/undoDiff'

type E = { id: string; v: number }
type S = { name: string; items: E[]; other: E[]; map: Record<string, string>; opt?: string; history: string[] }

/** Small deterministic random generator (tests must be reproducible). */
function rng(seed: number) {
  let s = seed >>> 0
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32)
}

function mutate(s: S, r: () => number, n: number): S {
  const next: S = { ...s, items: [...s.items], other: s.other, map: s.map, history: [...s.history, 'x'] }
  for (let k = 0; k < n; k++) {
    const op = Math.floor(r() * 7)
    const i = Math.floor(r() * (next.items.length + 1))
    if (op === 0) next.items.splice(i, 0, { id: `n${Math.floor(r() * 1e9)}`, v: k }) // insert anywhere
    else if (op === 1 && next.items.length) next.items.splice(Math.min(i, next.items.length - 1), 1) // remove
    else if (op === 2 && next.items.length) {
      const j = Math.min(i, next.items.length - 1)
      next.items[j] = { ...next.items[j], v: next.items[j].v + 1 } // change
    } else if (op === 3) next.name = `name${k}`
    else if (op === 4) next.map = { ...next.map, [`k${k}`]: 'z' }
    else if (op === 5) next.opt = next.opt ? undefined : 'set'
    else if (op === 6 && r() < 0.2) next.items.reverse() // reorder: falls back to replacing the list
  }
  return next
}

describe('undo steps as entity changes', () => {
  it('random edits: undo gives the old state, redo the new one, also after a JSON round trip', () => {
    const r = rng(42)
    let s: S = { name: 'a', items: Array.from({ length: 30 }, (_, i) => ({ id: `i${i}`, v: i })), other: [{ id: 'o', v: 0 }], map: {}, history: [] }
    for (let round = 0; round < 300; round++) {
      const next = mutate(s, r, 1 + Math.floor(r() * 4))
      const changes = JSON.parse(JSON.stringify(diffState(s, next, new Set(['history']))))
      const strip = (x: S) => ({ ...x, history: [] })
      expect(strip(applyChanges(next, changes, 'undo'))).toEqual(strip(s))
      expect(strip(applyChanges(s, changes, 'redo'))).toEqual(strip(next))
      s = next
    }
  })

  it('a step holds only the changed entities', () => {
    const items = Array.from({ length: 5000 }, (_, i) => ({ id: `i${i}`, v: i }))
    const a = { items }
    const b = { items: items.filter((_, i) => i !== 10) }
    const c = diffState(a, b)
    expect(c).toEqual([{ key: 'items', kind: 'list', removed: [{ i: 10, v: items[10] }], added: [], changed: [] }])
  })

  it('unchanged keys and skipped keys make no changes', () => {
    const items = [{ id: 'a', v: 1 }]
    expect(diffState({ items, history: [1] }, { items, history: [1, 2] }, new Set(['history']))).toEqual([])
  })
})
