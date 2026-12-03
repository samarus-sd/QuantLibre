import { afterEach, describe, expect, it } from 'vitest'

import { projectFromJson, projectToJson, quantitiesCsv } from '../src/core/exchange'
import { groupName, projectName, zoneCategoryName } from '../src/core/names'
import { emptyProject, ProjectStore } from '../src/core/project'
import { setLocale } from '../src/i18n'

afterEach(() => setLocale('en'))

describe('app-generated names follow the UI language', () => {
  it('new project, groups and standard zone categories', () => {
    setLocale('ru')
    const st = new ProjectStore(emptyProject())
    const g = st.addGroup('area')
    const p = st.project
    expect(projectName(p)).toBe('Новый проект')
    expect(groupName(st.group(g.id)!)).toBe('Площадь 1')
    expect(p.zoneCategories.map(zoneCategoryName)).toEqual(['Этаж', 'Помещение'])

    setLocale('en')
    expect(projectName(p)).toBe('New project')
    expect(groupName(st.group(g.id)!)).toBe('Area 1')
    expect(p.zoneCategories.map(zoneCategoryName)).toEqual(['Floor', 'Room'])

    setLocale('es')
    expect(groupName(st.group(g.id)!)).toBe('Área 1')
    expect(p.zoneCategories.map(zoneCategoryName)).toEqual(['Planta', 'Estancia'])
  })

  it('names typed by the user are kept as they are', () => {
    const st = new ProjectStore(emptyProject('Mall C4'))
    const g = st.addGroup('count', 'DB-500X150')
    setLocale('ru')
    expect(projectName(st.project)).toBe('Mall C4')
    expect(groupName(st.group(g.id)!)).toBe('DB-500X150')
  })

  it('renaming removes the marker; undo brings it back', () => {
    const st = new ProjectStore(emptyProject())
    const g = st.addGroup('length')
    st.updateGroup(g.id, { name: 'Cable tray' })
    st.rename('Retail fit-out')
    setLocale('ru')
    expect(groupName(st.group(g.id)!)).toBe('Cable tray')
    expect(projectName(st.project)).toBe('Retail fit-out')
    st.undo()
    st.undo()
    expect(groupName(st.group(g.id)!)).toBe('Длина 1')
    expect(projectName(st.project)).toBe('Новый проект')
  })

  it('a colour change keeps the generated name', () => {
    const st = new ProjectStore(emptyProject())
    const g = st.addGroup('area')
    st.updateGroup(g.id, { color: '#000000' })
    setLocale('es')
    expect(groupName(st.group(g.id)!)).toBe('Área 1')
  })

  it('the group window: create with style, then edit name, colour and marker in one undo step', () => {
    const st = new ProjectStore(emptyProject())
    const g = st.addGroup('count', undefined, undefined, { color: '#123456', marker: { shape: 'square', size: 20 } })
    expect(st.group(g.id)).toMatchObject({ color: '#123456', marker: { shape: 'square', size: 20 }, autoName: { n: 1 } })
    const steps = st.undoLabels().length
    st.updateGroup(g.id, { name: groupName(g), color: '#123456', marker: { shape: 'square', size: 20 } })
    expect(st.undoLabels()).toHaveLength(steps) // nothing changed: no step, generated name kept
    st.updateGroup(g.id, { name: 'Sockets', color: '#000000', marker: { shape: 'circle', size: 14 } })
    expect(st.undoLabels()).toHaveLength(steps + 1)
    expect(st.group(g.id)).toMatchObject({ name: 'Sockets', color: '#000000', marker: { shape: 'circle', size: 14 } })
    expect(st.group(g.id)!.autoName).toBeUndefined()
    st.undo()
    expect(st.group(g.id)).toMatchObject({ color: '#123456', marker: { shape: 'square', size: 20 }, autoName: { n: 1 } })
    // a marker is only for count groups
    const a = st.addGroup('area', undefined, undefined, { marker: { shape: 'square', size: 20 } })
    expect(st.group(a.id)!.marker).toBeUndefined()
  })

  it('markers survive export / import', () => {
    const st = new ProjectStore(emptyProject())
    const g = st.addGroup('count')
    const back = projectFromJson(projectToJson(st.project))
    setLocale('ru')
    expect(projectName(back)).toBe('Новый проект')
    expect(groupName(back.groups.find(x => x.id === g.id)!)).toBe('Счёт 1')
  })

  it('a user name that looks like a default stays a user name', () => {
    const st = new ProjectStore(emptyProject('Area 5'))
    const g = st.addGroup('area', 'Area 5')
    const back = projectFromJson(projectToJson(st.project))
    setLocale('ru')
    expect(projectName(back)).toBe('Area 5')
    expect(groupName(back.groups.find(x => x.id === g.id)!)).toBe('Area 5')
  })

  it('CSV uses display names', () => {
    const st = new ProjectStore(emptyProject())
    const d = st.addDrawing({ name: 'a.dwg', fileId: 'f', size: 1, insUnits: 6 })
    const g = st.addGroup('count')
    st.addLine({ groupId: g.id, drawingId: d.id, layoutId: 'M', layoutName: 'Model', method: 'count', points: [{ x: 0, y: 0 }], rawValue: 1 })
    setLocale('es')
    const csv = quantitiesCsv(st.project)
    expect(csv).toContain(';Planta;Estancia;')
    expect(csv).toContain('Recuento 1;Recuento;1;')
  })
})
