// The demo project served with the app (public/demo/) must open with the current code: a package of an older
// schema would be refused, so a change of the data model needs the demo package made again.
import { describe, expect, it } from 'vitest'

import { projectChecks } from '../src/core/checks'
import { projectFromJson } from '../src/core/exchange'
import { SCHEMA_VERSION } from '../src/core/model'
import { readPackage } from '../src/core/package'
import { calcFor } from '../src/core/workbook'

const DEMO = new URL('../public/demo/demo-office.quantlibre', import.meta.url)

/** The package bytes (node:fs through a dynamic import: the project has no Node type declarations). */
async function demoBytes(): Promise<Uint8Array> {
  const fs = 'node:fs'
  const { readFileSync } = (await import(/* @vite-ignore */ fs)) as { readFileSync(path: URL): Uint8Array }
  return new Uint8Array(readFileSync(DEMO))
}

describe('demo project', () => {
  it('opens as a package of the current schema, with its drawings', async () => {
    const pkg = await readPackage(await demoBytes())
    const p = projectFromJson(pkg.projectJson)
    expect(p.schema).toBe(SCHEMA_VERSION)
    expect(p.drawings.length).toBeGreaterThan(0)
    // every drawing of the project is in the package
    const files = new Set(pkg.files.map(f => f.sha256))
    for (const d of p.drawings) expect(files.has(d.fileId)).toBe(true)
    // a vector PDF too, measured in the scale regions its viewports state
    const pdf = p.drawings.find(d => d.name.toLowerCase().endsWith('.pdf'))
    expect(pdf).toBeDefined()
    const regions = (p.scaleRegions ?? []).filter(r => r.drawingId === pdf!.id && r.source === 'viewport')
    expect(regions.length).toBeGreaterThan(1)
    expect(p.lines.filter(l => l.drawingId === pdf!.id && l.scaleRegionId).length).toBeGreaterThan(5)
  })

  it('has measurements in folders and no errors or warnings', async () => {
    const p = projectFromJson((await readPackage(await demoBytes())).projectJson)
    expect(p.lines.length).toBeGreaterThan(100)
    expect(p.groupFolders.length).toBeGreaterThan(1)
    expect(projectChecks(p).filter(c => c.severity !== 'info')).toEqual([])
    const total = calcFor(p).total()
    expect(total).toBeGreaterThan(0)
  })

  it('counts by object on the DWG drawings: the drawing highlights the counted objects, not markers', async () => {
    const p = projectFromJson((await readPackage(await demoBytes())).projectJson)
    const counts = new Set(p.groups.filter(g => g.kind === 'count').map(g => g.id))
    // the PDF is counted by points (markers)
    const dwg = new Set(p.drawings.filter(d => d.name.toLowerCase().endsWith('.dwg')).map(d => d.id))
    const lines = p.lines.filter(l => counts.has(l.groupId) && l.method !== 'manual' && dwg.has(l.drawingId))
    expect(lines.length).toBeGreaterThan(100)
    // what the drawing looks the object up by: the path of one counted object, the block of "all such blocks"
    const found = (l: (typeof lines)[number]) => {
      const ref = l.objects?.[0]
      if (l.method === 'count') return !!ref?.path.length && l.points.length === 1
      if (l.method === 'count-same') return !!ref?.blockName
      return false
    }
    expect(lines.filter(l => !found(l)).map(l => `${l.method} ${l.id}`)).toEqual([])
  })
})
