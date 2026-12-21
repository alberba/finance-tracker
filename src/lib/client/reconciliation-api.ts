/**
 * Client adapter for the generic reconciliation endpoint (#664).
 * Provider-agnostic: it sends and receives canonical records and decisions.
 */

import { Data, Effect } from 'effect'

import type {
  ReconciliationResolutionResult,
  ReconciliationReview,
  ReconciliationReviewDecision,
} from '../integration-types'
import { readJson, sendRequest, type ClientHttp } from './http'

export class ReconciliationRequestError extends Data.TaggedError('ReconciliationRequestError')<{
  readonly message: string
}> {}

function failureMessage(response: Response, fallback: string): Effect.Effect<string> {
  return readJson(response).pipe(
    Effect.map((body) => {
      const message = (body as { error?: unknown } | null)?.error
      return typeof message === 'string' && message.trim() ? message : fallback
    }),
    Effect.orElseSucceed(() => fallback),
  )
}

export const listReconciliationReviews = (): Effect.Effect<
  ReconciliationReview[],
  ReconciliationRequestError,
  ClientHttp
> =>
  Effect.gen(function* () {
    const response = yield* sendRequest('/api/integrations/reconciliation', {
      method: 'GET',
      headers: { Accept: 'application/json' },
    }).pipe(
      Effect.mapError(
        () =>
          new ReconciliationRequestError({
            message: 'No se pudo conectar con el servidor.',
          }),
      ),
    )
    if (!response.ok) {
      return yield* Effect.fail(
        new ReconciliationRequestError({
          message: yield* failureMessage(
            response,
            'No se pudieron cargar las operaciones pendientes.',
          ),
        }),
      )
    }
    const body = yield* readJson(response).pipe(
      Effect.mapError(
        () =>
          new ReconciliationRequestError({ message: 'La respuesta de conciliación no es válida.' }),
      ),
    )
    const reviews = (body as { reviews?: unknown } | null)?.reviews
    if (!Array.isArray(reviews)) {
      return yield* Effect.fail(
        new ReconciliationRequestError({ message: 'La respuesta de conciliación no es válida.' }),
      )
    }
    return reviews as ReconciliationReview[]
  })

export const resolveReconciliationReview = (
  operationId: string,
  decision: ReconciliationReviewDecision,
): Effect.Effect<ReconciliationResolutionResult, ReconciliationRequestError, ClientHttp> =>
  Effect.gen(function* () {
    const response = yield* sendRequest('/api/integrations/reconciliation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ action: 'resolve', operationId, decision }),
    }).pipe(
      Effect.mapError(
        () =>
          new ReconciliationRequestError({
            message: 'No se pudo conectar con el servidor.',
          }),
      ),
    )
    if (!response.ok) {
      return yield* Effect.fail(
        new ReconciliationRequestError({
          message: yield* failureMessage(response, 'No se pudo conciliar la operación.'),
        }),
      )
    }
    const body = yield* readJson(response).pipe(
      Effect.mapError(
        () =>
          new ReconciliationRequestError({ message: 'La respuesta de conciliación no es válida.' }),
      ),
    )
    return body as ReconciliationResolutionResult
  })
