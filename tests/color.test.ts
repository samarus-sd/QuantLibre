import { describe, expect, it } from 'vitest'
import { parseHexColor } from '../src/ui/dialogs'

describe('parseHexColor', () => {
  it('accepts six hex digits with or without #, any case, spaces around', () => {
    expect(parseHexColor('#7A3E9D')).toBe('#7a3e9d')
    expect(parseHexColor('7a3e9d')).toBe('#7a3e9d')
    expect(parseHexColor('  #00838F ')).toBe('#00838f')
  })
  it('refuses anything else', () => {
    for (const s of ['', '#', '#fff', '#12345', '#1234567', 'red', '#gg0000', 'rgb(1,2,3)']) expect(parseHexColor(s)).toBeNull()
  })
})
