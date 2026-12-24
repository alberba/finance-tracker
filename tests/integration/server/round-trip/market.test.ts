// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as accountsRepository from '../../../../src/db/repositories/accounts'
import * as marketRepository from '../../../../src/db/repositories/market'
import { seedUser } from '../repositories/fixtures'
import { useMarketStore } from '../../../../src/stores/market'
import { useFinancialStateStore } from '../../../../src/stores/financial-state'
import { useSettingsStore } from '../../../../src/stores/settings'
import { startRoundTrip, type RoundTrip } from './harness'
import { runWithDb } from '../../../../src/db/database'

describe('configuración de cotizaciones persistente', () => {
  let trip: RoundTrip
  beforeEach(async () => {
    trip = await startRoundTrip(async (db, userId) => {
      await runWithDb(
        db,
        accountsRepository.create(userId, {
          id: 'crypto',
          name: 'Crypto',
          kind: 'investment',
          currency: 'EUR',
          openingBalance: 0,
        }),
      )
    })
  })
  afterEach(() => trip.cleanup())

  it('conserva el símbolo y el proveedor al reiniciar el cliente', async () => {
    let market = useMarketStore()
    market.addInstrument({
      type: 'crypto',
      symbol: 'BTC',
      quoteSymbol: 'BTC-EUR',
      market: '',
      currency: 'EUR',
      provider: 'yahoo',
    })
    expect((await trip.reload()).instruments).toHaveLength(1)
    market = useMarketStore()
    expect(market.instruments).toHaveLength(1)
    const id = market.instruments[0].id
    await trip.reload()
    expect((await trip.reboot()).instruments).toEqual([
      expect.objectContaining({
        id,
        symbol: 'BTC',
        quoteSymbol: 'BTC-EUR',
        provider: 'yahoo',
      }),
    ])
  })

  it('conserva una configuración pendiente al reiniciar sin conexión y permite eliminarla', async () => {
    trip.setOffline(true)
    useMarketStore().addInstrument({
      type: 'crypto',
      symbol: 'BTC-EUR',
      market: '',
      currency: 'EUR',
      provider: 'yahoo',
    })
    const offline = await trip.reloadOffline()
    expect(offline.instruments).toHaveLength(1)
    expect(offline.instruments[0].symbol).toBe('BTC-EUR')
    trip.setOffline(false)
    const online = await trip.reload()
    expect(online.instruments).toHaveLength(1)
    useMarketStore().removeInstrument(online.instruments[0].id)
    expect((await trip.reload()).instruments).toHaveLength(0)
  })

  it('enlace a un catálogo inexistente sin símbolo: rechazado, sin ficha creada', async () => {
    const other = await seedUser(trip.testDb.db, 'other-quote-user@example.com')
    await expect(
      runWithDb(
        trip.testDb.db,
        marketRepository.createUserInstrument(other.id, {
          instrumentId: 'unmaterialized',
        }),
      ),
    ).rejects.toThrow(/no encontrado/i)
    expect(
      await runWithDb(trip.testDb.db, marketRepository.listUserInstrumentsByUser(other.id)),
    ).toEqual([])
  })

  it('conserva la configuración al borrar una cuenta (ADR-0012: sin cuenta fija)', async () => {
    useMarketStore().addInstrument({
      type: 'crypto',
      symbol: 'BTC-EUR',
      market: '',
      currency: 'EUR',
      provider: 'yahoo',
    })
    expect((await trip.reload()).instruments).toHaveLength(1)
    useSettingsStore().removeEntity(useFinancialStateStore().state.accounts[0].id)
    const reloaded = await trip.reload()
    expect(reloaded.accounts).toHaveLength(0)
    expect(reloaded.instruments).toHaveLength(1)
  })
})

describe('una edición que choca con otro instrumento del catálogo', () => {
  let trip: RoundTrip
  let toast: HTMLElement

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval'] })
    toast = document.createElement('div')
    toast.id = 'toast'
    document.body.append(toast)
    trip = await startRoundTrip(async (db, userId) => {
      await runWithDb(
        db,
        marketRepository.createInstrument({ symbol: 'BTC', type: 'crypto', currency: 'EUR' }),
      )
      await runWithDb(
        db,
        marketRepository.createUserInstrument(userId, {
          id: 'mine',
          symbol: 'BTC',
          type: 'etf',
          currency: 'EUR',
        }),
      )
    })
  })

  afterEach(() => {
    trip.cleanup()
    toast.remove()
    vi.useRealTimers()
  })

  const shownInstrument = () => useFinancialStateStore().state.instruments[0]

  /** The edit as earlier versions queued it: the ticker also turned the instrument into crypto. */
  async function queueClashingEdit(): Promise<void> {
    useFinancialStateStore().commitState((draft) => {
      Object.assign(draft.instruments[0], { type: 'crypto', quoteSymbol: 'BTC-EUR' })
    })
    await trip.syncStore.enqueueCommand({
      action: 'update',
      entityType: 'userInstrument',
      entityId: 'mine',
      baseVersion: 1,
      patch: { type: 'crypto', provider: 'yahoo', quoteSymbol: 'BTC-EUR' },
    })
  }

  async function expectClashResolved(): Promise<void> {
    await vi.waitFor(async () => expect(await trip.pending()).toHaveLength(0))
    await vi.waitFor(() => expect(shownInstrument().type).toBe('etf'))
    expect(shownInstrument().quoteSymbol).toBeUndefined()
    expect(toast.textContent).toContain('Ese símbolo ya lo usa otro instrumento.')
    const saved = await runWithDb(trip.testDb.db, accountsRepository.listByUser(trip.userId))
    expect(saved.map((account) => account.name)).toEqual(['Detrás en la cola'])
  }

  it('vuelve al valor del servidor, avisa y guarda lo que iba detrás en la cola', async () => {
    trip.setOffline(true)
    await queueClashingEdit()
    useSettingsStore().addEntity('cash', 'Detrás en la cola', '0')
    await vi.waitFor(async () => expect(await trip.pending()).toHaveLength(2))
    expect(shownInstrument().type).toBe('crypto')

    trip.setOffline(false)
    await trip.syncStore.syncNow()

    await expectClashResolved()
  })

  it('libera sola una cola que el servidor anterior dejó atascada respondiendo 500', async () => {
    trip.setSyncCrashing(true)
    await queueClashingEdit()
    useSettingsStore().addEntity('cash', 'Detrás en la cola', '0')
    await vi.waitFor(async () => {
      const pending = (await trip.pending()) as Array<{ attempts: number }>
      expect(pending).toHaveLength(2)
      expect(pending[0].attempts).toBeGreaterThan(0)
    })

    trip.setSyncCrashing(false)
    // Only the store's own retries from here on.
    await vi.advanceTimersByTimeAsync(120_000)

    await expectClashResolved()
  })
})
