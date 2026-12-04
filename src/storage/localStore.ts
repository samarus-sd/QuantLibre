// Local-first storage in the browser (IndexedDB). Nothing leaves the user's machine.
// - files:    drawing bytes keyed by SHA-256 (immutable sources, deduplicated)
// - projects: the project "head" — everything except the big lists (small, written on every change)
// - records:  the big lists as one record per item, key [projectId, list, itemKey]: measurement lines
//             (L), the action log (H), undo (U) and redo (R) steps. A change writes only the items it
//             touched (see recordSync.ts), not the whole project.
// - meta:     small settings (last opened project)
// A head of another format (an earlier one kept the whole project in one record) is refused, not converted:
// it stays as it is and can be deleted.
import { type HistoryEntry, type MeasureLine, type Project, SCHEMA_VERSION } from '../core/model'
import type { UndoLog, UndoStep } from '../core/project'
import { repairProject } from '../core/exchange'
import { projectName } from '../core/names'
import { t } from '../i18n'
import { byOrder, type SavedList, syncList } from './recordSync'

const DB_NAME = 'quantlibre'
/** 2 — the "records" store. */
const DB_VERSION = 2
/** Format of a project head: 2 — lists in "records". */
const HEAD_FORMAT = 2

type ListKind = 'L' | 'H' | 'U' | 'R'
interface StoredRecord {
  p: string
  k: ListKind
  key: string
  o: number
  v: unknown
}
type Head = Omit<Project, 'lines' | 'history'> & { _v: number; _lines: number; _undoRev?: number }

/** What storage holds for the project saved last (mirrors the records, so the next save is a diff). */
interface Synced {
  id: string
  lists: Record<ListKind, SavedList>
  /** History entries have no ids: their record keys. */
  histKey: WeakMap<object, string>
  histSeq: number
}

const range = (p: string, k?: ListKind) => (k ? IDBKeyRange.bound([p, k], [p, k, []]) : IDBKeyRange.bound([p], [p, []]))

export interface LoadedProject {
  project: Project
  undo?: UndoLog
  /** Records that were invalid and dropped, texts cut to the limits: reported to the user. */
  repaired?: { dropped: number; clipped: number }
}

function repaired(r: { project: Project; dropped: number; clipped: number }): LoadedProject {
  return { project: r.project, repaired: r.dropped || r.clipped ? { dropped: r.dropped, clipped: r.clipped } : undefined }
}

export interface StoredFile {
  id: string // sha-256 hex
  name: string
  size: number
  addedAt: string
  data: ArrayBuffer
}

export interface ProjectSummary {
  id: string
  name: string
  updatedAt: string
  drawings: number
  lines: number
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
}

export class LocalStore {
  private db!: IDBDatabase
  private synced?: Synced
  /** Saves run one after another: each one is a diff against the previous one. */
  private queue: Promise<void> = Promise.resolve()

  async open(): Promise<void> {
    const r = indexedDB.open(DB_NAME, DB_VERSION)
    r.onupgradeneeded = () => {
      const db = r.result
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' })
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' })
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta')
      if (!db.objectStoreNames.contains('records')) db.createObjectStore('records', { keyPath: ['p', 'k', 'key'] })
    }
    this.db = await req(r)
    // another tab (or a newer version of the app) upgrades the database: let it, do not block
    this.db.onversionchange = () => this.db.close()
    // Ask the browser not to evict our data under storage pressure (best effort).
    try {
      await navigator.storage?.persist?.()
    } catch {
      /* not critical */
    }
  }

  /** Close the connection (after pending saves). */
  async close(): Promise<void> {
    await this.queue
    this.db.close()
  }

  private store(name: string, mode: IDBTransactionMode = 'readonly'): IDBObjectStore {
    return this.db.transaction(name, mode).objectStore(name)
  }

  // ------------------------------------------------------------ files
  async putFile(name: string, data: ArrayBuffer): Promise<StoredFile> {
    const id = await sha256Hex(data)
    const existing = await this.getFileMeta(id)
    if (existing) return existing
    const rec: StoredFile = { id, name, size: data.byteLength, addedAt: new Date().toISOString(), data }
    await req(this.store('files', 'readwrite').put(rec))
    return rec
  }

  async getFile(id: string): Promise<StoredFile | undefined> {
    return req(this.store('files').get(id))
  }

  /** Ids (SHA-256) of all stored files — keys only, the bytes are not read. */
  async fileIds(): Promise<Set<string>> {
    return new Set((await req(this.store('files').getAllKeys())) as string[])
  }

  private async getFileMeta(id: string): Promise<StoredFile | undefined> {
    return this.getFile(id)
  }

  async deleteFile(id: string): Promise<void> {
    await req(this.store('files', 'readwrite').delete(id))
  }

  // ------------------------------------------------------------ projects
  /**
   * Save the project and its undo history in one transaction (they always match each other). Only
   * what changed since the previous save of this project is written.
   */
  saveProject(p: Project, undo?: UndoLog): Promise<void> {
    const run = this.queue.then(() => this.writeProject(p, undo))
    this.queue = run.catch(() => undefined)
    return run
  }

  private async writeProject(p: Project, undo?: UndoLog): Promise<void> {
    const prev = this.synced?.id === p.id ? this.synced : undefined
    const histKey = prev?.histKey ?? new WeakMap<object, string>()
    let histSeq = prev?.histSeq ?? 0
    const hk = (e: HistoryEntry) => {
      let k = histKey.get(e)
      if (!k) {
        k = (histSeq++).toString(36).padStart(9, '0')
        histKey.set(e, k)
      }
      return k
    }
    const steps = (k: ListKind, list: readonly UndoStep[]) => syncList(prev?.lists[k], list, e => e.id)
    const sync = {
      L: syncList(prev?.lists.L, p.lines, l => l.id),
      H: syncList(prev?.lists.H, p.history, hk),
      U: steps('U', undo?.undo ?? []),
      R: steps('R', undo?.redo ?? [])
    }
    const { lines, history: _history, ...rest } = p
    const head: Head = { ...rest, _v: HEAD_FORMAT, _lines: lines.length, _undoRev: undo?.rev }
    const tx = this.db.transaction(['projects', 'records', 'meta'], 'readwrite')
    tx.objectStore('projects').put(head)
    const rec = tx.objectStore('records')
    for (const k of ['L', 'H', 'U', 'R'] as const) {
      const sy = sync[k]
      if (sy.full) rec.delete(range(p.id, k))
      else for (const itemKey of sy.dels) rec.delete([p.id, k, itemKey])
      for (const x of sy.puts) rec.put({ p: p.id, k, key: x.key, o: x.o, v: x.v } satisfies StoredRecord)
    }
    const meta = tx.objectStore('meta')
    meta.put(p.id, 'lastProjectId')
    try {
      await done(tx)
    } catch (e) {
      this.synced = undefined // storage state unknown: the next save writes everything
      throw e
    }
    this.synced = { id: p.id, lists: { L: sync.L.next, H: sync.H.next, U: sync.U.next, R: sync.R.next }, histKey, histSeq }
  }

  /** The project and its saved undo history; undefined — no such project. */
  async loadProject(id: string): Promise<LoadedProject | undefined> {
    await this.queue
    const head = (await req(this.store('projects').get(id))) as (Head & { lines?: unknown }) | undefined
    if (!head) return undefined
    if (head._v !== HEAD_FORMAT) {
      if (this.synced?.id === id) this.synced = undefined
      const v = typeof head.schema === 'number' ? head.schema : '?'
      throw new Error(t('val.project', { path: 'schema', what: t('val.older', { v, min: SCHEMA_VERSION }) }))
    }
    const store = this.db.transaction('records').objectStore('records')
    const read = (k: ListKind) => req(store.getAll(range(id, k))).then(r => byOrder(r as StoredRecord[]))
    const [L, H, U, R] = await Promise.all([read('L'), read('H'), read('U'), read('R')])
    const { _v: _f, _lines: _n, _undoRev, ...rest } = head
    const fixed = repairProject({ ...rest, lines: L.map(r => r.v), history: H.map(r => r.v) })
    const project = fixed.project
    const undo: UndoLog | undefined =
      _undoRev === undefined ? undefined : { projectId: id, rev: _undoRev, undo: U.map(r => r.v as UndoStep), redo: R.map(r => r.v as UndoStep) }
    // mirror of the records, tied to the objects the app will hold (validation makes new ones)
    const oOf = new Map(L.map(r => [r.key, r.o]))
    const lines: SavedList = new Map()
    project.lines.forEach((l: MeasureLine) => {
      const o = oOf.get(l.id)
      if (o !== undefined) lines.set(l.id, { o, ref: l })
    })
    const histKey = new WeakMap<object, string>()
    const history: SavedList = new Map()
    let histSeq = 0
    project.history.forEach((e, i) => {
      const r = H[i]
      histKey.set(e, r.key)
      history.set(r.key, { o: r.o, ref: e })
      histSeq = Math.max(histSeq, (parseInt(r.key, 36) || 0) + 1)
    })
    const stepList = (rs: StoredRecord[]): SavedList => new Map(rs.map(r => [r.key, { o: r.o, ref: r.v }]))
    // records dropped by validation (broken references) are not mirrored: the next save rewrites the lists
    const exact = lines.size === L.length && project.history.length === H.length && !fixed.dropped && !fixed.clipped
    this.synced = exact ? { id, lists: { L: lines, H: history, U: stepList(U), R: stepList(R) }, histKey, histSeq } : undefined
    return { ...repaired(fixed), undo }
  }

  async listProjects(): Promise<ProjectSummary[]> {
    const all = (await req(this.store('projects').getAll())) as (Head & { lines?: unknown[] })[]
    return all
      .map(p => ({
        id: p.id,
        name: projectName(p as unknown as Project),
        updatedAt: p.updatedAt,
        drawings: p.drawings.length,
        lines: p._v === HEAD_FORMAT ? p._lines : (p.lines?.length ?? 0)
      }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  async deleteProject(id: string): Promise<void> {
    await this.queue
    const tx = this.db.transaction(['projects', 'records', 'meta'], 'readwrite')
    tx.objectStore('projects').delete(id)
    tx.objectStore('records').delete(range(id))
    tx.objectStore('meta').delete(`undo:${id}`)
    tx.objectStore('meta').delete(sheetViewsKey(id))
    await done(tx)
    if (this.synced?.id === id) this.synced = undefined
  }

  // ------------------------------------------------------------ meta
  async getMeta<T>(key: string): Promise<T | undefined> {
    return req(this.store('meta').get(key))
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    await req(this.store('meta', 'readwrite').put(value, key))
  }

  async usage(): Promise<{ usage: number; quota: number } | undefined> {
    const e = await navigator.storage?.estimate?.()
    return e ? { usage: e.usage ?? 0, quota: e.quota ?? 0 } : undefined
  }
}

/** Meta key of a project's last view of each sheet (kept per browser, deleted with the project). */
export const sheetViewsKey = (projectId: string) => `sheetViews:${projectId}`

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', data)
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** Debounced autosave of the project together with its undo history (taken at the same moment). */
export function autosaver(
  store: LocalStore,
  undoLog: () => UndoLog | undefined,
  delayMs = 400,
  events: { onError?: (e: Error) => void; onRecovered?: () => void; onSaved?: (p: Project) => void } = {}
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: { p: Project; log?: UndoLog } | undefined
  let failing = false
  const flush = async () => {
    if (timer) clearTimeout(timer)
    timer = undefined
    const x = pending
    pending = undefined
    if (!x) return
    try {
      await store.saveProject(x.p, x.log)
      events.onSaved?.(x.p)
      if (failing) {
        failing = false
        events.onRecovered?.()
      }
    } catch (e) {
      // not lost: saved again with the next change (or the next flush) unless a newer state came
      pending ??= x
      if (!failing) events.onError?.(e as Error)
      failing = true
    }
  }
  return {
    schedule(p: Project) {
      pending = { p, log: undoLog() }
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => void flush(), delayMs)
    },
    flush,
    /** Forget a change not saved yet (the project is no longer edited here). */
    drop() {
      if (timer) clearTimeout(timer)
      timer = undefined
      pending = undefined
    }
  }
}
