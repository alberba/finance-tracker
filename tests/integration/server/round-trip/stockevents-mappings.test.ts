// @vitest-environment happy-dom
/**
 * Dónde se envía cada activo en Stock Events: lo que se guarda en la configuración de un activo
 * llega al servidor y vuelve al recargar. Stock Events es siempre simulado.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runWithDb } from '../../../../src/db/database'
import * as market from '../../../../src/db/repositories/market'
import * as mappings from '../../../../src/db/repositories/stockevents-symbol-mappings'
import type { StockEventsSymbolMapping } from '../../../../src/scripts/types'
import { useFinancialStateStore } from '../../../../src/stores/financial-state'
import { useStockEventsStore } from '../../../../src/stores/stockevents'
import { startRoundTrip, type RoundTrip } from './harness'

const INSTRUMENTS = [
  { id: 'oro', symbol: 'PPFB', market: 'XETRA', type: 'etf' },
  { id: 'xdwh', symbol: 'XDWH', market: '', type: 'etf' },
  { id: 'iqqi-xetra', symbol: 'IQQI', market: 'XETRA', type: 'etf' },
  { id: 'iqqi-londres', symbol: 'IQQI', market: 'LSE', type: 'etf' },
  { id: 'btc', symbol: 'BTC', market: 'cripto', type: 'crypto' },
] as const

describe('round trip: dónde se envía cada activo en Stock Events', () => {
  let trip: RoundTrip
  let toast: HTMLElement
  /** The answer of `check-symbols`; null loses the connection. */
  let status: string | null
  let checked: { symbol: string; watchlistId: string }[]

  beforeEach(async () => {
    toast = document.createElement('div')
    toast.id = 'toast'
    document.body.append(toast)
    status = 'detected'
    checked = []
    trip = await startRoundTrip(async (db, userId) => {
      for (const instrument of INSTRUMENTS) {
        await runWithDb(db, market.createUserInstrument(userId, { ...named(instrument) }))
      }
      for (const ticker of ['XDWH.XETRA', 'XDWH.LSE', 'IQQI', 'BTC.CRYPTO']) {
        await runWithDb(
          db,
          mappings.create(userId, {
            id: ticker,
            stockeventsSymbol: ticker,
            sync: true,
            watchlistId: 'lista-1',
          }),
        )
      }
    })
    const server = fetch
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (input !== '/api/stockevents/check-symbols') return server(input, init)
      if (status === null) throw new TypeError('Failed to fetch')
      const { checks } = JSON.parse(String(init?.body)) as { checks: typeof checked }
      checked.push(...checks)
      return Response.json({ results: checks.map((check) => ({ ...check, status })) })
    })
  })

  afterEach(() => {
    toast.remove()
    trip.cleanup()
  })

  const named = ({ id, ...rest }: (typeof INSTRUMENTS)[number]) => ({
    ...rest,
    id: `ficha-${id}`,
    instrumentId: id,
    currency: 'EUR',
  })
  const save = (instrumentId: string, watchlistId: string | null, ticker: string) =>
    useStockEventsStore().saveAssetConfig({ instrumentId, watchlistId, ticker })
  const config = (instrumentId: string) => useStockEventsStore().assetConfig(instrumentId)
  const saved = () =>
    Object.fromEntries(
      useFinancialStateStore().state.stockEvents.symbolMappings.map(
        ({ id, symbol, instrumentId }: StockEventsSymbolMapping) => [symbol, { id, instrumentId }],
      ),
    )

  it('un activo sin mapeo propone su ticker y, al darle lista, lo crea', async () => {
    expect(config('oro')).toEqual({ watchlistId: null, ticker: 'PPFB.XETRA' })

    expect(await save('oro', 'lista-2', 'ppfb.xetra')).toEqual({ ok: true })
    await trip.reload()

    expect(config('oro')).toEqual({ watchlistId: 'lista-2', ticker: 'PPFB.XETRA' })
    expect(saved()['PPFB.XETRA'].instrumentId).toBe('oro')
    expect(checked).toEqual([{ symbol: 'PPFB.XETRA', watchlistId: 'lista-2' }])
  })

  it('edita el mapeo que ya se deducía, que desde entonces es de ese activo', async () => {
    expect(config('btc')).toEqual({ watchlistId: 'lista-1', ticker: 'BTC.CRYPTO' })

    await save('btc', 'lista-2', 'BTC')
    await trip.reload()

    expect(config('btc')).toEqual({ watchlistId: 'lista-2', ticker: 'BTC.CRYPTO' })
    expect(saved()['BTC.CRYPTO']).toEqual({ id: 'BTC.CRYPTO', instrumentId: 'btc' })
  })

  it('sin lista deja de enviarse, sin preguntar a Stock Events, y conserva su ticker', async () => {
    status = null
    expect(await save('btc', null, 'BTC.CRYPTO')).toEqual({ ok: true })
    await trip.reload()

    expect(config('btc')).toEqual({ watchlistId: null, ticker: 'BTC.CRYPTO' })
    expect(useStockEventsStore().symbolRows.find(({ symbol }) => symbol === 'BTC')?.sync).toBe(
      false,
    )
  })

  it.each([
    ['no lo reconoce', 'not-detected', 'Stock Events no reconoce el ticker PPFB.MI.'],
    ['no responde', 'error', 'No se ha podido comprobar el ticker. No se ha guardado.'],
    ['no hay conexión', null, 'No se ha podido comprobar el ticker'],
  ])('no guarda un ticker si %s', async (_, answer, message) => {
    status = answer
    const outcome = await save('oro', 'lista-1', 'PPFB.MI')

    expect(outcome).toMatchObject({ ok: false, message: expect.stringContaining(message) })
    await trip.reload()
    expect(saved()).not.toHaveProperty('PPFB.MI')
  })

  it('un ticker de otro activo no se guarda y dice de cuál es', async () => {
    expect(await save('oro', 'lista-1', 'BTC.CRYPTO')).toEqual({
      ok: false,
      message: 'El ticker BTC.CRYPTO ya lo usa BTC (cripto). Cámbialo allí primero.',
    })
    expect(checked).toEqual([])
  })

  it('el ticker de un mapeo que ningún activo usa se puede elegir, y cambiar por otro igual', async () => {
    expect(config('xdwh')).toEqual({ watchlistId: null, ticker: 'XDWH' })

    await save('xdwh', 'lista-1', 'XDWH.XETRA')
    await trip.reload()
    expect(saved()['XDWH.XETRA']).toEqual({ id: 'XDWH.XETRA', instrumentId: 'xdwh' })

    await save('xdwh', 'lista-1', 'XDWH.LSE')
    await trip.reload()
    expect(saved()['XDWH.LSE']).toEqual({ id: 'XDWH.XETRA', instrumentId: 'xdwh' })
    expect(saved()).not.toHaveProperty('XDWH.XETRA')
  })

  it('dar su propio ticker a un activo no quita el que compartía con otro', async () => {
    await save('iqqi-xetra', 'lista-2', 'IQQI.XETRA')
    await trip.reload()

    expect(config('iqqi-xetra')).toEqual({ watchlistId: 'lista-2', ticker: 'IQQI.XETRA' })
    expect(config('iqqi-londres')).toEqual({ watchlistId: 'lista-1', ticker: 'IQQI' })
  })

  it('dos cambios seguidos del mismo activo quedan en un solo mapeo, con el último', async () => {
    await save('oro', null, 'PPFB.XETRA')
    await Promise.all([save('oro', null, 'PPFB.MI'), save('oro', null, 'PPFB.LSE')])
    await trip.reload()

    expect(config('oro')).toEqual({ watchlistId: null, ticker: 'PPFB.LSE' })
    expect(Object.keys(saved()).filter((ticker) => ticker.startsWith('PPFB'))).toHaveLength(1)
  })

  it('si otro dispositivo ya había configurado el activo, queda un mapeo con lo último', async () => {
    trip.setOffline(true)
    await save('oro', null, 'PPFB.LSE')
    await trip.asOtherDevice([
      {
        commandId: 'otro-oro',
        action: 'create',
        entityType: 'stockeventsMapping',
        data: { id: 'del-otro', instrumentId: 'oro', stockeventsSymbol: 'PPFB.XETRA', sync: true },
      },
    ])
    trip.setOffline(false)
    await trip.reload()

    expect(saved()['PPFB.LSE']).toEqual({ id: 'del-otro', instrumentId: 'oro' })
    expect(saved()).not.toHaveProperty('PPFB.XETRA')
  })

  it('si otro dispositivo se quedó antes el ticker, dice cuál es y no lo guarda', async () => {
    trip.setOffline(true)
    await save('oro', null, 'NUEVO.MI')
    await trip.asOtherDevice([
      {
        commandId: 'otro-xdwh',
        action: 'create',
        entityType: 'stockeventsMapping',
        data: { id: 'del-otro', instrumentId: 'xdwh', stockeventsSymbol: 'NUEVO.MI' },
      },
    ])
    trip.setOffline(false)
    await vi.waitFor(async () => {
      await trip.syncStore.syncNow()
      expect(trip.syncStore.unsavedNotice).toContain('el ticker NUEVO.MI de Stock Events ya lo usa')
    })

    expect(saved()['NUEVO.MI'].instrumentId).toBe('xdwh')
  })

  it('quitar la ficha de un activo no presta su mapeo a otro ni lo borra', async () => {
    await save('btc', 'lista-2', 'BTC.CRYPTO')
    await trip.reload()
    await trip.asOtherDevice([
      {
        commandId: 'quita-btc',
        action: 'remove',
        entityType: 'userInstrument',
        entityId: 'ficha-btc',
        baseVersion: 1,
      },
    ])
    await trip.reload()

    expect(saved()['BTC.CRYPTO'].instrumentId).toBe('btc')
    const { canSyncSymbol, settings } = useStockEventsStore()
    expect(settings.symbolMappings.some(({ symbol }) => symbol === 'BTC.CRYPTO')).toBe(true)
    expect(canSyncSymbol('BTC')).toBe(false)
  })
})
