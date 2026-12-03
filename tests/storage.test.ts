import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { Project } from '../src/core/model'
import { emptyProject, ProjectStore } from '../src/core/project'
import { LocalStore } from '../src/storage/localStore'
import { byOrder, type SavedList, syncList } from '../src/storage/recordSync'

// ------------------------------------------------------------------ list sync (pure)

/** Storage simulated as key → {o, v}; returns the list read back in order. */
function applyToStorage(storage: Map<string, { o: number; v: string }>, sync: ReturnType<typeof syncList<string>>): string[] {
  if (sync.full) storage.clear()
  for (const k of sync.dels) storage.delete(k)
  for (const x of sync.puts) storage.set(x.key, { o: x.o, v: x.v })
  return byOrder([...storage.values()]).map(r => r.v)
}

function rng(seed: number) {
  let s = seed >>> 0
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32)
}

describe('list records: order keys', () => {
  it('random inserts, removals, changes: storage reads back the same list; most saves are small', () => {
    const r = rng(7)
    const storage = new Map<string, { o: number; v: string }>()
    let saved: SavedList | undefined
    let list: string[] = Array.from({ length: 50 }, (_, i) => `a${i}`)
    let fulls = 0
    let n = 0
    for (let round = 0; round < 500; round++) {
      list = [...list]
      const op = Math.floor(r() * 4)
      const i = Math.floor(r() * (list.length + 1))
      if (op === 0) list.splice(i, 0, `n${n++}`)
      else if (op === 1 && list.length) list.splice(Math.min(i, list.length - 1), 1)
      else if (op === 2) list.push(`n${n++}`, `n${n++}`)
      else if (op === 3 && list.length > 3 && r() < 0.05) list.reverse()
      // value = key (items are strings), so a "change" is not modelled here
      const sync = syncList(saved, list, v => v)
      if (sync.full) fulls++
      expect(applyToStorage(storage, sync)).toEqual(list)
      saved = sync.next
    }
    expect(fulls).toBeLessThan(60)
  })

  it('a changed item is rewritten with its order key; untouched items are not written', () => {
    const a = [{ id: 'x', v: 1 }, { id: 'y', v: 1 }, { id: 'z', v: 1 }]
    const first = syncList(undefined, a, e => e.id)
    const b = [a[0], { id: 'y', v: 2 }, a[2], { id: 'w', v: 1 }]
    const s = syncList(first.next, b, e => e.id)
    expect(s.full).toBe(false)
    expect(s.dels).toEqual([])
    expect(s.puts.map(p => p.key)).toEqual(['y', 'w'])
    expect(s.puts[0].o).toBe(first.next.get('y')!.o)
  })

  it('inserting many times at the same place eventually rewrites the list, keeping the order', () => {
    const storage = new Map<string, { o: number; v: string }>()
    let list = ['first', 'last']
    let sync = syncList(undefined, list, v => v)
    applyToStorage(storage, sync)
    let full = false
    for (let i = 0; i < 60; i++) {
      list = [...list.slice(0, 1), `x${i}`, ...list.slice(1)]
      sync = syncList(sync.next, list, v => v)
      full ||= sync.full
      expect(applyToStorage(storage, sync)).toEqual(list)
    }
    expect(full).toBe(true)
  })
})

// ------------------------------------------------------------------ IndexedDB (fake-indexeddb in Node)

let dbCount = 0
let puts = 0
const opened: LocalStore[] = []
const realPut = IDBObjectStore.prototype.put
beforeEach(() => {
  puts = 0
  IDBObjectStore.prototype.put = function (...a: Parameters<IDBObjectStore['put']>) {
    puts++
    return realPut.apply(this, a)
  }
})
afterEach(async () => {
  IDBObjectStore.prototype.put = realPut
  for (const s of opened.splice(0)) await s.close()
})

/** A fresh database name per test. */
async function freshStore(): Promise<LocalStore> {
  await new Promise<void>(res => {
    const r = indexedDB.deleteDatabase('quantlibre')
    r.onsuccess = r.onerror = r.onblocked = () => res()
  })
  dbCount++
  return openStore()
}

async function openStore(): Promise<LocalStore> {
  const s = new LocalStore()
  await s.open()
  opened.push(s)
  return s
}

function bigProject(n: number): ProjectStore {
  const st = new ProjectStore(emptyProject('big'))
  const d = st.addDrawing({ name: 'A.dwg', fileId: 'h', size: 1 })
  const g = st.addGroup('area')
  st.apply('seed', p => {
    for (let i = 0; i < n; i++)
      p.lines.push({ id: `l${i}`, groupId: g.id, drawingId: d.id, layoutId: 'L', layoutName: 'Model', method: 'points', points: [{ x: i, y: 0 }, { x: i, y: 1 }, { x: i + 1, y: 1 }], value: 1, rawValue: 1, zones: {}, createdAt: '' })
  })
  return st
}

const plain = (p: Readonly<Project>) => JSON.parse(JSON.stringify(p))

describe('project storage as records', () => {
  it('round trip: project, line order and undo history come back after a "reload"', async () => {
    const local = await freshStore()
    const st = bigProject(300)
    await local.saveProject(st.project as Project, st.undoLog())
    // edits: insert a line in the middle by undoing a delete, rename, add, delete
    st.removeLines(['l100'])
    st.addGroup('count', 'Doors')
    st.undo() // group back out (redo step stays)
    st.undo() // l100 back at its place
    await local.saveProject(st.project as Project, st.undoLog())
    const again = await openStore()
    const loaded = (await again.loadProject(st.project.id))!
    expect(plain(loaded.project)).toEqual(plain(st.project))
    expect(loaded.project.lines[100].id).toBe('l100')
    const st2 = new ProjectStore()
    st2.load(loaded.project, loaded.undo)
    expect(st2.redoLabels()).toEqual(st.redoLabels())
    expect(st2.undoLabels()).toEqual(st.undoLabels())
    st2.redo()
    expect(st2.project.lines.some(l => l.id === 'l100')).toBe(false)
  })

  it('a change writes a few records, not the project', async () => {
    const local = await freshStore()
    const st = bigProject(5000)
    await local.saveProject(st.project as Project, st.undoLog())
    const g = st.project.groups[0]
    st.addLine({ groupId: g.id, drawingId: st.project.drawings[0].id, layoutId: 'L', layoutName: 'Model', method: 'count', points: [{ x: 0, y: 0 }], rawValue: 1 })
    puts = 0
    await local.saveProject(st.project as Project, st.undoLog())
    // head + the new line + its history entry + its undo step + lastProjectId
    expect(puts).toBe(5)
  })

  it('saves run one after another and the last one wins', async () => {
    const local = await freshStore()
    const st = bigProject(10)
    const saves: Promise<void>[] = []
    for (let i = 0; i < 5; i++) {
      st.addGroup('length')
      saves.push(local.saveProject(st.project as Project, st.undoLog()))
    }
    await Promise.all(saves)
    const again = await openStore()
    expect(plain((await again.loadProject(st.project.id))!.project)).toEqual(plain(st.project))
  })

  it('a stored project of an older schema or head format is refused, left as it is, listed and deletable', async () => {
    const local = await freshStore()
    const st = bigProject(20)
    await local.saveProject(st.project as Project, st.undoLog())
    const old = bigProject(3)
    /** Change the stored heads directly, as an older version of the app left them. */
    const db: IDBDatabase = await new Promise((res, rej) => {
      const r = indexedDB.open('quantlibre')
      r.onsuccess = () => res(r.result)
      r.onerror = () => rej(r.error)
    })
    const head = await new Promise<Record<string, unknown>>((res, rej) => {
      const r = db.transaction('projects').objectStore('projects').get(st.project.id)
      r.onsuccess = () => res(r.result)
      r.onerror = () => rej(r.error)
    })
    await new Promise<void>((res, rej) => {
      const tx = db.transaction('projects', 'readwrite')
      tx.objectStore('projects').put({ ...head, schema: 7 })
      tx.objectStore('projects').put({ ...structuredClone(old.project), schema: 4 }) // whole project in one record
      tx.oncomplete = () => res()
      tx.onerror = () => rej(tx.error)
    })
    db.close()
    const again = await openStore()
    await expect(again.loadProject(st.project.id)).rejects.toThrow(/7/)
    await expect(again.loadProject(old.project.id)).rejects.toThrow(/4/)
    expect((await again.listProjects()).map(p => p.lines).sort()).toEqual([20, 3])
    await again.deleteProject(old.project.id)
    expect(await again.loadProject(old.project.id)).toBeUndefined()
  })

  it('deleting a project removes its records', async () => {
    const local = await freshStore()
    const st = bigProject(50)
    await local.saveProject(st.project as Project, st.undoLog())
    await local.deleteProject(st.project.id)
    expect(await local.loadProject(st.project.id)).toBeUndefined()
    expect(await local.listProjects()).toEqual([])
    expect(dbCount).toBeGreaterThan(0)
  })
})
