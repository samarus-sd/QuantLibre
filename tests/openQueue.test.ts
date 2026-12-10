import { describe, expect, it } from 'vitest'

import { OpenQueue, type OpenRequest } from '../src/app/openQueue'

/** A queue whose opens finish when the test says so. */
function setup() {
  const started: string[] = []
  const joined: string[] = []
  let superseding = 0
  const finish = new Map<string, () => void>()
  const q = new OpenQueue<string>(
    r =>
      new Promise<void>(resolve => {
        const name = r.override ? `${r.id}@${r.override}` : r.id
        started.push(name)
        finish.set(name, resolve)
      }),
    r => {
      joined.push(`${r.id}:${r.layoutId ?? ''}`)
    },
    () => superseding++
  )
  const open = (id: string, extra: Partial<OpenRequest<string>> = {}) => q.request({ id, interactive: true, ...extra })
  const end = async (name: string) => {
    finish.get(name)!()
    await new Promise(r => setTimeout(r, 0))
  }
  return { q, open, end, started, joined, superseding: () => superseding }
}

describe('opening drawings one at a time', () => {
  it('a request for the drawing being opened joins it (and switches the sheet afterwards)', async () => {
    const { open, end, started, joined } = setup()
    const a = open('A')
    const again = open('A', { layoutId: 'L2' })
    await end('A')
    await Promise.all([a, again])
    expect(started).toEqual(['A'])
    expect(joined).toEqual(['A:L2'])
  })

  it('of the requests that wait, only the newest is opened; the others resolve without opening', async () => {
    const { q, open, end, started } = setup()
    const a = open('A')
    const b = open('B')
    const c = open('C')
    await end('A')
    await b // superseded: resolved, nothing opened for it
    expect(started).toEqual(['A', 'C'])
    expect(q.busy).toBe(true)
    await end('C')
    await Promise.all([a, c])
    expect(q.busy).toBe(false)
  })

  it('superseded while another drawing waits for the open in progress (not when the same one is asked again)', async () => {
    const { q, open, end, superseding } = setup()
    open('A')
    open('A', { layoutId: 'L2' })
    expect(q.superseded).toBe(false)
    expect(superseding()).toBe(0)
    open('B')
    expect(q.superseded).toBe(true)
    expect(superseding()).toBe(1) // told at once: the open of A may be waiting for something
    await end('A')
    expect(q.superseded).toBe(false)
    await end('B')
    expect(superseding()).toBe(1)
  })

  it('an older revision of the same drawing is not joined with the regular open', async () => {
    const { open, end, started } = setup()
    open('A')
    const old = open('A', { override: 'rev-A' })
    await end('A')
    await end('A@rev-A')
    await old
    expect(started).toEqual(['A', 'A@rev-A'])
  })

  it('settle: the waiting request is dropped, the open in progress awaited (switching the project)', async () => {
    const { q, open, end, started } = setup()
    open('A')
    const b = open('B')
    const settled = q.settle()
    expect(q.superseded).toBe(true) // until the open in progress is over
    await b
    await end('A')
    await settled
    expect(started).toEqual(['A'])
    expect(q.busy).toBe(false)
    expect(q.superseded).toBe(false)
    await q.settle() // nothing in progress: nothing to tell
  })

  it('a joined request resolves once its sheet is shown (a PDF page is converted first)', async () => {
    let shown!: () => void
    const q = new OpenQueue<string>(
      () => Promise.resolve(),
      () => new Promise<void>(resolve => (shown = resolve))
    )
    const first = q.request({ id: 'A', interactive: true })
    let done = false
    const second = q.request({ id: 'A', layoutId: 'page-2', interactive: true }).then(() => (done = true))
    await first
    await Promise.resolve()
    expect(done).toBe(false)
    shown()
    await second
    expect(done).toBe(true)
  })
})
