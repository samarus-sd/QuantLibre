import { describe, expect, it } from 'vitest'

import { folderKindTotals } from '../src/core/quantities'

describe('folder totals in the groups tree', () => {
  it('adds up the groups of one unit, one total per unit in the usual order', () => {
    const groups = [
      { id: 'w', kind: 'length' as const },
      { id: 'f1', kind: 'area' as const },
      { id: 'f2', kind: 'area' as const },
      { id: 'd', kind: 'count' as const }
    ]
    const totals = new Map([
      ['f1', 12.5],
      ['f2', 7.5],
      ['w', 30]
    ])
    expect(folderKindTotals(groups, totals)).toEqual([
      { kind: 'area', total: 20, groups: 2 },
      { kind: 'length', total: 30, groups: 1 },
      { kind: 'count', total: 0, groups: 1 }
    ])
    expect(folderKindTotals([], totals)).toEqual([])
  })
})
