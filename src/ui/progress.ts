// Progress panel over the drawing view: opening a drawing (stages, bar, elapsed time) and other
// long operations (indeterminate bar with a message). Text via i18n, DOM via h().
import { OPEN_STAGES, type OpenProgress, type OpenStage } from '../cad/engine'
import { fmt } from '../core/units'
import { t } from '../i18n'
import { h, replace } from './dom'
import { icon } from './icons'


export class ProgressPanel {
  private t0 = 0
  private timer: ReturnType<typeof setInterval> | undefined
  private value = 0
  private stage: OpenStage | undefined
  private withStages = false
  private readonly title = h('div', { class: 'pg-title' })
  private readonly stages = h('ol', { class: 'pg-stages' })
  private readonly fill = h('div', { class: 'pg-fill' })
  private readonly bar = h('div', { class: 'pg-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' }, this.fill)
  private readonly meta = h('div', { class: 'pg-meta' })
  private readonly sub = h('div', { class: 'pg-sub' })

  constructor(private readonly el: HTMLElement) {
    replace(el, h('div', { class: 'pg-card', role: 'status', 'aria-live': 'polite' }, this.title, this.stages, this.bar, h('div', { class: 'pg-foot' }, this.sub, this.meta)))
  }

  /** Opening a drawing: stages and a bar driven by {@link update}. */
  open(title: string): void {
    this.start(title, true)
  }

  /** Any other long operation: a message and an indeterminate bar. */
  busy(message: string): void {
    if (!this.el.hidden && this.withStages) {
      // inside an open (e.g. loading external references): keep the stages, show the message below
      this.sub.textContent = message
      return
    }
    this.start(message, false)
  }

  /**
   * The engine reports one percentage for the whole pipeline; it hardly moves while the DWG is
   * parsed, so that stage shows a running bar. Stages never go back; the bar never shrinks.
   */
  update(p: OpenProgress): void {
    if (!this.withStages) return
    const cur = this.stage ? OPEN_STAGES.indexOf(this.stage) : -1
    if (OPEN_STAGES.indexOf(p.stage) > cur) {
      this.stage = p.stage
      this.renderStages()
    }
    const stage = this.stage ?? p.stage
    if (stage === 'render') this.value = Math.max(this.value, 97)
    else if (stage === 'convert' && p.percent !== undefined) this.value = Math.max(this.value, Math.min(95, p.percent * 0.95))
    this.renderBar(stage === 'convert' || stage === 'render')
    this.renderTime()
  }

  hide(): void {
    this.el.hidden = true
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }

  private start(title: string, stages: boolean): void {
    this.withStages = stages
    this.value = 0
    this.stage = stages ? 'read' : undefined
    this.t0 = performance.now()
    this.title.textContent = title
    this.sub.textContent = ''
    this.stages.hidden = !stages
    if (stages) this.renderStages()
    this.renderBar(false)
    this.renderTime()
    this.el.hidden = false
    if (this.timer) clearInterval(this.timer)
    this.timer = setInterval(() => this.renderTime(), 250)
  }

  private renderStages(): void {
    const cur = this.stage ? OPEN_STAGES.indexOf(this.stage) : -1
    replace(
      this.stages,
      ...OPEN_STAGES.map((s, i) =>
        h('li', { class: i < cur ? 'done' : i === cur ? 'cur' : '' }, i < cur ? icon('check', 'ico xs') : h('span', { class: 'pg-dot' }), t(`progress.${s}`))
      )
    )
  }

  private renderBar(known: boolean): void {
    this.bar.classList.toggle('indeterminate', !known)
    this.fill.style.width = known ? `${this.value.toFixed(1)}%` : ''
    if (known) this.bar.setAttribute('aria-valuenow', String(Math.round(this.value)))
    else this.bar.removeAttribute('aria-valuenow')
  }

  private renderTime(): void {
    const s = (performance.now() - this.t0) / 1000
    const pct = this.withStages && this.value > 0 ? `${Math.round(this.value)} % · ` : ''
    this.meta.textContent = `${pct}${t('progress.elapsed', { s: fmt(s, 1) })}`
  }
}
