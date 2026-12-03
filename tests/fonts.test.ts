import { afterEach, describe, expect, it } from 'vitest'

import type { CadFont } from '../src/cad/engine'
import { DEFAULT_FONT_SETTINGS, fontNameOfFile, loadFontSettings, parseFontTable, replacementMap, writeFontTable } from '../src/app/fonts'
import { fontKey, spelledFontMapping } from '../src/cad/fontNames'

const store = new Map<string, string>()
;(globalThis as unknown as { localStorage: Pick<Storage, 'getItem' | 'setItem'> }).localStorage = {
  getItem: k => store.get(k) ?? null,
  setItem: (k, v) => void store.set(k, v)
}
afterEach(() => store.clear())

const f = (name: string, status: CadFont['status'], kind?: CadFont['kind']): CadFont => ({ name, status, kind })

describe('font replacements', () => {
  const available = new Set(['arial', 'simplex', 'romans', 'myfont'])

  it('missing fonts get the default of their kind, never a font of another script', () => {
    const m = replacementMap([f('swissk', 'missing', 'ttf'), f('romantic', 'missing', 'shx'), f('gothic', 'missing'), f('arial', 'loaded', 'ttf')], available, DEFAULT_FONT_SETTINGS)
    expect(m).toEqual({ swissk: 'arial', romantic: 'simplex', gothic: 'arial' })
  })

  it('a font once replaced stays replaced in the session: no redraw loop, no redraw between drawings', () => {
    const replaced = new Map<string, string>()
    const first = replacementMap([f('arialbd', 'missing', 'ttf')], available, DEFAULT_FONT_SETTINGS, replaced)
    // after the redraw the engine reports the font as waiting for the replacement
    const second = replacementMap([f('arialbd', 'waiting', 'ttf')], available, DEFAULT_FONT_SETTINGS, replaced)
    expect(second).toEqual(first)
    // another drawing with its own missing font: the map only grows
    expect(replacementMap([f('swissk', 'missing', 'ttf')], available, DEFAULT_FONT_SETTINGS, replaced)).toEqual({ arialbd: 'arial', swissk: 'arial' })
    // the user's choice still wins over a default decided before
    expect(replacementMap([], available, { ...DEFAULT_FONT_SETTINGS, map: { arialbd: 'myfont' } }, replaced).arialbd).toBe('myfont')
    expect(replacementMap([f('arialbd', 'waiting', 'ttf')], available, DEFAULT_FONT_SETTINGS)).toEqual({ arialbd: 'arial' })
    // a font that can still be loaded is not replaced while waiting
    expect(replacementMap([f('romans', 'waiting', 'shx')], available, DEFAULT_FONT_SETTINGS)).toEqual({})
  })

  it("the user's choice wins; unavailable replacements are not given to the engine", () => {
    const s = { ...DEFAULT_FONT_SETTINGS, map: { swissk: 'myfont', other: 'nowhere' }, defaultShx: 'nowhere' }
    const m = replacementMap([f('swissk', 'missing', 'ttf'), f('romantic', 'missing', 'shx')], available, s)
    expect(m).toEqual({ swissk: 'myfont' })
  })

  it('settings from storage are checked; bad values fall back to defaults', () => {
    store.set('quantlibre.fonts', JSON.stringify({ source: 'browser', map: { ok: 'arial', '<b>': 'x', y: 42 }, defaultTtf: '../../etc', defaultShx: 'romans' }))
    expect(loadFontSettings()).toEqual({ source: 'browser', map: { ok: 'arial' }, defaultTtf: 'arial', defaultShx: 'romans' })
    store.set('quantlibre.fonts', 'not json')
    expect(loadFontSettings()).toEqual(DEFAULT_FONT_SETTINGS)
  })

  it('font name from a file name', () => {
    expect(fontNameOfFile('C:\\Fonts\\RomanS.SHX')).toBe('romans')
    expect(fontNameOfFile('swissk.ttf')).toBe('swissk')
  })
})

describe('replacements for every spelling of a font', () => {
  it('a spelling in another case or with the file extension gets the replacement of its font', () => {
    const m = spelledFontMapping({ 'arial black': 'arial', romantic: 'simplex' }, ['Arial Black', 'ROMANTIC.TTF', 'Romans.shx', 'swis721 cn bt'])
    expect({ ...m }).toEqual({
      'arial black': 'arial',
      romantic: 'simplex',
      'Arial Black': 'arial',
      'ROMANTIC.TTF': 'simplex',
      ROMANTIC: 'simplex'
    })
  })

  it('font names from drawings cannot reach the object prototype', () => {
    const m = spelledFontMapping({ constructor: 'arial' }, ['__proto__', 'toString', 'CONSTRUCTOR'])
    expect(Object.getPrototypeOf(m)).toBeNull()
    expect(m.CONSTRUCTOR).toBe('arial')
    expect(m.toString).toBeUndefined()
    expect(Object.keys(m).sort()).toEqual(['CONSTRUCTOR', 'constructor'])
  })

  it('font key: no folder, no extension, lower case', () => {
    expect(fontKey('C:/Fonts/Swis721 Cn BT.TTF')).toBe('swis721 cn bt')
    expect(fontKey(undefined)).toBe('')
  })

  it('one rule for font names in the app and in the engine, spaces around included', () => {
    for (const raw of ['romans.shx ', ' RomanS.SHX', 'C:/Fonts/romans.shx  ', 'romans'])
      expect([fontKey(raw), fontNameOfFile(raw)], raw).toEqual(['romans', 'romans'])
  })
})

describe('replacement table file', () => {
  it('reads "font;replacement" lines as in acad.fmp: folders, extensions and case do not matter', () => {
    const t = parseFontTable('﻿# team table\r\nromans__.ttf;ROMANS.SHX\r\n\r\nC:/Fonts/GOTHIC.TTF ; verdana.ttf\nArial Black;arial\n')
    expect(t).toEqual({ map: { romans__: 'romans', gothic: 'verdana', 'arial black': 'arial' }, skipped: 0, overflow: 0 })
  })

  it('skips lines that are not two valid names, a font replaced by itself and prototype names', () => {
    const t = parseFontTable('just a name\n;arial\nromans;\narial;arial\n__proto__;arial\nfoo;constructor\nbad<name>;arial\nok;simplex')
    expect({ ...t.map }).toEqual({ ok: 'simplex' })
    expect(Object.getPrototypeOf(t.map)).toBe(Object.prototype)
    expect(t.skipped).toBe(7)
  })

  it('takes at most 5000 entry lines and reports the rest apart from skipped lines', () => {
    const t = parseFontTable(Array.from({ length: 5003 }, (_, i) => `f${i};arial`).join('\n'))
    expect(Object.keys(t.map)).toHaveLength(5000)
    expect(t.skipped).toBe(0)
    expect(t.overflow).toBe(3)
  })

  it('empty lines and comments do not count toward the limit', () => {
    const t = parseFontTable('\n'.repeat(5000) + '# note\n'.repeat(10) + 'a;b\n')
    expect({ ...t.map }).toEqual({ a: 'b' })
    expect(t.skipped).toBe(0)
    expect(t.overflow).toBe(0)
  })

  it('writes a sorted table that reads back the same', () => {
    const map = { romantic: 'romant', gothic: 'verdana', 'arial black': 'arial' }
    const text = writeFontTable(map)
    expect(text).toBe('arial black;arial\ngothic;verdana\nromantic;romant\n')
    expect(parseFontTable(text)).toEqual({ map, skipped: 0, overflow: 0 })
  })

  it('settings from storage drop prototype names', () => {
    store.set('quantlibre.fonts', '{"map":{"__proto__":"arial","constructor":"arial","gothic":"verdana"}}')
    expect({ ...loadFontSettings().map }).toEqual({ gothic: 'verdana' })
  })
})
