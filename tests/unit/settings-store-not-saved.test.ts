// @vitest-environment happy-dom
import { setActivePinia } from 'pinia'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'

import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useMarketStore } from '../../src/stores/market'
import { useSettingsStore } from '../../src/stores/settings'
import { useSyncStore } from '../../src/stores/sync'
import { createTestPinia } from '../helpers/pinia'

const NOT_SAVED = 'No se pudo guardar. Inténtalo de nuevo.'
const NOT_REMOVED = 'No se pudo eliminar. Inténtalo de nuevo.'
const CATEGORY_NOT_SAVED = 'No se pudo guardar la categoría.'

type Settings = ReturnType<typeof useSettingsStore>

// Nobody opens this device's storage: the sync store has nowhere to queue anything.
beforeEach(() => {
  setActivePinia(createTestPinia())
  useFinancialStateStore().commitState((draft) => {
    draft.currency = 'EUR'
    draft.accounts = [
      { id: 'nomina', kind: 'cash', name: 'Nómina', openingBalance: 10, version: 1 },
      { id: 'fondo', kind: 'investment', name: 'Fondo', openingBalance: 20 },
    ]
    draft.categories = [
      { id: 'fondo-cat', kind: 'investment', name: 'Fondo', sortOrder: 0 },
      { id: 'casa', kind: 'expense', name: 'Casa', sortOrder: 0, emoji: '🏡' },
      { id: 'ocio', kind: 'expense', name: 'Ocio', sortOrder: 1, version: 1 },
    ]
    draft.twrLiquidityAccountIds = ['nomina']
  })
})

function toastElement(): HTMLElement {
  const toast = document.createElement('div')
  toast.id = 'toast'
  document.body.append(toast)
  onTestFinished(() => toast.remove())
  return toast
}

it.each<[string, (settings: Settings) => Promise<unknown>, string]>([
  ['añadir una cuenta', (s) => s.addEntity('cash', 'Ahorro', '5'), NOT_SAVED],
  ['añadir un activo', (s) => s.addEntity('investment', 'Cartera', '5'), NOT_SAVED],
  ['editar una cuenta', (s) => s.saveEntity('nomina', 'Sueldo', 99), NOT_SAVED],
  ['cambiar el tipo de una cuenta', (s) => s.changeEntityKind('nomina', 'liability'), NOT_SAVED],
  ['eliminar una cuenta', (s) => s.removeEntity('nomina'), NOT_REMOVED],
  ['quitar una cuenta de la liquidez', (s) => s.setLiquidity('nomina', false), NOT_SAVED],
  ['llevar una cuenta a mano', (s) => s.setManualClose('fondo', true), NOT_SAVED],
  ['cambiar la moneda', (s) => s.saveCurrency('USD'), NOT_SAVED],
  ['añadir una categoría', (s) => s.addCategory('expense', 'Viajes'), CATEGORY_NOT_SAVED],
  ['renombrar una categoría', (s) => s.renameCategory('ocio', 'Planes'), CATEGORY_NOT_SAVED],
  ['eliminar una categoría', (s) => s.removeCategory('ocio'), NOT_REMOVED],
  [
    'ordenar las categorías',
    (s) => s.reorderCategory('expense', 'ocio', 'up'),
    'No se pudo guardar el orden.',
  ],
  ['cambiar un emoji', (s) => s.setCategoryEmoji('casa', '🎈'), CATEGORY_NOT_SAVED],
  ['restablecer un emoji', (s) => s.resetCategoryEmoji('casa'), CATEGORY_NOT_SAVED],
])('sin almacenamiento local, %s no se da por guardado', async (_action, act, notice) => {
  const toast = toastElement()
  const { state } = useFinancialStateStore()
  const before = JSON.parse(JSON.stringify(state))

  expect(await act(useSettingsStore())).toBeFalsy()

  expect(JSON.parse(JSON.stringify(useFinancialStateStore().state))).toEqual(before)
  expect(toast.textContent).toBe(notice)
})

it('sin almacenamiento local, avisa de que el símbolo de cotización no se ha guardado', async () => {
  const toast = toastElement()
  useSyncStore().userId = 'quote-owner'
  useFinancialStateStore().commitState((draft) => {
    draft.instruments = [
      {
        id: 'vwce',
        type: 'etf',
        symbol: 'VWCE',
        market: '',
        currency: 'EUR',
        active: true,
        trackingId: 'tracking',
        version: 1,
      },
    ]
  })

  useMarketStore().setQuoteTicker('vwce', 'VWCE.DE')

  await vi.waitFor(() => expect(toast.textContent).toBe('No se pudo guardar la cotización.'))
})
