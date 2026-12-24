import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, expect, it, vi } from 'vitest'

const { create, update } = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
}))
vi.mock('../../src/lib/client/command-mapping', () => ({
  syncCreate: create,
  syncUpdate: update,
  syncRemove: vi.fn(),
}))
vi.mock('../../src/lib/client/demo-source', () => ({ isReadOnlyDemoActive: () => false }))
import { Effect } from 'effect'

import { useMarketStore } from '../../src/stores/market'
import { useSyncStore } from '../../src/stores/sync'

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  // The real sync store, never initialized: its runner executes the mocked
  // intention effects detached, and its userId is the write's owner (#625).
  useSyncStore().userId = 'quote-owner'
})

it('guarda el ticker elegido al dar de alta el símbolo, en la definición del catálogo (#622)', async () => {
  let persisted: Record<string, unknown> | null = null
  create.mockImplementation((_type, _id, data) => {
    persisted ??= data
    return Effect.succeed(true)
  })
  update.mockImplementation((_type, _id, patch) => {
    persisted = { ...persisted, ...patch }
    return Effect.succeed(true)
  })
  const market = useMarketStore()
  market.addInstrument({
    type: 'etf',
    symbol: 'XDWH.XETRA',
    quoteSymbol: 'XDWH.DE',
    market: '',
    currency: 'EUR',
    provider: 'yahoo',
  })
  await vi.waitFor(() => {
    expect(persisted).toMatchObject({
      symbol: 'XDWH.XETRA',
      quoteSymbol: 'XDWH.DE',
      provider: 'yahoo',
      instrumentId: expect.any(String),
    })
    expect(persisted).not.toHaveProperty('quoteConfig')
    expect(persisted).not.toHaveProperty('alias')
  })
})

it('al cambiar el ticker lo guarda en el catálogo y conserva el símbolo visible', async () => {
  const persisted: Record<string, unknown>[] = []
  create.mockImplementation((_type, _id, data) => {
    persisted.push(data)
    return Effect.succeed(true)
  })
  update.mockImplementation((_type, _id, patch) => {
    persisted.push(patch)
    return Effect.succeed(true)
  })
  const market = useMarketStore()
  market.addInstrument({
    type: 'etf',
    symbol: 'VANGUARD',
    market: '',
    currency: 'EUR',
    provider: 'yahoo',
  })
  const [instrument] = market.instruments

  // The tracking link has synced: its id and seen version ride on the
  // instrument in the State (#624), which is what the edit addresses.
  const { useFinancialStateStore } = await import('../../src/stores/financial-state')
  useFinancialStateStore().commitState((draft) => {
    const item = draft.instruments.find((entry) => entry.id === instrument.id)
    if (item) {
      item.trackingId = 'tracking-1'
      item.version = 1
    }
  })

  expect(await market.setQuoteTicker(instrument.id, 'ie00b03hd191')).toBe(true)

  await vi.waitFor(() => {
    expect(persisted.at(-1)).toMatchObject({
      symbol: 'VANGUARD',
      quoteSymbol: 'IE00B03HD191',
      type: 'fund',
    })
  })
  // The edit addresses the tracking link by the id and seen version the
  // instrument carries (#624).
  expect(update).toHaveBeenCalledWith(
    'userInstrument',
    'tracking-1',
    expect.objectContaining({ symbol: 'VANGUARD' }),
    1,
  )
})
