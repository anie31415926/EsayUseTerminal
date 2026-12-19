import type { Display, Rectangle } from 'electron'

type Monitor = Pick<Display, 'id' | 'workArea'>

function ordered(displays: Monitor[], primaryId: number) {
  return [...displays].sort((a, b) =>
    Number(a.id === primaryId) - Number(b.id === primaryId) || b.workArea.x - a.workArea.x
  )
}

function side(area: Rectangle, primary: Rectangle) {
  const offset = area.x + area.width / 2 - primary.x - primary.width / 2
  return Math.abs(offset) < Math.min(area.width, primary.width) / 2 ? 0 : Math.sign(offset)
}

function grid(workArea: Rectangle, direction: number, toolbar: number) {
  const slots: Rectangle[] = []
  const area = { ...workArea, y: workArea.y + toolbar, height: workArea.height - toolbar }
  const columns = workArea.width >= workArea.height ? 3 : 2
  const rows = 6 / columns
  // Round shared edges, not individual widths, so odd work areas tile exactly.
  const left = (i: number) => area.x + Math.floor(area.width * i / columns)
  const top = (i: number) => area.y + Math.floor(area.height * i / rows)
  const order = Array.from({ length: columns }, (_, i) => i)
  const centered = direction === 0
  if (centered) order.sort((a, b) => Math.abs(a - (columns - 1) / 2) - Math.abs(b - (columns - 1) / 2))
  else if (direction < 0) order.reverse()
  const rowOrder = centered && rows === 3 ? [1, 0, 2] : Array.from({ length: rows }, (_, i) => i)
  for (const col of order) {
    for (const row of rowOrder) {
      slots.push({
        x: left(col), y: top(row),
        width: left(col + 1) - left(col), height: top(row + 1) - top(row)
      })
    }
  }
  return slots
}

export function instanceSlots(displays: Monitor[], primaryId: number) {
  const primary = displays.find(d => d.id === primaryId)!.workArea
  return ordered(displays, primaryId).flatMap(d => grid(d.workArea, side(d.workArea, primary), 0))
}

export function nextInstanceBounds(
  displays: Pick<Display, 'id' | 'workArea'>[],
  primaryId: number,
  instances: { windowBounds?: Rectangle }[]
): Rectangle | undefined {
  return instanceSlots(displays, primaryId).find(slot => !instances.some(({ windowBounds: b }) => {
    if (!b) return false
    const x = b.x + b.width / 2 - slot.x
    const y = b.y + b.height / 2 - slot.y
    return x >= 0 && x < slot.width && y >= 0 && y < slot.height
  }))
}

export function workspaceArea(displays: Monitor[], primaryId: number) {
  return ordered(displays, primaryId)[0].workArea
}

export function clientSlots(area: Rectangle, primary: Rectangle, size: { width: number; height: number }) {
  return grid({ ...size, x: 0, y: 0 }, side(area, primary), Math.round(44 * size.height / area.height))
}
