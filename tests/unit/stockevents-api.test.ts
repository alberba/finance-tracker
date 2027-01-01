import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/scripts/demo-mode', () => ({
  isDemoMode: vi.fn(() => false),
}))

import type { StockEventsTransactionPayload } from '../../src/domain/stockevents/transaction-payload'
import { runClientHttp } from '../../src/lib/client/runtime'
import * as stockeventsApi from '../../src/services/stockevents-api'

// Los efectos se ejecutan en el borde, igual que hace la acción de Pinia.
const saveStockEventsCredential = (apiKey: string) =>
  runClientHttp(stockeventsApi.saveStockEventsCredential(apiKey))
const createStockEventsTransaction = (
  transaction: Parameters<typeof stockeventsApi.createStockEventsTransaction>[0],
) => runClientHttp(stockeventsApi.createStockEventsTransaction(transaction, { movementId: 'tx-1' }))

const transaction: StockEventsTransactionPayload = {
  watchlistId: 'wl-1',
  symbol: 'ACME',
  date: '2026-08-23',
  change: 3,
  price: 12.5,
  priceCurrency: 'EUR',
  type: 'buy',
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('guardar la credencial de Stock Events', () => {
  it('con una clave no vacía hace PUT y manda el cuerpo normalizado', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ configured: true, maskedKey: 'se_live_••••3f9a' }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(saveStockEventsCredential('  clave-secreta  ')).resolves.toEqual({
      configured: true,
      maskedKey: 'se_live_••••3f9a',
    })
    expect(fetchMock).toHaveBeenCalledWith('/api/integrations/stockevents', {
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: 'clave-secreta' }),
    })
  })
})

it('quitar la credencial es una petición aparte, sin clave', async () => {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ configured: false }))
  vi.stubGlobal('fetch', fetchMock)

  await expect(runClientHttp(stockeventsApi.removeStockEventsCredential())).resolves.toEqual({
    configured: false,
    maskedKey: '',
  })
  expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'DELETE' })
})

describe('crear una transacción en Stock Events', () => {
  it('postea la transacción y devuelve la creada', async () => {
    const created = { id: 'tx-1', watchlistId: 'wl-1', symbol: 'ACME' }
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ transaction: created }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(createStockEventsTransaction(transaction)).resolves.toEqual(created)
    expect(fetchMock).toHaveBeenCalledWith('/api/stockevents/transactions', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ transaction, movementId: 'tx-1' }),
    })
  })
})
