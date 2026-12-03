import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ProjectLock, type ProjectLockEvents } from '../src/storage/projectLock'

/** Web Locks of one browser, shared by the "tabs" of a test (exclusive locks, a queue per name). */
class FakeLocks {
  /** A grant that arrives although the wait was aborted (the browser granted it first). */
  ignoreAbort = false
  private held = new Set<string>()
  private queue = new Map<string, (() => void)[]>()

  request(name: string, opts: { ifAvailable?: boolean; signal?: AbortSignal }, cb: (lock: unknown) => unknown): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const grant = () => {
        this.held.add(name)
        Promise.resolve(cb({ name })).then(
          v => {
            this.held.delete(name)
            this.queue.get(name)?.shift()?.()
            resolve(v)
          },
          reject
        )
      }
      if (!this.held.has(name)) return grant()
      if (opts.ifAvailable) return void Promise.resolve(cb(null)).then(resolve, reject)
      const q = this.queue.get(name) ?? []
      this.queue.set(name, q)
      q.push(grant)
      opts.signal?.addEventListener('abort', () => {
        if (this.ignoreAbort) return
        const i = q.indexOf(grant)
        if (i < 0) return
        q.splice(i, 1)
        reject(new Error('aborted'))
      })
    })
  }

  async query() {
    return { held: [...this.held].map(name => ({ name })) }
  }
}

const tick = (ms = 20) => new Promise(r => setTimeout(r, ms))

function tab(over: Partial<ProjectLockEvents> = {}) {
  const ev = { editable: [] as string[], saved: [] as number[], handovers: 0 }
  const lock = new ProjectLock({
    onEditable: id => void ev.editable.push(id),
    onSaved: (_id, rev) => void ev.saved.push(rev),
    onHandover: async () => void ev.handovers++,
    ...over
  })
  return { lock, ev }
}

describe('one tab edits a project', () => {
  const open: ProjectLock[] = []
  beforeEach(() => vi.stubGlobal('navigator', { locks: new FakeLocks() }))
  afterEach(() => {
    for (const l of open.splice(0)) l.close()
    vi.unstubAllGlobals()
  })
  const make = (over?: Partial<ProjectLockEvents>) => {
    const t = tab(over)
    open.push(t.lock)
    return t
  }

  it('the first tab edits, the second only shows it and edits once the first lets go', async () => {
    const a = make()
    const b = make()
    expect(a.lock.supported).toBe(true)
    expect(await a.lock.open('p1')).toBe('edit')
    expect(await b.lock.open('p1')).toBe('view')
    expect(b.lock.editing).toBe(false)
    expect(await b.lock.lockedElsewhere('p1')).toBe(true)
    expect(await a.lock.lockedElsewhere('p1')).toBe(false)
    // another project in the first tab: the second gets the first project
    expect(await a.lock.open('p2')).toBe('edit')
    await tick()
    expect(b.ev.editable).toEqual(['p1'])
    expect(b.lock.editing).toBe(true)
  })

  it('saves of the editing tab reach the tabs that show the project', async () => {
    const a = make()
    const b = make()
    const c = make()
    await a.lock.open('p1')
    await b.lock.open('p1')
    await c.lock.open('p2')
    a.lock.announceSaved('p1', 7)
    await tick()
    expect(b.ev.saved).toEqual([7])
    expect(c.ev.saved).toEqual([]) // another project
    expect(a.ev.saved).toEqual([]) // not to itself
  })

  it('"Edit here": the editing tab saves, hands the project over and waits for it again', async () => {
    const a = make()
    const b = make()
    await a.lock.open('p1')
    await b.lock.open('p1')
    b.lock.requestHandover()
    await tick()
    expect(a.ev.handovers).toBe(1)
    expect(a.lock.editing).toBe(false)
    expect(b.ev.editable).toEqual(['p1'])
    // and back when the second tab closes
    b.lock.close()
    await tick()
    expect(a.ev.editable).toEqual(['p1'])
  })

  it('a lock granted after its wait ended is let go, the lock of the project shown stays', async () => {
    const locks = new FakeLocks()
    locks.ignoreAbort = true
    vi.stubGlobal('navigator', { locks })
    const a = make()
    const b = make()
    const c = make()
    await a.lock.open('A')
    expect(await b.lock.open('A')).toBe('view')
    // b opens B while still waiting for A; A is granted to b only after that
    expect(await b.lock.open('B')).toBe('edit')
    await a.lock.open('X')
    await tick()
    expect(b.ev.editable).toEqual([])
    expect(b.lock.editing).toBe(true)
    // B is still held by b, A is free
    expect(await c.lock.lockedElsewhere('B')).toBe(true)
    expect(await c.lock.open('A')).toBe('edit')
  })

  it('the tab that shows the project knows the latest change of the editing tab', async () => {
    const a = make()
    const b = make()
    await a.lock.open('p1')
    await b.lock.open('p1')
    a.lock.announceChanged('p1', 5)
    a.lock.announceChanged('p1', 6)
    a.lock.announceSaved('p1', 5)
    await tick()
    expect(b.lock.lastAnnounced).toBe(6)
    expect(b.ev.saved).toEqual([5])
    await b.lock.open('p2')
    expect(b.lock.lastAnnounced).toBe(0)
  })

  it('without Web Locks every tab edits, as before', async () => {
    vi.stubGlobal('navigator', {})
    const a = make()
    const b = make()
    expect(a.lock.supported).toBe(false)
    expect(await a.lock.open('p1')).toBe('edit')
    expect(await b.lock.open('p1')).toBe('edit')
    expect(await b.lock.lockedElsewhere('p1')).toBe(false)
  })
})
