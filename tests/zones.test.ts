import { describe, expect, it } from 'vitest'

import { projectFromJson, projectToJson, quantitiesCsv } from '../src/core/exchange'
import { emptyProject, matchesZones, NO_ZONE, ProjectStore } from '../src/core/project'

function setup() {
  const st = new ProjectStore(emptyProject('t'))
  const floor = st.project.zoneCategories[0]
  const room = st.project.zoneCategories[1]
  const f1 = st.addZone(floor.id, 'L1')
  const f2 = st.addZone(floor.id, 'L2')
  const d1 = st.addDrawing({ name: 'L1.dwg', fileId: 'a', size: 1 })
  const d2 = st.addDrawing({ name: 'L2.dwg', fileId: 'b', size: 1 })
  const g = st.addGroup('count')
  const line = (drawingId: string) => st.addLine({ groupId: g.id, drawingId, layoutId: 'm', layoutName: 'Model', method: 'count', points: [{ x: 0, y: 0 }], rawValue: 1 })
  return { st, floor, room, f1, f2, d1, d2, g, line }
}

describe('zones', () => {
  it('a new measurement takes the current zones; a locked zone of its drawing wins', () => {
    const { st, floor, f1, f2, d1, d2, line } = setup()
    st.setCurrentZone(floor.id, f1)
    expect(line(d1.id).zones[floor.id]).toBe(f1)
    st.setDrawingZone(d2.id, floor.id, f2, true)
    expect(line(d2.id).zones[floor.id]).toBe(f2)
    // a locked zone cannot be changed on the measurements of the drawing
    const l = st.project.lines.find(x => x.drawingId === d2.id)!
    expect(st.setLineZones([l.id], floor.id, f1)).toEqual({ changed: 0, locked: 1 })
  })

  it('locking moves the measurements of the drawing to the zone; opening the drawing sets the zone bar', () => {
    const { st, floor, f1, f2, d1, line } = setup()
    st.setCurrentZone(floor.id, f1)
    line(d1.id)
    line(d1.id)
    expect(st.setDrawingZone(d1.id, floor.id, f2, true)).toBe(2)
    expect(st.project.lines.every(l => l.zones[floor.id] === f2)).toBe(true)
    st.setDrawingZone(d1.id, floor.id, f1, false)
    st.applyDrawingZones(d1.id)
    expect(st.project.currentZones[floor.id]).toBe(f1)
    expect(projectFromJson(projectToJson(st.project)).drawings[0].zones).toEqual({ [floor.id]: { zoneId: f1 } })
  })

  it('required category: a missing zone is reported until one is chosen', () => {
    const { st, room, d1 } = setup()
    st.setZoneCategoryRequired(room.id, true)
    expect(st.missingRequiredZones(d1.id).map(c => c.id)).toEqual([room.id])
    const r = st.addZone(room.id, 'Hall')
    expect(st.missingRequiredZones(d1.id)).toEqual([]) // a new zone becomes the current one
    st.setCurrentZone(room.id, undefined)
    expect(st.missingRequiredZones(d1.id)).toHaveLength(1)
    st.setDrawingZone(d1.id, room.id, r, true)
    expect(st.missingRequiredZones(d1.id)).toEqual([])
  })

  it('deleting a zone moves its measurements, the current zone and drawing zones; deleting a category clears them', () => {
    const { st, floor, f1, f2, d1, line } = setup()
    st.setCurrentZone(floor.id, f1)
    line(d1.id)
    st.setDrawingZone(d1.id, floor.id, f1, true)
    st.removeZone(floor.id, f1, f2)
    expect(st.project.lines[0].zones[floor.id]).toBe(f2)
    expect(st.project.currentZones[floor.id]).toBe(f2)
    expect(st.drawing(d1.id)!.zones?.[floor.id]).toEqual({ zoneId: f2, locked: true })
    st.removeZoneCategory(floor.id)
    expect(st.project.lines[0].zones[floor.id]).toBeUndefined()
    expect(st.drawing(d1.id)!.zones).toBeUndefined()
  })

  it('filter: several zones of a category (any of them), without a zone, all', () => {
    const { st, floor, f1, f2, d1, g, line } = setup()
    st.setCurrentZone(floor.id, f1)
    line(d1.id)
    st.setCurrentZone(floor.id, f2)
    line(d1.id)
    st.setCurrentZone(floor.id, undefined)
    line(d1.id)
    expect(st.total(g.id, { [floor.id]: [f1, f2] })).toBe(2)
    expect(st.total(g.id, { [floor.id]: [NO_ZONE] })).toBe(1)
    expect(st.total(g.id, { [floor.id]: [] })).toBe(3)
    expect(matchesZones(st.project.lines[0], { [floor.id]: [f2] })).toBe(false)
    expect(quantitiesCsv(st.project, { [floor.id]: [f1] }).split('\n').length).toBeLessThan(quantitiesCsv(st.project).split('\n').length)
  })
})
