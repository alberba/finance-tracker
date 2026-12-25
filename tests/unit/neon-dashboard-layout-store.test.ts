import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { syncSettingsUpdate } from '../../src/lib/client/command-mapping'
import { useFinancialStateStore } from '../../src/stores/financial-state'

vi.mock('../../src/lib/client/command-mapping', async () => {
  const { Effect } = await import('effect')
  return { syncSettingsUpdate: vi.fn(() => Effect.void) }
})

vi.mock('../../src/scripts/demo-mode', () => ({ isDemoMode: vi.fn(() => false) }))

import { isDemoMode } from '../../src/scripts/demo-mode'
import { defaultLayout } from '../../src/neon/dashboard/layout/default-layout'
import { moveItem } from '../../src/neon/dashboard/layout/engine'
import { useDashboardLayoutStore } from '../../src/neon/dashboard/layout/store'

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  vi.mocked(isDemoMode).mockReturnValue(false)
})

describe('dashboard layout store', () => {
  it('draws the preview but keeps the layout until the gesture is committed', () => {
    const store = useDashboardLayoutStore()
    const preview = moveItem(store.layout.items, 'goals', 0, 0)
    store.setPreview(preview, 'goals')
    expect(store.items).toBe(preview)
    expect(store.layout).toEqual(defaultLayout())

    store.commit(preview, 'Objetivos: columna 1, fila 1.')
    expect(store.preview).toBeNull()
    expect(store.activeId).toBeNull()
    expect(store.layout.items.find((item) => item.id === 'goals')).toMatchObject({ col: 0, row: 0 })
    expect(store.isDefault).toBe(false)
    expect(store.announcement).toBe('Objetivos: columna 1, fila 1.')
  })

  it('takes a widget off the home, offers it in the catalog and puts it back', () => {
    const store = useDashboardLayoutStore()
    store.remove('recent')
    expect(store.layout.items.some((item) => item.id === 'recent')).toBe(false)
    expect(store.absent).toEqual(['recent'])
    expect(store.announcement).toBe('Movimientos quitado del inicio.')

    store.add('recent')
    expect(store.absent).toEqual([])
    expect(store.layout.items.some((item) => item.id === 'recent')).toBe(true)
    expect(store.announcement).toBe('Movimientos añadido al inicio.')
  })
})

describe('dashboard layout persistence', () => {
  it('loads the shared snapshot and reacts to changes from sync', () => {
    const financial = useFinancialStateStore()
    const store = useDashboardLayoutStore()
    financial.commitState((draft) => {
      draft.dashboardLayout = { version: 1, items: [] }
    })
    expect(store.items).toEqual([])
    expect(syncSettingsUpdate).not.toHaveBeenCalled()
    financial.commitState((draft) => {
      draft.dashboardLayout = null
    })
    expect(store.layout).toEqual(defaultLayout())
  })

  it('in the demo a committed layout also lands in the shared snapshot and the local queue', () => {
    vi.mocked(isDemoMode).mockReturnValue(true)
    const financial = useFinancialStateStore()
    const store = useDashboardLayoutStore()

    store.remove('recent')

    expect(financial.state.dashboardLayout?.items.some((item) => item.id === 'recent')).toBe(false)
    expect(syncSettingsUpdate).toHaveBeenCalledWith({
      dashboardLayout: expect.objectContaining({
        items: expect.not.arrayContaining([expect.objectContaining({ id: 'recent' })]),
      }),
    })
  })

  it('only persists committed changes, including an empty layout and resetting to defaults', () => {
    const financial = useFinancialStateStore()
    const store = useDashboardLayoutStore()
    store.setPreview([])
    expect(syncSettingsUpdate).not.toHaveBeenCalled()
    store.commit([])
    expect(financial.state.dashboardLayout).toEqual({ version: 1, items: [] })
    expect(syncSettingsUpdate).toHaveBeenLastCalledWith({
      dashboardLayout: { version: 1, items: [] },
    })
    store.commit([])
    expect(syncSettingsUpdate).toHaveBeenCalledTimes(1)
    store.reset()
    expect(financial.state.dashboardLayout).toBeNull()
    expect(syncSettingsUpdate).toHaveBeenLastCalledWith({ dashboardLayout: null })
  })
})
