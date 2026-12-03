// The error log the user reads: kept in storage, repeats folded, malformed stored entries dropped.
import { describe, expect, it } from 'vitest'

import { ErrorLog, LOG_MAX, parseLog } from '../src/app/errorLog'

function memory() {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }
}

describe('error log', () => {
  it('keeps entries across instances and counts a quick repeat once', () => {
    const st = memory()
    let now = Date.parse('2026-12-03T10:00:00Z')
    const log = new ErrorLog(st, () => new Date(now))
    log.add('import', 'bad file', { project: 'P', detail: new Error('boom') })
    now += 10_000
    log.add('import', 'bad file', { project: 'P' })
    expect(log.entries).toHaveLength(1)
    expect(log.entries[0].count).toBe(2)
    now += 120_000
    log.add('import', 'bad file', { project: 'P' })
    expect(log.entries).toHaveLength(2)
    const again = new ErrorLog(st, () => new Date(now))
    expect(again.entries).toHaveLength(2)
    expect(again.entries[0].detail).toContain('boom')
    expect(again.toText()).toContain('[error] import · P: bad file')
  })

  it('a long message (kept cut) is folded into its repeats too', () => {
    const now = Date.parse('2026-12-03T10:00:00Z')
    const log = new ErrorLog(memory(), () => new Date(now))
    const long = 'x'.repeat(5000)
    log.add('app', long)
    log.add('app', long)
    expect(log.entries).toHaveLength(1)
    expect(log.entries[0].count).toBe(2)
  })

  it('knows what it already holds, by area, message and project', () => {
    const log = new ErrorLog(memory())
    log.add('calc', 'Row 1: unknown name x', { level: 'warn', project: 'P' })
    expect(log.has('calc', 'Row 1: unknown name x', 'P')).toBe(true)
    expect(log.has('calc', 'Row 1: unknown name x', 'Q')).toBe(false)
    expect(log.has('import', 'Row 1: unknown name x', 'P')).toBe(false)
  })

  it('counts unseen entries until the log is read, and clears', () => {
    let now = Date.parse('2026-12-03T10:00:00Z')
    const log = new ErrorLog(memory(), () => new Date(now))
    log.add('storage', 'quota')
    expect(log.unseen).toBe(1)
    now += 1000
    log.markSeen()
    expect(log.unseen).toBe(0)
    log.clear()
    expect(log.entries).toHaveLength(0)
  })

  it('keeps the last entries only and drops malformed stored ones', () => {
    let now = 0
    const log = new ErrorLog(memory(), () => new Date((now += 120_000)))
    for (let i = 0; i < LOG_MAX + 5; i++) log.add('app', `e${i}`)
    expect(log.entries).toHaveLength(LOG_MAX)
    expect(log.entries[0].message).toBe('e5')
    const parsed = parseLog(JSON.stringify([{ at: 'x', area: 'nope', message: 'm' }, { at: 'x', area: 'calc', message: 'ok', level: 'odd', count: 1 }, 5, null]))
    expect(parsed).toEqual([{ at: 'x', area: 'calc', level: 'error', message: 'ok' }])
    expect(parseLog('{')).toEqual([])
  })
})
