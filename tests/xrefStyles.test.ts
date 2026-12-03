import { describe, expect, it } from 'vitest'
import { AcDbBlockTableRecord, AcDbDatabase, AcDbMText, AcDbText, AcDbTextStyleTableRecord } from '@mlightcad/data-model'

import { bindXref } from '../src/cad/mlightcad/xref'

function database(): AcDbDatabase {
  const db = new AcDbDatabase()
  db.createDefaultData()
  return db
}

function addStyle(db: AcDbDatabase, name: string, font: string): void {
  db.runDatabaseEdit(`style ${name}`, () => {
    const st = new AcDbTextStyleTableRecord({ name, font, bigFont: '', standardFlag: 0, fixedTextHeight: 0, widthFactor: 1, obliqueAngle: 0, textGenerationFlag: 0, lastHeight: 2.5 } as never)
    db.tables.textStyleTable.add(st)
  })
}

describe('binding an xref copies its text styles', () => {
  it('texts of the xref keep their own style and font, under the xref prefix', () => {
    const host = database()
    addStyle(host, 'NOTES', 'simplex.shx') // a host style of the same name, another font
    host.runDatabaseEdit('xref block', () => {
      const btr = new AcDbBlockTableRecord()
      btr.name = 'PLAN'
      host.tables.blockTable.add(btr)
    })

    const src = database()
    addStyle(src, 'NOTES', 'Arial Black.ttf')
    src.runDatabaseEdit('texts', () => {
      const text = new AcDbText()
      text.textString = 'A'
      text.styleName = 'notes' // style names are not case-sensitive
      const mtext = new AcDbMText()
      mtext.contents = 'B'
      mtext.styleName = 'NOTES'
      src.tables.blockTable.modelSpace.appendEntity([text, mtext])
    })

    const res = bindXref(host, 'PLAN', src)
    expect(res.entities).toBe(2)
    expect(res.styles).toBe(1)
    const copied = host.tables.textStyleTable.getAt('PLAN|NOTES')
    expect(copied?.fileName).toBe(src.tables.textStyleTable.getAt('NOTES')?.fileName)
    expect(copied?.fileName).toMatch(/^arial black/i)
    expect(host.tables.textStyleTable.getAt('NOTES')?.fileName).toMatch(/^simplex/)
    const names = [...host.tables.blockTable.getAt('PLAN')!.newIterator()].map(e => (e as AcDbText | AcDbMText).styleName)
    expect(names).toEqual(['PLAN|NOTES', 'PLAN|NOTES'])
  })
})
