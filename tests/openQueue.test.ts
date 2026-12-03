import { describe, expect, it } from 'vitest'

import { OpenQueue, type OpenRequest } from '../src/app/openQueue'

/** A queue whose opens finish when the test says so. */
function setup() {
  const started: string[] = []
  const joined: string[] = []
  const finish = new Map<string, () => void>()
  const q = new OpenQueue<string>(
    r =>
      new Promise<void>(resolve => {
        const name = r.override ? `${r.id}@${r.override}` : r.id
        started.push(name)
        finish.set(name, resolve)
      }),
    r => joined.push(`${r.id}:${r.layoutId ?? ''}`)
  )
  const open = (id: string, extra: Partial<OpenRequest<string>> = {}) => q.request({ id, interactive: true, ...extra })
  const end = async (name: string) => {
    finish.get(name)!()
    await new Promise(r => setTimeout(r, 0))
  }
  return { q, open, end, started, joined }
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
    await b
    await end('A')
    await settled
    expect(started).toEqual(['A'])
    expect(q.busy).toBe(false)
  })
})
