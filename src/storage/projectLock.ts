// One tab edits a project at a time. Projects live in this browser's IndexedDB and every tab saves the
// project it has open; two tabs editing one project would overwrite each other's changes (the last save
// wins). The tab that opens a project first holds a Web Lock named after it and edits; another tab opening
// the same project shows it read only, takes the changes the editing tab saves (BroadcastChannel), and
// becomes the editing tab when the lock is free: the other tab closed, opened another project, or handed
// the project over ("Edit here"). Without Web Locks (old browsers) every tab edits, as before.
//
// The editing tab tells the others the change counter (`Project.rev`) of every change it makes, before it is
// saved. A tab that gets the lock knows which state it must load: a tab closed right after a change may
// still be writing it when its lock is let go, and loading an older state would lose that change.

const LOCK_PREFIX = 'quantlibre:project:'
const CHANNEL = 'quantlibre:projects'

export type LockState = 'edit' | 'view'

type Message = { type: 'saved'; id: string; rev: number } | { type: 'changed'; id: string; rev: number } | { type: 'handover'; id: string }

export interface ProjectLockEvents {
  /** This tab may edit the project now (the lock it waited for is granted). */
  onEditable(projectId: string): void
  /** Another tab saved the project this tab shows read only. */
  onSaved(projectId: string, rev: number): void
  /**
   * Another tab asks to edit the project this tab edits: save what is pending and stop editing; the lock is
   * released once this resolves (and this tab waits for it again).
   */
  onHandover(projectId: string): Promise<void>
}

interface LockManagerLike {
  request(name: string, opts: { ifAvailable?: boolean; signal?: AbortSignal }, cb: (lock: unknown) => unknown): Promise<unknown>
  query?(): Promise<{ held?: { name?: string }[] }>
}

export class ProjectLock {
  private readonly locks: LockManagerLike | undefined
  private readonly chan: BroadcastChannel | undefined
  /** The project this tab shows. */
  private current?: string
  /** The lock this tab holds, and how to let it go. */
  private held?: { id: string; release: () => void }
  /** The lock this tab waits for. */
  private waiting?: { id: string; abort: AbortController }
  /** The latest change counter another tab announced for the project shown here. */
  private announced = 0

  constructor(private ev: ProjectLockEvents) {
    const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManagerLike }) : undefined
    this.locks = nav?.locks
    this.chan = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL) : undefined
    if (this.chan) this.chan.onmessage = e => void this.message(e.data as Message)
  }

  /** Locks between tabs work in this browser. */
  get supported(): boolean {
    return !!this.locks
  }

  /** Whether this tab edits the project it shows. */
  get editing(): boolean {
    return !this.locks || (!!this.current && this.held?.id === this.current)
  }

  /**
   * The change counter of the latest change another tab made to the project shown here (0 — none heard): the
   * state a tab taking over must find in storage.
   */
  get lastAnnounced(): number {
    return this.announced
  }

  /**
   * Show a project in this tab: `edit` — no other tab edits it (this one does now), `view` — another tab
   * does; this tab waits and is told (`onEditable`) when it may edit.
   */
  async open(projectId: string): Promise<LockState> {
    if (this.current === projectId && this.editing) return 'edit'
    this.release()
    this.current = projectId
    if (!this.locks) return 'edit'
    const release = await this.acquire(projectId, false)
    if (this.current !== projectId) {
      // another project was opened meanwhile: this lock is not needed
      release?.()
      return 'view'
    }
    if (release) {
      this.hold(projectId, release)
      return 'edit'
    }
    this.wait(projectId)
    return 'view'
  }

  /** Stop showing the project (another one is opened): its lock is let go, a wait for it ends. */
  release(): void {
    this.letGo()
    this.waiting?.abort.abort()
    this.waiting = undefined
    this.current = undefined
    this.announced = 0
  }

  /** Stop taking part (tests, a closed app): the lock is let go and no messages are heard. */
  close(): void {
    this.release()
    this.chan?.close()
  }

  /** Tell the tabs showing the project read only that a new state of it is saved. */
  announceSaved(projectId: string, rev: number): void {
    this.post({ type: 'saved', id: projectId, rev })
  }

  /** Tell the other tabs the change counter of a change made here (before it is saved). */
  announceChanged(projectId: string, rev: number): void {
    this.post({ type: 'changed', id: projectId, rev })
  }

  /** Ask the tab editing the project this tab shows to hand it over. */
  requestHandover(): void {
    if (this.current && !this.editing) this.post({ type: 'handover', id: this.current })
  }

  /** A tab other than this one edits the project (to refuse deleting or replacing it from here). */
  async lockedElsewhere(projectId: string): Promise<boolean> {
    if (!this.locks?.query) return false
    if (this.held?.id === projectId) return false
    try {
      const q = await this.locks.query()
      return !!q.held?.some(l => l.name === LOCK_PREFIX + projectId)
    } catch {
      return false
    }
  }

  private post(m: Message): void {
    try {
      this.chan?.postMessage(m)
    } catch {
      /* the channel is closed: nothing to tell */
    }
  }

  private async message(m: Message): Promise<void> {
    if (!m || typeof m !== 'object' || typeof m.id !== 'string' || m.id !== this.current) return
    if ((m.type === 'saved' || m.type === 'changed') && Number.isFinite(m.rev) && !this.editing) {
      this.announced = Math.max(this.announced, m.rev)
      if (m.type === 'saved') this.ev.onSaved(m.id, m.rev)
    }
    if (m.type === 'handover' && this.held?.id === m.id) {
      try {
        await this.ev.onHandover(m.id)
      } finally {
        if (this.current === m.id && this.held?.id === m.id) {
          this.letGo()
          this.wait(m.id)
        }
      }
    }
  }

  /** Keep a granted lock. Only one is held: one held before (should not happen) is let go first. */
  private hold(projectId: string, release: () => void): void {
    if (this.held && this.held.release !== release) this.held.release()
    this.held = { id: projectId, release }
  }

  private letGo(): void {
    this.held?.release()
    this.held = undefined
  }

  /** Wait for the lock of the project; once granted this tab edits it. */
  private wait(projectId: string): void {
    const abort = new AbortController()
    this.waiting = { id: projectId, abort }
    void this.acquire(projectId, true, abort.signal).then(release => {
      if (this.waiting?.abort === abort) this.waiting = undefined
      if (!release) return
      // granted for a project no longer shown (the wait was ended meanwhile): let it go at once, without
      // touching the lock of the project shown now
      if (abort.signal.aborted || this.current !== projectId) return release()
      this.hold(projectId, release)
      this.ev.onEditable(projectId)
    })
  }

  /**
   * The lock, once granted: resolves with the function that lets it go (the lock is kept until it is called);
   * undefined when it is not available, or the wait was aborted.
   */
  private acquire(projectId: string, wait: boolean, signal?: AbortSignal): Promise<(() => void) | undefined> {
    return new Promise(resolve => {
      this.locks!
        .request(LOCK_PREFIX + projectId, wait ? { signal } : { ifAvailable: true }, lock => {
          if (!lock) return resolve(undefined)
          return new Promise<void>(release => resolve(() => release()))
        })
        .catch(() => resolve(undefined))
    })
  }
}
