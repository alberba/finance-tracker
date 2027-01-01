import { Effect } from 'effect'

import type { StockEventsTransactionPayload } from '../domain/stockevents/transaction-payload'
import { requestApiJson } from '../lib/client/api-client'
import { ApiClientError } from '../lib/client/api-error'
import { reportApiErrorToSentry } from '../lib/client/error-reporting'
import type { ClientHttp } from '../lib/client/http'
import type {
  StockEventsCreatedTransaction,
  StockEventsWatchlist,
  SymbolCheckRequest,
  SymbolCheckResult,
} from '../lib/server/stockevents'

export type {
  StockEventsCreatedTransaction,
  StockEventsWatchlist,
  SymbolCheckRequest,
  SymbolCheckResult,
}

export interface StockEventsCredentialStatus {
  configured: boolean
  /** Which key it is, as the server masks it; empty without one. */
  maskedKey: string
}

const credentialStatus = (
  body: Partial<StockEventsCredentialStatus>,
): StockEventsCredentialStatus => ({
  configured: body.configured === true,
  maskedKey: body.maskedKey ?? '',
})

export const fetchStockEventsCredentialStatus = (): Effect.Effect<
  StockEventsCredentialStatus,
  ApiClientError,
  ClientHttp
> =>
  requestApiJson<Partial<StockEventsCredentialStatus>>('/api/integrations/stockevents', {
    fallbackMessage: 'No se pudo consultar la credencial de Stock Events',
  }).pipe(Effect.map(credentialStatus))

export const saveStockEventsCredential = (
  apiKey: string,
): Effect.Effect<StockEventsCredentialStatus, ApiClientError, ClientHttp> => {
  return requestApiJson<Partial<StockEventsCredentialStatus>>('/api/integrations/stockevents', {
    method: 'PUT',
    body: { apiKey: apiKey.trim() },
    fallbackMessage: 'No se pudo guardar la credencial de Stock Events',
  }).pipe(Effect.map(credentialStatus))
}

export const removeStockEventsCredential = (): Effect.Effect<
  StockEventsCredentialStatus,
  ApiClientError,
  ClientHttp
> =>
  requestApiJson<Partial<StockEventsCredentialStatus>>('/api/integrations/stockevents', {
    method: 'DELETE',
    fallbackMessage: 'No se pudo quitar la credencial de Stock Events',
  }).pipe(Effect.map(credentialStatus))

export const fetchStockEventsWatchlists = (): Effect.Effect<
  StockEventsWatchlist[],
  ApiClientError,
  ClientHttp
> =>
  requestApiJson<{ watchlists?: StockEventsWatchlist[] }>('/api/stockevents/watchlists', {
    fallbackMessage: 'No se pudieron cargar las listas de Stock Events',
  }).pipe(Effect.map((body) => body.watchlists || []))

export const checkStockEventsSymbols = (
  checks: SymbolCheckRequest[],
): Effect.Effect<SymbolCheckResult[], ApiClientError, ClientHttp> =>
  requestApiJson<{ results?: SymbolCheckResult[] }>('/api/stockevents/check-symbols', {
    method: 'POST',
    body: { checks },
    fallbackMessage: 'No se pudieron comprobar los símbolos',
  }).pipe(Effect.map((body) => body.results || []))

/** Null when the server had already sent that movement. */
export const createStockEventsTransaction = (
  transaction: StockEventsTransactionPayload,
  movement: { movementId: string; occurrenceId?: string },
): Effect.Effect<StockEventsCreatedTransaction | null, ApiClientError, ClientHttp> => {
  const endpoint = '/api/stockevents/transactions'
  const fallbackMessage = 'No se pudo crear la transacción en Stock Events'
  return requestApiJson<{ transaction?: StockEventsCreatedTransaction; alreadySent?: boolean }>(
    endpoint,
    {
      method: 'POST',
      body: { transaction, ...movement },
      fallbackMessage,
    },
  ).pipe(
    Effect.flatMap((body) => {
      if (body.alreadySent) return Effect.succeed(null)
      if (!body.transaction) {
        // Un 2xx sin transacción es un contrato roto del servidor, no un error de quien usa la app.
        const error = new ApiClientError('invalid-response', { endpoint, fallbackMessage })
        void reportApiErrorToSentry(error)
        return Effect.fail(error)
      }
      return Effect.succeed(body.transaction)
    }),
  )
}

const undelivered = (body: { undelivered?: number }): number => body.undelivered ?? 0

/** How many trades have not reached Stock Events. */
export const fetchUndelivered = (): Effect.Effect<number, ApiClientError, ClientHttp> =>
  requestApiJson<{ undelivered?: number }>('/api/stockevents/deliveries', {
    fallbackMessage: 'No se pudo consultar lo enviado a Stock Events',
  }).pipe(Effect.map(undelivered))

/** Sends them again, and says how many are left. */
export const retryUndelivered = (): Effect.Effect<number, ApiClientError, ClientHttp> =>
  requestApiJson<{ undelivered?: number }>('/api/stockevents/deliveries', {
    method: 'POST',
    body: {},
    fallbackMessage: 'No se pudo reintentar el envío a Stock Events',
  }).pipe(Effect.map(undelivered))
