// Totals "A → B": the group totals at two moments side by side — two releases of the project, a release and now,
// or two revisions of a drawing (what its measurements gave before each later revision was added). Pure.
import { intlLocale, t } from '../i18n'
import type { DrawingRef, GroupKind, GroupTotal, Project } from './model'
import { drawingTitle, groupName } from './names'
import { buildXlsx, type XValue, XS } from './xlsx'

/** A moment whose group totals can be compared. */
export interface TotalsSource {
  /** Stable key in a list of sources: "now", "release:<id>", "rev:<drawingId>:<revisionId>". */
  key: string
  label: string
  totals: GroupTotal[]
  /** The source covers one drawing only (its measurements), not the whole project. */
  drawingId?: string
}

export interface TotalsRow {
  groupId: string
  name: string
  kind: GroupKind
  /** Accepted totals then and now; absent — the group had no total at that moment (not there, or not measured). */
  from?: number
  to?: number
  /** Not accepted after a revision (not in the totals above). */
  fromPending: number
  toPending: number
  /** to − from (a missing side counts as 0). */
  diff: number
  /** diff / from, when from is not 0. */
  share?: number
}

/**
 * The totals of two moments group by group: in the order of the later one, then the groups only the earlier one
 * had. Groups with nothing on either side are left out. The group's current name is used when it still exists.
 */
export function compareTotals(from: readonly GroupTotal[], to: readonly GroupTotal[], current?: Pick<Project, 'groups'>): TotalsRow[] {
  const a = new Map(from.map(x => [x.groupId, x]))
  const b = new Map(to.map(x => [x.groupId, x]))
  const order = [...to.map(x => x.groupId), ...from.map(x => x.groupId).filter(id => !b.has(id))]
  const rows: TotalsRow[] = []
  for (const id of order) {
    const x = a.get(id)
    const y = b.get(id)
    const ref = (y ?? x)!
    const g = current?.groups.find(gr => gr.id === id)
    const fv = x?.value
    const tv = y?.value
    if (!fv && !tv && !x?.pending && !y?.pending) continue
    const diff = (tv ?? 0) - (fv ?? 0)
    rows.push({
      groupId: id,
      name: g ? groupName(g) : ref.name,
      kind: g?.kind ?? ref.kind,
      from: fv,
      to: tv,
      fromPending: x?.pending ?? 0,
      toPending: y?.pending ?? 0,
      diff,
      share: fv ? diff / fv : undefined
    })
  }
  return rows
}

/**
 * What the report can compare: the project now and its releases; and for each drawing with several revisions,
 * every revision — the current one as it is now, an earlier one as it was just before the next was added.
 * `now` gives the totals of the project now (or of one drawing).
 */
export function totalsSources(p: Pick<Project, 'drawings' | 'releases'>, now: (drawingId?: string) => GroupTotal[], drawingIds?: readonly string[]): TotalsSource[] {
  const out: TotalsSource[] = [{ key: 'now', label: t('totals.now'), totals: now() }]
  for (const r of [...(p.releases ?? [])].reverse()) out.push({ key: `release:${r.id}`, label: t('totals.release', { label: r.label, date: new Date(r.createdAt).toLocaleDateString(intlLocale()) }), totals: r.totals })
  for (const d of p.drawings) {
    if (drawingIds && !drawingIds.includes(d.id)) continue
    out.push(...revisionSources(d, () => now(d.id)))
  }
  return out
}

/** The revisions of a drawing as moments to compare, latest first (none for a drawing never revised). */
export function revisionSources(d: DrawingRef, now: () => GroupTotal[]): TotalsSource[] {
  const revs = d.revisions ?? []
  if (revs.length < 2) return []
  const cur = revs.findIndex(r => r.id === d.currentRevisionId)
  const curIdx = cur < 0 ? revs.length - 1 : cur
  const out: TotalsSource[] = []
  for (let i = revs.length - 1; i >= 0; i--) {
    const r = revs[i]
    const totals = i === curIdx ? now() : revs[i + 1]?.before
    if (!totals) continue
    out.push({
      key: `rev:${d.id}:${r.id}`,
      label: t(i === curIdx ? 'totals.revisionNow' : 'totals.revision', { name: drawingTitle(d), label: r.label }),
      totals,
      drawingId: d.id
    })
  }
  return out
}

/**
 * The default pair: the previous and current revision of the given drawing when it has them, else the last release
 * and now, else the two latest revisions of any one drawing (never revisions of two drawings).
 */
export function defaultPair(sources: readonly TotalsSource[], drawingId?: string): [TotalsSource, TotalsSource] | undefined {
  const revsOf = (id: string) => sources.filter(s => s.drawingId === id)
  const own = drawingId ? revsOf(drawingId) : []
  if (own.length >= 2) return [own[1], own[0]]
  const now = sources.find(s => s.key === 'now')
  const release = sources.find(s => s.key.startsWith('release:'))
  if (now && release) return [release, now]
  for (const id of new Set(sources.map(s => s.drawingId).filter((x): x is string => !!x))) {
    const revs = revsOf(id)
    if (revs.length >= 2) return [revs[1], revs[0]]
  }
  return undefined
}

/** The report as an .xlsx file: one sheet, numbers as numbers. */
export function totalsXlsx(fromLabel: string, toLabel: string, rows: readonly TotalsRow[], title: string): Uint8Array {
  const head: XValue[] = [t('col.group'), t('col.unit'), fromLabel, toLabel, t('totals.col.diff'), t('totals.col.share'), t('totals.col.pendingFrom'), t('totals.col.pendingTo')].map(v => ({ v: v as string, s: XS.header }))
  const body: XValue[][] = rows.map(r => [
    r.name,
    t(`unit.${r.kind}`),
    r.from === undefined ? null : { v: r6(r.from), s: XS.exact },
    r.to === undefined ? null : { v: r6(r.to), s: XS.exact },
    { v: r6(r.diff), s: XS.exact },
    r.share === undefined ? null : { v: Math.round(r.share * 10000) / 100, s: XS.num2 },
    r.fromPending ? { v: r6(r.fromPending), s: XS.exact } : null,
    r.toPending ? { v: r6(r.toPending), s: XS.exact } : null
  ])
  return buildXlsx([{ name: t('totals.sheet'), rows: [[{ v: title, s: XS.title }], [], head, ...body], cols: [34, 8, 16, 16, 14, 10, 16, 16], freeze: { rows: 3 }, filterRow: 3 }], { title })
}

const r6 = (v: number) => Math.round(v * 1e6) / 1e6
