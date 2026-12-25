import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import DashboardCatalog from '../../src/neon/dashboard/layout/DashboardCatalog.vue'
import DashboardGrid from '../../src/neon/dashboard/layout/DashboardGrid.vue'
import type { LayoutItem } from '../../src/neon/dashboard/layout/engine'

const wrappers: Array<ReturnType<typeof mount>> = []
afterEach(() => wrappers.splice(0).forEach((wrapper) => wrapper.unmount()))

const items: LayoutItem[] = [
  { id: 'wealth', col: 0, row: 0, w: 3, h: 3 },
  { id: 'goals', col: 3, row: 0, w: 2, h: 3 },
]

function grid(editing: boolean, activeId: LayoutItem['id'] | null = null) {
  const wrapper = mount(DashboardGrid, {
    props: { items, editing, activeId },
    slots: { widget: '<p data-card>{{ params.item.id }}</p>' },
  })
  wrappers.push(wrapper)
  return wrapper
}

describe('DashboardGrid', () => {
  it('emits the gestures: move from the layer, resize from the corner, remove from the button', async () => {
    const wrapper = grid(true)
    await wrapper.get('[data-widget-edit="wealth"]').trigger('pointerdown')
    expect(wrapper.emitted('moveStart')?.[0][0]).toMatchObject({ id: 'wealth' })

    await wrapper.get('[data-widget="goals"] [data-widget-resize]').trigger('pointerdown')
    expect(wrapper.emitted('resizeStart')?.[0][0]).toMatchObject({ id: 'goals' })
    // The corner is not also the start of a move.
    expect(wrapper.emitted('moveStart')).toHaveLength(1)

    await wrapper.get('button[aria-label="Quitar Objetivos del inicio"]').trigger('click')
    expect(wrapper.emitted('remove')).toEqual([['goals']])

    await wrapper.get('[data-widget-edit="goals"]').trigger('keydown', { key: 'ArrowLeft' })
    expect(wrapper.emitted('widgetKey')?.[0][0]).toMatchObject({ id: 'goals' })
  })
})

describe('DashboardCatalog', () => {
  function catalog(absent: Array<'wealth' | 'recent'>) {
    const wrapper = mount(DashboardCatalog, { props: { absent } })
    wrappers.push(wrapper)
    return wrapper
  }

  it('adds with the button and starts a drag from the tile, but the button does not drag', async () => {
    const wrapper = catalog(['recent'])
    await wrapper.get('button[aria-label="Añadir Movimientos al inicio"]').trigger('pointerdown')
    expect(wrapper.emitted('dragStart')).toBeUndefined()
    await wrapper.get('button[aria-label="Añadir Movimientos al inicio"]').trigger('click')
    expect(wrapper.emitted('add')).toEqual([['recent']])

    await wrapper.get('[data-catalog-widget="recent"]').trigger('pointerdown')
    expect(wrapper.emitted('dragStart')?.[0][0]).toBe('recent')
  })
})
