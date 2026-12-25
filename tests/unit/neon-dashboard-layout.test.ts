import { describe, expect, it } from 'vitest'

import { defaultLayout } from '../../src/neon/dashboard/layout/default-layout'
import {
  GRID_COLUMNS,
  addItem,
  compact,
  growItem,
  moveItem,
  normalizeLayout,
  overlaps,
  readingOrder,
  removeItem,
  resizeItem,
  stepItem,
  type LayoutItem,
} from '../../src/neon/dashboard/layout/engine'
import { WIDGETS, WIDGET_IDS } from '../../src/neon/dashboard/layout/widgets'

const item = (
  id: LayoutItem['id'],
  col: number,
  row: number,
  w: number,
  h: number,
): LayoutItem => ({
  id,
  col,
  row,
  w,
  h,
})

const byId = (items: readonly LayoutItem[], id: LayoutItem['id']) =>
  items.find((candidate) => candidate.id === id)

function expectValid(items: readonly LayoutItem[]): void {
  for (const [index, a] of items.entries()) {
    expect(a.col).toBeGreaterThanOrEqual(0)
    expect(a.col + a.w).toBeLessThanOrEqual(GRID_COLUMNS)
    expect(a.row).toBeGreaterThanOrEqual(0)
    expect(a.w).toBeGreaterThanOrEqual(WIDGETS[a.id].min.w)
    expect(a.h).toBeGreaterThanOrEqual(WIDGETS[a.id].min.h)
    for (const b of items.slice(index + 1)) expect(overlaps(a, b), `${a.id} / ${b.id}`).toBe(false)
  }
}

describe('default layout', () => {
  it('starts with every widget in a valid, compact grid', () => {
    const { items } = defaultLayout()
    expect(items.map((entry) => entry.id).sort()).toEqual([...WIDGET_IDS].sort())
    expectValid(items)
    expect(compact(items)).toEqual(readingOrder(items))
  })
})

describe('compact', () => {
  it('floats a widget up until the top or another widget stops it', () => {
    const result = compact([item('wealth', 0, 4, 3, 3), item('recent', 0, 9, 3, 2)])
    expect(byId(result, 'wealth')?.row).toBe(0)
    expect(byId(result, 'recent')?.row).toBe(3)
  })
})

describe('moveItem', () => {
  const start = defaultLayout().items

  it('keeps the dragged widget where it is dropped and pushes what it covers down', () => {
    const result = moveItem(start, 'goals', 0, 0)
    expect(byId(result, 'goals')).toMatchObject({ col: 0, row: 0 })
    expect(byId(result, 'wealth')!.row).toBeGreaterThanOrEqual(2)
    expectValid(result)
  })

  it('clamps the column so the widget stays inside the six', () => {
    expect(byId(moveItem(start, 'wealth', 5, 0), 'wealth')).toMatchObject({ col: 2, w: 4 })
    expect(byId(moveItem(start, 'wealth', -4, 0), 'wealth')!.col).toBe(0)
  })
})

describe('resizeItem', () => {
  const start = defaultLayout().items

  it('pushes the widgets below down when one grows over them', () => {
    const result = resizeItem(start, 'wealth', 3, 5)
    expect(byId(result, 'wealth')).toMatchObject({ w: 3, h: 5 })
    expect(byId(result, 'recent')!.row).toBeGreaterThanOrEqual(5)
    expectValid(result)
  })

  it('stops at the minimum size of the widget', () => {
    expect(byId(resizeItem(start, 'wealth', 1, 1), 'wealth')).toMatchObject({ w: 3, h: 2 })
    expect(byId(resizeItem(start, 'goals', 1, 1), 'goals')).toMatchObject({ w: 2, h: 2 })
  })
})

describe('removeItem and addItem', () => {
  const start = defaultLayout().items

  it('floats the widgets below up when one is removed', () => {
    const result = removeItem(start, 'wealth')
    expect(byId(result, 'wealth')).toBeUndefined()
    expect(byId(result, 'recent')!.row).toBe(0)
    expectValid(result)
  })

  it('adds a widget back at its initial size in the first free place', () => {
    const removed = removeItem(removeItem(start, 'goals'), 'categories')
    const result = addItem(removed, 'categories')
    expect(byId(result, 'categories')).toMatchObject({
      w: WIDGETS.categories.initial.w,
      h: WIDGETS.categories.initial.h,
    })
    expectValid(result)
  })
})

describe('normalizeLayout', () => {
  it('keeps a valid layout as it is', () => {
    const layout = defaultLayout()
    expect(normalizeLayout(layout)).toEqual({ ...layout, items: readingOrder(layout.items) })
  })

  it('is null when it is not a layout this version reads', () => {
    for (const raw of [
      null,
      undefined,
      4,
      'x',
      [],
      {},
      { version: 2, items: [] },
      { version: 1 },
    ]) {
      expect(normalizeLayout(raw)).toBeNull()
    }
  })

  it('drops widgets that do not exist and rows that are not rows', () => {
    const result = normalizeLayout({
      version: 1,
      items: [
        item('wealth', 0, 0, 3, 3),
        { id: 'weather', col: 3, row: 0, w: 3, h: 3 },
        { id: 'goals', col: 'a', row: 0, w: 2, h: 2 },
        { id: 'month', col: 3, row: 0, w: Number.NaN, h: 3 },
        null,
        7,
      ],
    })
    expect(result?.items.map((entry) => entry.id)).toEqual(['wealth'])
  })

  it('pushes overlaps down and floats everything up', () => {
    const result = normalizeLayout({
      version: 1,
      items: [item('wealth', 0, 0, 3, 3), item('month', 1, 1, 3, 3), item('recent', 0, 40, 3, 3)],
    })
    expectValid(result!.items)
    expect(byId(result!.items, 'month')!.row).toBeGreaterThanOrEqual(3)
    expect(byId(result!.items, 'recent')!.row).toBeLessThan(10)
  })
})

describe('stepItem (the keyboard move)', () => {
  const start = defaultLayout().items

  it('moves down as far as it takes to change something, which is past the widget below', () => {
    const result = stepItem(start, 'wealth', 0, 1)!
    expect(byId(result, 'wealth')!.row).toBeGreaterThanOrEqual(2)
    expect(byId(result, 'recent')!.row).toBe(0)
    expectValid(result)
  })
})

describe('growItem (the keyboard resize)', () => {
  const start = defaultLayout().items

  it('grows and shrinks one cell at a time', () => {
    expect(byId(growItem(start, 'recent', 0, 1)!, 'recent')).toMatchObject({ w: 2, h: 3 })
    const wider = growItem(start, 'recent', 1, 0)!
    expect(byId(wider, 'recent')).toMatchObject({ w: 3, h: 2 })
    expect(byId(growItem(wider, 'recent', -1, 0)!, 'recent')).toMatchObject({ w: 2, h: 2 })
  })
})
