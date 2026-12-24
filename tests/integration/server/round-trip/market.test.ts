// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { watch } from 'vue'
import * as accountsRepository from '../../../../src/db/repositories/accounts'
import * as marketRepository from '../../../../src/db/repositories/market'
import { seedUser } from '../repositories/fixtures'
import type { Instrument, Quote } from '../../../../src/scripts/types'
import { useInvestmentStore } from '../../../../src/stores/investment'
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

describe('un símbolo nuevo apuntado desde «Nueva operación»', () => {
  let trip: RoundTrip
  beforeEach(async () => {
    trip = await startRoundTrip()
    const settings = useSettingsStore()
    settings.addEntity('cash', 'Banco', '1000')
    settings.addEntity('investment', 'Fondos', '0')
    await trip.reload()
  })
  afterEach(() => trip.cleanup())

  let server: typeof fetch
  beforeEach(() => {
    server = globalThis.fetch
  })
  const answerQuotes = (quote: Partial<Quote>, before?: () => Promise<void>) => {
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (input !== '/api/market/quotes') return server(input, init)
      const { instruments } = JSON.parse(String(init?.body)) as { instruments: Instrument[] }
      if (instruments.length) await before?.()
      const quotes = Object.fromEntries(
        instruments.map(({ id }) => [id, { instrumentId: id, status: 'fresh', ...quote }]),
      )
      return new Response(JSON.stringify({ quotes }), {
        headers: { 'Content-Type': 'application/json' },
      })
    })
  }

  const buy = (symbol = 'IWDA.AS') => {
    const { cashAccounts, investmentAccounts, state } = useFinancialStateStore()
    return useInvestmentStore().addMovement({
      date: '2026-06-10',
      time: '10:00',
      side: 'buy',
      symbol,
      categoryId: state.categories.find(({ kind }) => kind === 'investment')?.id ?? null,
      units: '1',
      unitPrice: '90',
      fee: '1',
      currency: 'EUR',
      accountId: cashAccounts[0].id,
      destinationAccountId: investmentAccounts[0].id,
      declared: false,
    })
  }

  it('se cotiza sin recargar, y la fuente sigue tras reiniciar', async () => {
    answerQuotes({ price: 132, currency: 'EUR' })
    expect(await buy()).toBe(true)

    await vi.waitFor(() =>
      expect([...useMarketStore().investmentToday.accounts.values()][0].value).toBe(132),
    )
    await trip.reload()
    expect((await trip.reboot()).instruments).toEqual([
      expect.objectContaining({ symbol: 'IWDA.AS', provider: 'yahoo' }),
    ])
  })

  it('no se queda sin símbolo mientras llega el catálogo', async () => {
    const symbols = new Set<string>()
    const stop = watch(
      () => useFinancialStateStore().instruments,
      (instruments) => instruments.forEach(({ symbol }) => symbols.add(symbol)),
      { flush: 'sync' },
    )
    expect(await buy()).toBe(true)
    await trip.syncStore.syncNow()
    stop()

    expect([...symbols]).toEqual(['IWDA.AS'])
  })

  it('no pisa la fuente que otra persona ha puesto mientras tanto en el catálogo común', async () => {
    const asked = Promise.withResolvers<void>()
    const answer = Promise.withResolvers<void>()
    answerQuotes({ price: 132, currency: 'EUR' }, async () => {
      asked.resolve()
      await answer.promise
    })
    expect(await buy()).toBe(true)
    await asked.promise
    await trip.syncStore.syncNow()
    const [row] = await runWithDb(trip.testDb.db, marketRepository.listInstruments())
    const chosen = { provider: 'morningstar', quoteSymbol: '0P0000XXXX' }
    await runWithDb(trip.testDb.db, marketRepository.updateInstrument(row.id, chosen))
    answer.resolve()

    await vi.waitFor(() => expect(useMarketStore().instruments[0]).toMatchObject(chosen))
    await trip.reload()
    expect(await runWithDb(trip.testDb.db, marketRepository.listInstruments())).toEqual([
      expect.objectContaining(chosen),
    ])
  })

  it.each(['BTC', 'TRX'])(
    '%s sin su par no toma el valor de bolsa que se llama igual',
    async (coin) => {
      answerQuotes({ price: 40, currency: 'EUR' })
      expect(await buy(coin)).toBe(true)

      expect((await trip.reload()).instruments[0].provider).toBeUndefined()
    },
  )

  it('si no encontró su fuente la busca otra vez al apuntar otra operación suya', async () => {
    answerQuotes({ status: 'unavailable', price: 0, currency: 'EUR' })
    expect(await buy()).toBe(true)
    expect((await trip.reload()).instruments[0].provider).toBeUndefined()

    answerQuotes({ price: 132, currency: 'EUR' })
    expect(await buy()).toBe(true)
    await vi.waitFor(() => expect(useMarketStore().instruments[0].provider).toBe('yahoo'))
    expect((await trip.reload()).instruments).toHaveLength(1)
  })

  it.each([
    ['está en otra divisa', { price: 40, currency: 'USD' }],
    ['no existe en la fuente', { price: 0, currency: 'EUR', status: 'unavailable' as const }],
  ])('se queda sin fuente si el precio %s', async (_, quote) => {
    answerQuotes(quote)
    expect(await buy()).toBe(true)

    const { instruments, transactions } = await trip.reload()
    expect(transactions).toHaveLength(1)
    expect(instruments[0].provider).toBeUndefined()
    expect(useMarketStore().quotes).toEqual({})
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

  it('vuelve al valor del servidor, avisa y guarda lo que iba detrás en la cola', async () => {
    trip.setOffline(true)
    await queueClashingEdit()
    useSettingsStore().addEntity('cash', 'Detrás en la cola', '0')
    await vi.waitFor(async () => expect(await trip.pending()).toHaveLength(2))
    expect(shownInstrument().type).toBe('crypto')

    trip.setOffline(false)
    await trip.syncStore.syncNow()

    await vi.waitFor(async () => expect(await trip.pending()).toHaveLength(0))
    await vi.waitFor(() => expect(shownInstrument().type).toBe('etf'))
    expect(shownInstrument().quoteSymbol).toBeUndefined()
    expect(toast.textContent).toContain('Ese símbolo ya lo usa otro instrumento.')
    const saved = await runWithDb(trip.testDb.db, accountsRepository.listByUser(trip.userId))
    expect(saved.map((account) => account.name)).toEqual(['Detrás en la cola'])
  })
})
