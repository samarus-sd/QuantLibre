// Incremental saving of a list as separate storage records. Pure logic (no IndexedDB): from the list
// saved last time and the list now, find the records to write and to delete. Each record carries an
// order key `o` so the list is read back in the same order; new items get keys between their
// neighbours (fractional), so an insert does not renumber the rest. A reorder, or keys too close to
// split, ask for a full rewrite.

export interface SavedItem {
  o: number
  ref: unknown
}

/** What is in storage for one list: key → order key and the object written. */
export type SavedList = Map<string, SavedItem>

export interface ListSync<T> {
  /** Rewrite the whole list (delete all its records, write `puts`). */
  full: boolean
  puts: { key: string; o: number; v: T }[]
  dels: string[]
  /** The saved list after the writes succeed. */
  next: SavedList
}

const MIN_GAP = 1e-7

/** Write everything with order keys 0, 1, 2… */
export function fullList<T>(items: readonly T[], keyOf: (v: T) => string): ListSync<T> {
  const next: SavedList = new Map()
  const puts = items.map((v, i) => {
    const key = keyOf(v)
    next.set(key, { o: i, ref: v })
    return { key, o: i, v }
  })
  return { full: true, puts, dels: [], next }
}

export function syncList<T>(saved: SavedList | undefined, items: readonly T[], keyOf: (v: T) => string): ListSync<T> {
  if (!saved) return fullList(items, keyOf)
  const keys = items.map(keyOf)
  if (new Set(keys).size !== keys.length) return fullList(items, keyOf)
  const present = new Set(keys)
  const dels = [...saved.keys()].filter(k => !present.has(k))
  // order key of the next item already in storage, for every position (scan from the end)
  const nextKnown: (number | undefined)[] = new Array(items.length)
  let after: number | undefined
  for (let i = items.length - 1; i >= 0; i--) {
    nextKnown[i] = after
    const s = saved.get(keys[i])
    if (s) after = s.o
  }
  const next: SavedList = new Map()
  const puts: ListSync<T>['puts'] = []
  let last: number | undefined // order key of the previous item
  let i = 0
  while (i < items.length) {
    const s = saved.get(keys[i])
    if (s) {
      if (last !== undefined && s.o <= last) return fullList(items, keyOf) // reordered
      if (s.ref !== items[i]) puts.push({ key: keys[i], o: s.o, v: items[i] })
      next.set(keys[i], { o: s.o, ref: items[i] })
      last = s.o
      i++
      continue
    }
    // a run of new items between `last` and the next stored one
    let j = i
    while (j < items.length && !saved.has(keys[j])) j++
    const n = j - i
    const hi = nextKnown[i]
    for (let k = 0; k < n; k++) {
      let o: number
      if (last !== undefined && hi !== undefined) {
        const step = (hi - last) / (n + 1)
        if (step < MIN_GAP) return fullList(items, keyOf)
        o = last + step * (k + 1)
      } else if (last !== undefined) o = last + k + 1
      else if (hi !== undefined) o = hi - (n - k)
      else o = k
      puts.push({ key: keys[i + k], o, v: items[i + k] })
      next.set(keys[i + k], { o, ref: items[i + k] })
    }
    last = next.get(keys[j - 1])!.o
    i = j
  }
  return { full: false, puts, dels, next }
}

/** Order records read back from storage. */
export function byOrder<T extends { o: number }>(records: T[]): T[] {
  return records.sort((a, b) => a.o - b.o)
}
