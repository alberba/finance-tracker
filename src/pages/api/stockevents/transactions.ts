import type { APIRoute } from 'astro'
import { requirePrincipal, withApiErrorHandling } from '../../../lib/server/api-auth'
import { sendRecordedTrade } from '../../../lib/server/stockevents-deliveries'
import { createStockEventsTransaction } from '../../../lib/server/stockevents'
import type { StockEventsTransactionPayload } from '../../../domain/stockevents/transaction-payload'
import { errorResponse, json, providerHttp, readApiKey } from './_helpers'
import { runServer } from '../../../lib/server/runtime'
import { getDb } from '../../../db/client'

interface TransactionsBody {
  transaction?: unknown
  /** The movement it is, so that it is sent once. Earlier versions of the app do not say it. */
  movementId?: unknown
  occurrenceId?: unknown
}

export const POST: APIRoute = async ({ request, locals }) =>
  withApiErrorHandling('/api/stockevents/transactions', async () => {
    const apiKey = await readApiKey(locals)
    if (!apiKey) return json({ error: 'Falta la API key de Stock Events' }, 400)
    const body = (await request.json().catch(() => ({}))) as TransactionsBody
    const payload = normalizePayload(body.transaction)
    if (!payload) return json({ error: 'Transacción inválida para Stock Events' }, 400)
    try {
      const movementId = optionalId(body.movementId)
      const transaction = await runServer(
        getDb(),
        movementId
          ? sendRecordedTrade(requirePrincipal(locals).userId, apiKey, payload, {
              transactionId: movementId,
              occurrenceId: optionalId(body.occurrenceId),
            })
          : createStockEventsTransaction(apiKey, payload),
        providerHttp(request, locals),
      )
      return transaction ? json({ transaction }, 201) : json({ alreadySent: true }, 200)
    } catch (error) {
      return errorResponse(error)
    }
  })

function optionalId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : null
}

function normalizePayload(value: unknown): StockEventsTransactionPayload | null {
  const raw = (value || {}) as Record<string, unknown>
  const watchlistId = String(raw.watchlistId || '').trim()
  const symbol = String(raw.symbol || '')
    .trim()
    .toUpperCase()
  const date = String(raw.date || '').trim()
  const change = Number(raw.change)
  const price = Number(raw.price)
  if (!watchlistId || !symbol || !date || !Number.isFinite(change) || change === 0) {
    return null
  }
  if (!Number.isFinite(price) || price <= 0) {
    return null
  }
  const feesAmount = Number(raw.feesAmount)
  const notes = String(raw.notes || '').trim()
  return {
    watchlistId,
    symbol,
    date,
    change,
    price,
    priceCurrency: String(raw.priceCurrency || 'EUR')
      .trim()
      .toUpperCase()
      .slice(0, 3),
    ...(Number.isFinite(feesAmount) && feesAmount > 0
      ? {
          feesAmount,
          feesCurrency: String(raw.feesCurrency || raw.priceCurrency || 'EUR')
            .trim()
            .toUpperCase()
            .slice(0, 3),
        }
      : {}),
    ...(notes ? { notes } : {}),
    ...(raw.toCash === true ? { toCash: true } : {}),
    type: String(
      raw.type || (change < 0 ? 'sell' : 'buy'),
    ).trim() as StockEventsTransactionPayload['type'],
  }
}
