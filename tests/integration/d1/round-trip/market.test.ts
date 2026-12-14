// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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

  it('la configuración de un símbolo no se filtra entre usuarios', async () => {
    const other = await seedUser(trip.testDb.db, 'other-quote-user@example.com')
    // ADR-0012: no fixed account travels with the configuration any more;
    // what keeps users apart is the user scope of the row itself.
    await runWithDb(
      trip.testDb.db,
      marketRepository.createUserInstrument(other.id, {
        instrumentId: 'unmaterialized',
        quoteConfig: {
          type: 'crypto',
          symbol: 'BTC-EUR',
          provider: 'yahoo',
          market: '',
          currency: 'EUR',
          active: true,
        },
      }),
    )
    expect(
      await runWithDb(trip.testDb.db, marketRepository.listUserInstrumentsByUser(trip.userId)),
    ).toEqual([])
    expect(
      await runWithDb(trip.testDb.db, marketRepository.listUserInstrumentsByUser(other.id)),
    ).toHaveLength(1)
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
