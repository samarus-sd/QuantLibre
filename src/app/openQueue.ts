// Opening drawings one at a time. The engine shows one drawing; requests arrive from clicks on the tree,
// the table, revisions, undo/redo and the start of the app, often while another drawing is opening.
// Rules: one open at a time; a request for the drawing being opened joins it; of the requests that arrive
// meanwhile only the newest is kept (the others resolve without opening anything). Pure: no DOM, no engine.

export interface OpenRequest<O> {
  id: string
  layoutId?: string
  interactive: boolean
  /** Open other content for this drawing (an older revision): never joined with a regular open. */
  override?: O
}

export class OpenQueue<O> {
  private current?: { id: string; done: Promise<void>; override: boolean }
  private waiting?: OpenRequest<O> & { resolve: () => void }
  private settling = false

  /**
   * @param run   opens a drawing (the queue awaits it; its errors are the caller's)
   * @param joined called when a request joined the open of the same drawing, after that open finished (the
   *   request resolves once what it returns does)
   * @param superseding called when the open in progress is superseded (a newer request waits, or `settle`):
   *   what it still waits for can give way
   */
  constructor(
    private readonly run: (r: OpenRequest<O>) => Promise<void>,
    private readonly joined: (r: OpenRequest<O>) => void | Promise<void> = () => undefined,
    private readonly superseding: () => void = () => undefined
  ) {}

  /** A drawing is being opened. */
  get busy(): boolean {
    return !!this.current
  }

  /** A newer request, or `settle`, waits for the open in progress: what that open still does can stop. */
  get superseded(): boolean {
    return !!this.waiting || this.settling
  }

  request(r: OpenRequest<O>): Promise<void> {
    const c = this.current
    if (c && c.id === r.id && !r.override && !c.override) return c.done.then(() => this.joined(r))
    if (c) {
      this.waiting?.resolve() // superseded by this newer request
      const p = new Promise<void>(resolve => (this.waiting = { ...r, resolve }))
      this.superseding()
      return p
    }
    const done = this.run(r).finally(() => {
      this.current = undefined
      const next = this.waiting
      this.waiting = undefined
      if (next) void this.request(next).then(next.resolve, next.resolve)
    })
    this.current = { id: r.id, done, override: !!r.override }
    return done
  }

  /** Drop the waiting request (it resolves without opening) and wait for the open in progress. */
  async settle(): Promise<void> {
    this.waiting?.resolve()
    this.waiting = undefined
    if (!this.current) return
    this.settling = true
    this.superseding()
    try {
      while (this.current) await this.current.done.catch(() => undefined)
    } finally {
      this.settling = false
    }
  }
}
