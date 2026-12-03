// Cache of parsed DWG files (the LibreDWG result before conversion), in its own IndexedDB database.
// Opening a drawing again skips the parse: on a 1.4 MB sample sheet the parse is ~1.6 s of ~2.6 s, reading the
// cached result is a fraction of that. Keyed by the SHA-256 of the file and the parser version (an
// update of the parser invalidates everything). Least recently used entries are dropped beyond a limit.
// It is a cache: any failure just means parsing as usual.

const DB = 'quantlibre-parse-cache'
const MAX_ENTRIES = 12
/** Total size of the cached drawings' files; the parsed data is a few times larger. */
const MAX_BYTES = 150 * 1048576

interface Entry {
  key: string
  usedAt: number
  bytes: number
}

let dbp: Promise<IDBDatabase | undefined> | undefined

function open(): Promise<IDBDatabase | undefined> {
  dbp ??= new Promise(resolve => {
    try {
      const r = indexedDB.open(DB, 1)
      r.onupgradeneeded = () => {
        r.result.createObjectStore('parsed')
        r.result.createObjectStore('entries', { keyPath: 'key' })
      }
      r.onsuccess = () => {
        r.result.onversionchange = () => r.result.close()
        resolve(r.result)
      }
      r.onerror = () => resolve(undefined)
      r.onblocked = () => resolve(undefined)
    } catch {
      resolve(undefined)
    }
  })
  return dbp
}

const done = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })

export async function cacheKey(data: ArrayBuffer, version: string): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', data)
  return `${version}:${[...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('')}`
}

export async function getParsed<T>(key: string): Promise<T | undefined> {
  const db = await open()
  if (!db) return undefined
  try {
    const tx = db.transaction(['parsed', 'entries'], 'readwrite')
    const value = await new Promise<T | undefined>((resolve, reject) => {
      const r = tx.objectStore('parsed').get(key)
      r.onsuccess = () => resolve(r.result as T | undefined)
      r.onerror = () => reject(r.error)
    })
    if (value !== undefined) {
      const er = tx.objectStore('entries').get(key)
      er.onsuccess = () => {
        const e = er.result as Entry | undefined
        if (e) tx.objectStore('entries').put({ ...e, usedAt: Date.now() })
      }
    }
    await done(tx)
    return value
  } catch {
    return undefined
  }
}

/** Store a parse result (cloned now, so later changes to it do not matter); drop the oldest beyond the limit. */
export async function putParsed(key: string, value: unknown, bytes: number): Promise<void> {
  const db = await open()
  if (!db) return
  try {
    const tx = db.transaction(['parsed', 'entries'], 'readwrite')
    tx.objectStore('parsed').put(value, key)
    const entries = tx.objectStore('entries')
    entries.put({ key, usedAt: Date.now(), bytes } satisfies Entry)
    const all = await new Promise<Entry[]>((resolve, reject) => {
      const r = entries.getAll()
      r.onsuccess = () => resolve(r.result as Entry[])
      r.onerror = () => reject(r.error)
    })
    // the newest stay while within the number and the size; the drawing just parsed always stays
    let total = bytes
    let kept = 1
    const old = all
      .filter(e => e.key !== key)
      .sort((a, b) => b.usedAt - a.usedAt)
      .filter(e => {
        if (kept < MAX_ENTRIES && total + e.bytes <= MAX_BYTES) {
          kept++
          total += e.bytes
          return false
        }
        return true
      })
    for (const e of old) {
      tx.objectStore('parsed').delete(e.key)
      entries.delete(e.key)
    }
    await done(tx)
  } catch {
    /* quota or a closed database: the cache is optional */
  }
}

/** Number of cached drawings and their file sizes. */
export async function cacheInfo(): Promise<{ count: number; bytes: number }> {
  const db = await open()
  if (!db) return { count: 0, bytes: 0 }
  const all = await new Promise<Entry[]>(resolve => {
    const r = db.transaction('entries').objectStore('entries').getAll()
    r.onsuccess = () => resolve(r.result as Entry[])
    r.onerror = () => resolve([])
  })
  return { count: all.length, bytes: all.reduce((s, e) => s + e.bytes, 0) }
}

export async function clearParsed(): Promise<void> {
  const db = await open()
  if (!db) return
  const tx = db.transaction(['parsed', 'entries'], 'readwrite')
  tx.objectStore('parsed').clear()
  tx.objectStore('entries').clear()
  await done(tx)
}
