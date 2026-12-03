import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'

import { projectFromJson, projectToJson } from '../src/core/exchange'
import { buildPackage, readPackage } from '../src/core/package'
import { emptyProject, ProjectStore } from '../src/core/project'

async function sha(data: Uint8Array) {
  const h = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>)
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('')
}

describe('project package', () => {
  it('round trip: project and drawings come back, checked by hash', async () => {
    const dwg = new Uint8Array([65, 67, 49, 48, 49, 56, 1, 2, 3])
    const st = new ProjectStore(emptyProject('Pkg'))
    const h = await sha(dwg)
    st.addDrawing({ name: 'A-101.dwg', fileId: h, size: dwg.byteLength })
    const zip = buildPackage(projectToJson(st.project), [{ sha256: h, name: 'A-101.dwg', data: dwg }])
    const back = await readPackage(zip)
    expect(projectFromJson(back.projectJson).drawings[0].fileId).toBe(h)
    expect([...back.files[0].data]).toEqual([...dwg])
    expect(back.files[0].name).toBe('A-101.dwg')
  })

  it('a changed drawing file is rejected', async () => {
    const dwg = new Uint8Array([1, 2, 3])
    const h = await sha(dwg)
    const manifest = { format: 'quantlibre-package', version: 1, createdAt: '', files: [{ path: `drawings/${h}.dwg`, sha256: h, name: 'x.dwg', size: 3 }] }
    const zip = zipSync({ 'project.json': strToU8('{}'), 'manifest.json': strToU8(JSON.stringify(manifest)), [`drawings/${h}.dwg`]: new Uint8Array([9, 9, 9]) })
    await expect(readPackage(zip)).rejects.toThrow()
  })

  it('unknown entries are ignored; paths outside drawings/ or not a zip are rejected', async () => {
    const manifest = { format: 'quantlibre-package', version: 1, createdAt: '', files: [{ path: '../evil.dwg', sha256: 'x', name: 'e', size: 1 }] }
    const zip = zipSync({ 'project.json': strToU8('{}'), 'manifest.json': strToU8(JSON.stringify(manifest)), 'readme.txt': strToU8('hi') })
    await expect(readPackage(zip)).rejects.toThrow()
    await expect(readPackage(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow()
  })
})
