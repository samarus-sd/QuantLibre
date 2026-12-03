// The error log: what went wrong while importing, calculating, exporting, opening drawings and saving, kept for
// the user to read later (a status message is gone in seconds). Per browser, the last entries only, in
// localStorage; the same message again within a minute counts as a repeat instead of a new entry.

export type LogArea = 'import' | 'export' | 'calc' | 'drawing' | 'storage' | 'app'
export type LogLevel = 'error' | 'warn'

export interface LogEntry {
  /** ISO time of the first occurrence. */
  at: string
  /** ISO time of the last repeat. */
  last?: string
  area: LogArea
  level: LogLevel
  message: string
  /** Technical detail (an exception's text). */
  detail?: string
  /** The project it happened in. */
  project?: string
  /** Times it happened. */
  count?: number
}

export const LOG_MAX = 200
const KEY = 'quantlibre.errorLog'
const SEEN_KEY = 'quantlibre.errorLogSeen'
const AREAS: LogArea[] = ['import', 'export', 'calc', 'drawing', 'storage', 'app']
const REPEAT_MS = 60_000

interface Storage {
  getItem(k: string): string | null
  setItem(k: string, v: string): void
  removeItem(k: string): void
}

const clip = (s: unknown, n: number) => String(s ?? '').slice(0, n)

/** Entries read back from storage: anything malformed is dropped. */
export function parseLog(raw: string | null): LogEntry[] {
  if (!raw) return []
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(v)) return []
  const out: LogEntry[] = []
  for (const e of v.slice(-LOG_MAX) as Partial<LogEntry>[]) {
    if (!e || typeof e !== 'object' || typeof e.at !== 'string' || typeof e.message !== 'string' || !AREAS.includes(e.area as LogArea)) continue
    out.push({
      at: clip(e.at, 40),
      ...(typeof e.last === 'string' ? { last: clip(e.last, 40) } : {}),
      area: e.area as LogArea,
      level: e.level === 'warn' ? 'warn' : 'error',
      message: clip(e.message, 2000),
      ...(typeof e.detail === 'string' && e.detail ? { detail: clip(e.detail, 4000) } : {}),
      ...(typeof e.project === 'string' && e.project ? { project: clip(e.project, 200) } : {}),
      ...(typeof e.count === 'number' && e.count > 1 ? { count: Math.min(1e9, Math.floor(e.count)) } : {})
    })
  }
  return out
}

export class ErrorLog {
  private list: LogEntry[]
  private seen: number
  private listeners = new Set<() => void>()

  constructor(private readonly storage: Storage | undefined = safeStorage(), private readonly now: () => Date = () => new Date()) {
    this.list = parseLog(this.read(KEY))
    this.seen = Number(this.read(SEEN_KEY)) || 0
  }

  get entries(): readonly LogEntry[] {
    return this.list
  }

  /** Entries (and repeats) added since the user last opened the log. */
  get unseen(): number {
    let n = 0
    for (const e of this.list) if (Date.parse(e.last ?? e.at) > this.seen) n++
    return n
  }

  add(area: LogArea, message: string, opts: { level?: LogLevel; detail?: unknown; project?: string } = {}): void {
    const at = this.now()
    const level = opts.level ?? 'error'
    const detail = opts.detail === undefined ? undefined : clip(opts.detail instanceof Error ? (opts.detail.stack ?? opts.detail.message) : opts.detail, 4000)
    const prev = this.list.at(-1)
    // compared as kept: a long message is stored cut, and its repeats must still be counted
    if (prev && prev.message === clip(message, 2000) && prev.area === area && at.getTime() - Date.parse(prev.last ?? prev.at) < REPEAT_MS) {
      prev.count = (prev.count ?? 1) + 1
      prev.last = at.toISOString()
    } else {
      this.list.push({
        at: at.toISOString(),
        area,
        level,
        message: clip(message, 2000),
        ...(detail ? { detail } : {}),
        ...(opts.project ? { project: clip(opts.project, 200) } : {})
      })
      if (this.list.length > LOG_MAX) this.list.splice(0, this.list.length - LOG_MAX)
    }
    this.save()
  }

  /** Whether the log already holds this message (for problems that persist across sessions, logged once). */
  has(area: LogArea, message: string, project?: string): boolean {
    const m = clip(message, 2000)
    const pr = project ? clip(project, 200) : undefined
    return this.list.some(e => e.area === area && e.message === m && e.project === pr)
  }

  /** The user has read the log. */
  markSeen(): void {
    this.seen = this.now().getTime()
    this.write(SEEN_KEY, String(this.seen))
    this.emit()
  }

  clear(): void {
    this.list = []
    this.save()
  }

  /** The log as text, for a bug report. */
  toText(): string {
    return this.list
      .map(e => `${e.at}${e.count ? ` (×${e.count}, last ${e.last})` : ''} [${e.level}] ${e.area}${e.project ? ` · ${e.project}` : ''}: ${e.message}${e.detail ? `\n    ${e.detail.replace(/\n/g, '\n    ')}` : ''}`)
      .join('\n')
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private save() {
    this.write(KEY, JSON.stringify(this.list))
    this.emit()
  }

  private emit() {
    for (const fn of this.listeners) fn()
  }

  private read(k: string): string | null {
    try {
      return this.storage?.getItem(k) ?? null
    } catch {
      return null
    }
  }

  private write(k: string, v: string) {
    try {
      this.storage?.setItem(k, v)
    } catch {
      // storage full or off: the log lives on in memory for this tab
    }
  }
}

function safeStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}
