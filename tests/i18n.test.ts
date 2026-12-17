import { afterEach, describe, expect, it } from 'vitest'

import { quantitiesCsv } from '../src/core/exchange'
import { emptyProject, ProjectStore } from '../src/core/project'
import { fmt } from '../src/core/units'
import { detectLocale, engineTexts, getLocale, LOCALES, setLocale, t } from '../src/i18n'
import { en } from '../src/i18n/en'

const placeholders = (s: string) => [...new Set([...s.matchAll(/\{(\w+)(?:\}|, plural,)/g)].map(m => m[1]))].sort()

afterEach(() => setLocale('en'))

describe('i18n', () => {
  it('English is the default', () => {
    expect(detectLocale(null)).toBe('en')
    expect(detectLocale('xx')).toBe('en')
    expect(detectLocale('es')).toBe('es')
    expect(getLocale()).toBe('en')
  })

  for (const [code, loc] of Object.entries(LOCALES)) {
    it(`${code}: every key present, non-empty, same placeholders as English`, () => {
      for (const key of Object.keys(en) as (keyof typeof en)[]) {
        const msg = loc.messages[key]
        expect(msg, `${code}:${key}`).toBeTypeOf('string')
        expect(msg.length, `${code}:${key} is empty`).toBeGreaterThan(0)
        expect(placeholders(msg), `${code}:${key}`).toEqual(placeholders(en[key]))
      }
      expect(Object.keys(loc.messages).sort()).toEqual(Object.keys(en).sort())
    })
  }

  it('translates with parameters and switches language', () => {
    expect(t('lines.total', { n: 3 })).toBe('Total (3)')
    setLocale('es')
    expect(t('lines.total', { n: 3 })).toBe('Total (3)')
    expect(t('kind.count')).toBe('Recuento')
    setLocale('ru')
    expect(t('kind.count')).toBe('Счёт')
  })

  it('the CAD engine gets its own texts in the interface language, without the prefix', () => {
    expect(engineTexts('en')['notification.center.title']).toBe('Notifications')
    expect(engineTexts('ru')['notification.center.title']).toBe('Уведомления')
    expect(engineTexts('es')['message.failedToOpenFile']).toContain('{fileName}')
    // our own `engine.*` keys (coordinate input) are not the engine's
    expect(Object.keys(engineTexts('en')).some(k => k.startsWith('input'))).toBe(false)
  })

  it('CSV numbers use the decimal separator of the interface language', () => {
    const st = new ProjectStore(emptyProject('t'))
    const d = st.addDrawing({ name: 'A.dwg', fileId: 'f', size: 1 })
    const g = st.addGroup('length', 'Walls')
    st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'm', layoutName: 'Model', method: 'manual', points: [{ x: 0, y: 0 }], rawValue: 1.25 })
    expect(quantitiesCsv(st.project)).toContain(';1.25;')
    setLocale('ru')
    expect(quantitiesCsv(st.project)).toContain(';1,25;')
    expect(quantitiesCsv(st.project, {}, '.')).toContain(';1.25;')
  })

  it('plural forms follow the language', () => {
    expect(t('zones.nSelected', { n: 1 })).toBe('1 zone')
    expect(t('zones.nSelected', { n: 3 })).toBe('3 zones')
    setLocale('ru')
    expect([1, 3, 5, 21, 1.5].map(n => t('zones.nSelected', { n }))).toEqual(['1 зона', '3 зоны', '5 зон', '21 зона', '1.5 зоны'])
    expect(t('dlg.removeDrawing.textLines', { name: 'A', n: 1 })).toBe('Убрать «A» из проекта вместе с 1 измерением?')
    setLocale('es')
    expect(t('status.linesDeleted', { n: 1 })).toBe('1 medición eliminada (Ctrl+Z para recuperar)')
    // an exact number wins over the category ("=0 {}" says nothing for none)
    setLocale('en')
    expect(t('tool.room.found', { value: '20', unit: 'm²', group: 'F', n: 0, ms: 5 })).toBe('Room: 20 m² → “F” (5 ms)')
    expect(t('tool.room.found', { value: '20', unit: 'm²', group: 'F', n: 2, ms: 5 })).toBe('Room: 20 m² → “F”, 2 columns as cut-outs (5 ms)')
  })

  it('numbers follow the UI locale', () => {
    expect(fmt(1234.5, 1)).toBe('1,234.5')
    setLocale('ru')
    expect(fmt(1234.5, 1).replace(/\s/g, ' ')).toBe('1 234,5')
    setLocale('es')
    expect(fmt(0.5, 1)).toBe('0,5')
  })

  it('CSV headers and units follow the UI locale', () => {
    setLocale('es')
    const st = new ProjectStore(emptyProject('x'))
    const d = st.addDrawing({ name: 'a.dwg', fileId: 'f', size: 1, insUnits: 6 })
    const g = st.addGroup('count', 'Bocas')
    st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'M', layoutName: 'Model', method: 'count', points: [{ x: 0, y: 0 }], rawValue: 1 })
    const csv = quantitiesCsv(st.project)
    expect(csv).toContain('Grupo;Tipo;Medición;ID de medición')
    expect(csv).toContain('Bocas;Recuento;Total;')
    expect(csv).toContain(';1;1;ud.;')
  })
})
