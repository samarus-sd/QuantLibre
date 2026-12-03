// Compact undo steps: the difference between two project states, by entity id.
// States are immutable with structural sharing, so unchanged parts are the same objects and the
// difference is found by reference: an undo step holds only the added, removed and changed entities
// (lines, groups, drawings, folders…), never a whole collection — also when it is saved to storage.

type Entity = { id: string }

export type Change =
  /** A value replaced as a whole (a name, a map, a list without ids). */
  | { key: string; kind: 'set'; before: unknown; after: unknown }
  /** A list of entities with ids: what was removed (with its old index), added (new index), changed. */
  | { key: string; kind: 'list'; removed: { i: number; v: Entity }[]; added: { i: number; v: Entity }[]; changed: { before: Entity; after: Entity }[] }

const isEntityList = (v: unknown): v is Entity[] =>
  Array.isArray(v) && v.every(x => !!x && typeof x === 'object' && typeof (x as Entity).id === 'string')

/** Differences between two states of the same object (top-level keys), except `skip`. */
export function diffState<T extends object>(a: T, b: T, skip: ReadonlySet<string> = new Set()): Change[] {
  const out: Change[] = []
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const key of keys) {
    if (skip.has(key)) continue
    const x = (a as Record<string, unknown>)[key]
    const y = (b as Record<string, unknown>)[key]
    if (x === y) continue
    const list = isEntityList(x) && isEntityList(y) ? diffList(key, x, y) : undefined
    out.push(list ?? { key, kind: 'set', before: x, after: y })
  }
  return out
}

function diffList(key: string, a: Entity[], b: Entity[]): Change | undefined {
  const ai = new Map(a.map((v, i) => [v.id, i]))
  const bi = new Map(b.map((v, i) => [v.id, i]))
  if (ai.size !== a.length || bi.size !== b.length) return undefined // duplicate ids: replace as a whole
  const removed = a.flatMap((v, i) => (bi.has(v.id) ? [] : [{ i, v }]))
  const added = b.flatMap((v, i) => (ai.has(v.id) ? [] : [{ i, v }]))
  const changed = a.flatMap(v => {
    const j = bi.get(v.id)
    return j !== undefined && b[j] !== v ? [{ before: v, after: b[j] }] : []
  })
  const c: Change = { key, kind: 'list', removed, added, changed }
  // the common entities must keep their order; otherwise (a sort, a move) replace the list as a whole
  const check = applyList(a, c, 'redo')
  return check.length === b.length && check.every((v, i) => v.id === b[i].id) ? c : undefined
}

function applyList(list: Entity[], c: Extract<Change, { kind: 'list' }>, dir: 'undo' | 'redo'): Entity[] {
  const drop = new Set((dir === 'redo' ? c.removed : c.added).map(x => x.v.id))
  const put = dir === 'redo' ? c.added : c.removed
  const swap = new Map(c.changed.map(x => (dir === 'redo' ? [x.before.id, x.after] : [x.after.id, x.before])))
  const out = list.filter(v => !drop.has(v.id)).map(v => swap.get(v.id) ?? v)
  for (const { i, v } of [...put].sort((p, q) => p.i - q.i)) out.splice(Math.min(i, out.length), 0, v)
  return out
}

/** Apply a step forwards (redo) or backwards (undo). Returns a new object; the input is not changed. */
export function applyChanges<T extends object>(state: T, changes: readonly Change[], dir: 'undo' | 'redo'): T {
  const next = { ...state } as Record<string, unknown>
  for (const c of dir === 'redo' ? changes : [...changes].reverse()) {
    if (c.kind === 'set') {
      const v = dir === 'redo' ? c.after : c.before
      if (v === undefined) delete next[c.key]
      else next[c.key] = v
      continue
    }
    const cur = next[c.key]
    if (!isEntityList(cur)) throw new Error(`undo: "${c.key}" is not a list`)
    next[c.key] = applyList(cur, c, dir)
  }
  return next as T
}

/** Approximate size of a step when saved (characters of JSON) — for limits and diagnostics. */
export function changeSize(changes: readonly Change[]): number {
  return JSON.stringify(changes).length
}
