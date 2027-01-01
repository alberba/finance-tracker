/**
 * Stock Events API client (ADR-0006).
 *
 * Every operation returns `Effect<A, StockEventsApiError, Http>`: the caller
 * decides when to execute it, HTTP enters through the `Http` service and the
 * failures are typed. Timeouts are composed instead of hand-rolled.
 */

import { Data, Effect } from 'effect'
import type { StockEventsTransactionPayload } from '../../domain/stockevents/transaction-payload'
import { Http } from './http'

const STOCK_EVENTS_BASE_URL = 'https://stockevents.app/api/v1'
const DEFAULT_TIMEOUT = '8 seconds'
const API_KEY_PREFIX = 'se_live_'

/**
 * What of a stored key may leave the server, to tell which one it is: the prefix all keys share and
 * the end, at most four characters and never over a quarter of the secret part.
 */
export function maskApiKey(apiKey: string): string {
  const prefix = apiKey.startsWith(API_KEY_PREFIX) ? API_KEY_PREFIX : ''
  const secret = apiKey.slice(prefix.length)
  const shown = Math.min(4, Math.floor(secret.length / 4))
  return `${prefix}••••${secret.slice(secret.length - shown)}`
}

export interface StockEventsWatchlist {
  id: string
  name: string
  currency?: string
}

export interface StockEventsCreatedTransaction {
  id: string
  watchlistId: string
  symbol: string
}

export type SymbolCheckStatus = 'in-watchlist' | 'detected' | 'not-detected' | 'error'

export interface SymbolCheckRequest {
  symbol: string
  watchlistId: string
}

export interface SymbolCheckResult {
  symbol: string
  watchlistId: string
  status: SymbolCheckStatus
  message?: string
}

export class StockEventsApiError extends Data.TaggedError('StockEventsApiError')<{
  message: string
  status: number
  /** What tells apart two failures of the same status. */
  code?: string
}> {}

interface StockEventsResponseBody {
  data?: unknown
  error?: { code?: string; message?: string }
}

function stockEventsFetch(
  apiKey: string,
  path: string,
  init: { method?: string; body?: unknown; idempotencyKey?: string } = {},
): Effect.Effect<unknown, StockEventsApiError, Http> {
  return Effect.gen(function* () {
    const http = yield* Http
    const { response, body } = yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await http.request(`${STOCK_EVENTS_BASE_URL}${path}`, {
          method: init.method || 'GET',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            Accept: 'application/json',
            ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            ...(init.idempotencyKey ? { 'Idempotency-Key': init.idempotencyKey } : {}),
          },
          ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
          signal,
        })
        // A 204 has no body, and an error may come without a JSON one.
        const body = (await response.json().catch(() => null)) as StockEventsResponseBody | null
        return { response, body }
      },
      catch: () =>
        new StockEventsApiError({ message: 'No se pudo conectar con Stock Events', status: 502 }),
    }).pipe(
      Effect.timeout(DEFAULT_TIMEOUT),
      Effect.catchTag('TimeoutError', () =>
        Effect.fail(
          new StockEventsApiError({ message: 'Stock Events no respondió a tiempo', status: 504 }),
        ),
      ),
    )
    if (!response.ok) {
      return yield* new StockEventsApiError({
        message: describeApiError(response.status, body?.error),
        status: response.status,
        code: body?.error?.code,
      })
    }
    return body?.data ?? null
  })
}

function describeApiError(
  status: number,
  error: { code?: string; message?: string } | undefined,
): string {
  if (status === 401)
    return 'API key inválida o revocada. Revisa la clave de Stock Events en Configuración.'
  if (status === 403)
    return 'La cuenta de Stock Events no tiene acceso Pro activo. Revisa la clave de Stock Events en Configuración.'
  return error?.message || `Stock Events respondió con estado ${status}`
}

export function listStockEventsWatchlists(
  apiKey: string,
): Effect.Effect<StockEventsWatchlist[], StockEventsApiError, Http> {
  return stockEventsFetch(apiKey, '/watchlists').pipe(
    Effect.map((data) => {
      if (!Array.isArray(data)) return []
      return data
        .map((item) => {
          const raw = (item || {}) as Record<string, unknown>
          return {
            id: String(raw.id || ''),
            name: String(raw.name || ''),
            ...(raw.currency ? { currency: String(raw.currency) } : {}),
          }
        })
        .filter((watchlist) => Boolean(watchlist.id))
    }),
  )
}

export function listWatchlistSymbols(
  apiKey: string,
  watchlistId: string,
): Effect.Effect<string[], StockEventsApiError, Http> {
  return stockEventsFetch(apiKey, `/watchlists/${encodeURIComponent(watchlistId)}/symbols`).pipe(
    Effect.map((data) => {
      if (!Array.isArray(data)) return []
      return data
        .map((entry) => {
          const raw = (entry || {}) as Record<string, unknown>
          return raw.isDeleted === true
            ? ''
            : String(raw.symbol || '')
                .trim()
                .toUpperCase()
        })
        .filter(Boolean)
    }),
  )
}

export function addSymbolToWatchlist(
  apiKey: string,
  watchlistId: string,
  symbol: string,
): Effect.Effect<void, StockEventsApiError, Http> {
  return stockEventsFetch(apiKey, `/watchlists/${encodeURIComponent(watchlistId)}/symbols`, {
    method: 'POST',
    body: { symbol },
  }).pipe(Effect.asVoid)
}

function removeSymbolFromWatchlist(
  apiKey: string,
  watchlistId: string,
  symbol: string,
): Effect.Effect<void, StockEventsApiError, Http> {
  return stockEventsFetch(
    apiKey,
    `/watchlists/${encodeURIComponent(watchlistId)}/symbols/${encodeURIComponent(symbol)}`,
    { method: 'DELETE' },
  ).pipe(Effect.asVoid)
}

/** A 4xx says no to the symbol, except those that only ask to try again later. */
function isSymbolRejection(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429
}

/**
 * Verifies each symbol against Stock Events without leaving side effects:
 * symbols already present in the target watchlist are reported as such; the
 * rest are validated with an add + immediate delete dry run, so a rejected
 * add means Stock Events does not recognise the ticker.
 */
export function checkStockEventsSymbols(
  apiKey: string,
  checks: SymbolCheckRequest[],
): Effect.Effect<SymbolCheckResult[], StockEventsApiError, Http> {
  return Effect.gen(function* () {
    const symbolsByWatchlist = new Map<string, Set<string>>()

    function watchlistSymbols(
      watchlistId: string,
    ): Effect.Effect<Set<string>, StockEventsApiError, Http> {
      const cached = symbolsByWatchlist.get(watchlistId)
      if (cached) return Effect.succeed(cached)
      return listWatchlistSymbols(apiKey, watchlistId).pipe(
        Effect.map((symbols) => {
          const set = new Set(symbols)
          symbolsByWatchlist.set(watchlistId, set)
          return set
        }),
      )
    }

    const results: SymbolCheckResult[] = []
    for (const check of checks) {
      const symbol = check.symbol.trim().toUpperCase()
      const watchlistId = check.watchlistId.trim()
      if (!symbol || !watchlistId) {
        results.push({ symbol, watchlistId, status: 'error', message: 'Falta símbolo o lista' })
        continue
      }
      const result = yield* Effect.gen(function* () {
        const existing = yield* watchlistSymbols(watchlistId)
        if (existing.has(symbol)) {
          return { symbol, watchlistId, status: 'in-watchlist' } satisfies SymbolCheckResult
        }
        yield* addSymbolToWatchlist(apiKey, watchlistId, symbol)
        yield* removeSymbolFromWatchlist(apiKey, watchlistId, symbol).pipe(Effect.ignore)
        return { symbol, watchlistId, status: 'detected' } satisfies SymbolCheckResult
      }).pipe(
        Effect.catchIf(
          (error) => error.status !== 401 && error.status !== 403,
          (error) =>
            Effect.succeed({
              symbol,
              watchlistId,
              status: isSymbolRejection(error.status) ? 'not-detected' : 'error',
              message: error.message,
            } satisfies SymbolCheckResult),
        ),
      )
      results.push(result)
    }
    return results
  })
}

/**
 * Ensures the symbol belongs to the target watchlist and then registers the
 * transaction. Stock Events keeps holdings per watchlist symbol, so the add
 * step is required for symbols that were never synced before. Stock Events keeps
 * each `idempotencyKey` for good: repeated with the same body it answers with what
 * it created, and with another one it fails with `idempotency_key_conflict`.
 */
export function createStockEventsTransaction(
  apiKey: string,
  payload: StockEventsTransactionPayload,
  idempotencyKey?: string,
): Effect.Effect<StockEventsCreatedTransaction, StockEventsApiError, Http> {
  return Effect.gen(function* () {
    const symbol = payload.symbol.trim().toUpperCase()
    if (!symbol.startsWith('CASH_')) {
      const existing = yield* listWatchlistSymbols(apiKey, payload.watchlistId)
      if (!existing.includes(symbol)) {
        yield* addSymbolToWatchlist(apiKey, payload.watchlistId, symbol)
      }
    }
    const data = yield* stockEventsFetch(apiKey, '/transactions', {
      method: 'POST',
      body: { ...payload, symbol },
      idempotencyKey,
    })
    const raw = (data || {}) as Record<string, unknown>
    return {
      id: String(raw.id || ''),
      watchlistId: String(raw.watchlistId || payload.watchlistId),
      symbol: String(raw.symbol || symbol),
    }
  })
}
