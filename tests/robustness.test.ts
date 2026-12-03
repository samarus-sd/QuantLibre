import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'

import { arcLength, arcSweep, normAngle } from '../src/core/geometry'
import { projectFromJson, projectToJson, repairProject, validateProject } from '../src/core/exchange'
import { buildPackage, readPackage } from '../src/core/package'
import { emptyProject, ProjectStore } from '../src/core/project'
import { diffDigests, type DrawingDigest, type ObjectDigest, reviewLines } from '../src/core/revisions'

const long = (n: number) => 'x'.repeat(n)

describe('what the store writes, the project validation reads', () => {
  it('every user text through the store stays loadable, however long it was typed', () => {
    const st = new ProjectStore(emptyProject('t'))
    st.rename(long(5000))
    const d = st.addDrawing({ name: 'A.dwg', fileId: 'f1', size: 1 })
    st.setDrawingTitle(d.id, long(5000))
    const g = st.addGroup('area', long(5000))
    st.updateGroup(g.id, { name: long(5000) })
    st.addFolder('group', long(5000))
    st.renameFolder('group', st.project.groupFolders[0].id, long(5000))
    const c = st.addZoneCategory(long(5000))
    const z = st.addZone(c.id, long(5000))
    st.renameZone(c.id, z, long(5000))
    st.renameZoneCategory(c.id, long(5000))
    const l = st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'm', layoutName: 'Model', method: 'points', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], rawValue: 0.5 })
    st.setLineNote(l.id, long(5000))
    st.addView({ name: long(5000).slice(0, 200), drawingId: d.id, layoutId: 'm', box: { minX: 0, minY: 0, maxX: 1, maxY: 1 } })
    st.addRelease(long(5000), long(5000))
    st.addRevision(d.id, { fileId: 'f2', name: 'A.dwg', size: 1 }, { label: long(5000), note: long(5000) })
    // strict validation, as for an imported file
    expect(() => validateProject(JSON.parse(projectToJson(st.project)))).not.toThrow()
  })

  it('a measurement needs a drawing of the project (it may have been deleted meanwhile)', () => {
    const st = new ProjectStore(emptyProject('t'))
    const g = st.addGroup('count')
    expect(() => st.addLine({ groupId: g.id, drawingId: 'gone', layoutId: 'm', layoutName: 'Model', method: 'count', points: [{ x: 0, y: 0 }], rawValue: 1 })).toThrow()
    expect(st.project.lines).toHaveLength(0)
  })
})

describe('loading: one bad record does not lose the project', () => {
  function stored() {
    const st = new ProjectStore(emptyProject('t'))
    const d = st.addDrawing({ name: 'A.dwg', fileId: 'f1', size: 1 })
    const g = st.addGroup('count')
    for (let i = 0; i < 3; i++) st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'm', layoutName: 'Model', method: 'count', points: [{ x: i, y: 0 }], rawValue: 1 })
    return JSON.parse(projectToJson(st.project))
  }

  it('an invalid record is dropped, a too long text cut, and both are counted; an import still rejects them', () => {
    const raw = stored()
    raw.lines[1].points = 'broken'
    raw.lines[2].note = long(2000)
    const r = repairProject(raw)
    expect(r.project.lines).toHaveLength(2)
    expect(r.project.lines[1].note).toHaveLength(500)
    expect([r.dropped, r.clipped]).toEqual([1, 1])
    expect(() => validateProject(raw)).toThrow()
  })

  it('repeated ids: rejected on import, the later copy dropped on load', () => {
    const raw = stored()
    raw.lines[2].id = raw.lines[0].id
    expect(() => validateProject(raw)).toThrow()
    expect(repairProject(raw).project.lines).toHaveLength(2)
  })
})

describe('revisions: changes inside an insert that got a new handle', () => {
  const o = (h: string, hash: string): ObjectDigest => ({ h, type: 'Line', layer: '0', space: 'Model', hash, box: { minX: 0, minY: 0, maxX: 1, maxY: 1 } })
  const dg = (objects: ObjectDigest[]): DrawingDigest => ({ objects, modelSheet: 'Model', viewports: [], sheets: { Model: 'm' } })

  it('the insert is paired as renumbered, its changed child invalidates the measurement on it', () => {
    // insert I → J (same insert, new handle); child 2 changed, child 1 the same
    const prev = dg([o('I', 'ins'), o('I/1', 'a'), o('I/2', 'b')])
    const next = dg([o('J', 'ins'), o('J/1', 'a'), o('J/2', 'b-changed')])
    const diff = diffDigests(prev, next)
    expect(diff.renumbered).toMatchObject({ I: 'J', 'I/1': 'J/1' })
    const line = (path: string[]) => ({ id: path.join('/'), layoutName: 'Model', method: 'object', points: [], objects: [{ path, type: 'Line' }] }) as unknown as Parameters<typeof reviewLines>[0][0]
    const [onChanged, onSame] = reviewLines([line(['I', '2']), line(['I', '1'])], diff, next, () => 0)
    expect(onChanged.status).toBe('invalid')
    expect(onSame.status).toBe('ok')
  })
})

describe('angles from untrusted drawings never hang', () => {
  it('huge and non-finite angles', () => {
    expect(arcLength(1, 0, Infinity)).toBe(0)
    expect(arcLength(1, -Infinity, 0)).toBe(0)
    expect(arcLength(1, 0, 1e300)).toBeLessThanOrEqual(2 * Math.PI)
    expect(arcLength(2, 0, Math.PI)).toBeCloseTo(2 * Math.PI, 12)
    expect(arcLength(1, 0, 2 * Math.PI)).toBeCloseTo(2 * Math.PI, 12)
    expect(arcSweep(0, 0)).toBeCloseTo(2 * Math.PI, 12)
    expect(arcSweep(1e300, -1e300)).toBeLessThanOrEqual(2 * Math.PI)
    expect(normAngle(-Math.PI / 2)).toBeCloseTo(1.5 * Math.PI, 12)
  })
})

describe('package: limits by the bytes actually unpacked', () => {
  /** Set the declared sizes of one entry (local header and central directory) to a small lie. */
  function lie(zip: Uint8Array, name: string, size: number): Uint8Array {
    const out = zip.slice()
    const dv = new DataView(out.buffer)
    const enc = new TextEncoder().encode(name)
    const nameAt = (at: number, len: number) => len === enc.length && enc.every((b, i) => out[at + i] === b)
    for (let i = 0; i + 46 < out.length; i++) {
      const sig = dv.getUint32(i, true)
      if (sig === 0x04034b50 && nameAt(i + 30, dv.getUint16(i + 26, true))) dv.setUint32(i + 22, size, true)
      if (sig === 0x02014b50 && nameAt(i + 46, dv.getUint16(i + 28, true))) dv.setUint32(i + 24, size, true)
    }
    return out
  }

  it('an entry claiming to be small but unpacking larger than the limit is rejected', async () => {
    const big = new Uint8Array(3_000_000) // zeros: compresses to a few KB
    const bomb = zipSync({ 'project.json': [big, { level: 9 }], 'manifest.json': strToU8('{}') })
    await expect(readPackage(lie(bomb, 'project.json', 10), { project: 1_000_000 })).rejects.toThrow()
  })

  it('a regular package still reads; not a zip is rejected', async () => {
    const p = new ProjectStore(emptyProject('Pkg')).project
    const back = await readPackage(buildPackage(projectToJson(p), []))
    expect(projectFromJson(back.projectJson).name).toBe('Pkg')
    await expect(readPackage(new Uint8Array([1, 2, 3, 4, 5]))).rejects.toThrow()
  })
})
