/**
 * Client adapter for the generic reconciliation endpoint (#664).
 * Provider-agnostic: it sends and receives canonical records and decisions.
 */

import { Data, Effect } from 'effect'

import type {
  ReconciliationResolutionResult,
  ReconciliationReview,
  ReconciliationReviewDecision,
} from '../../domain/integrations/types'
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

const postReconciliation = <Result>(
  request: object,
  fallback: string,
): Effect.Effect<Result, ReconciliationRequestError, ClientHttp> =>
  Effect.gen(function* () {
    const response = yield* sendRequest('/api/integrations/reconciliation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(request),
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
          message: yield* failureMessage(response, fallback),
        }),
      )
    }
    const body = yield* readJson(response).pipe(
      Effect.mapError(
        () =>
          new ReconciliationRequestError({ message: 'La respuesta de conciliación no es válida.' }),
      ),
    )
    return body as Result
  })

export const resolveReconciliationReview = (
  operationId: string,
  decision: ReconciliationReviewDecision,
) =>
  postReconciliation<ReconciliationResolutionResult>(
    { action: 'resolve', operationId, decision },
    'No se pudo conciliar la operación.',
  )

/** «Es la misma» when confirming an occurrence whose purchase was already imported. */
export const fulfilOccurrence = (
  occurrenceId: string,
  transactionIds: readonly string[],
  plan: { description?: string; categoryId?: string; accountingMonth?: number | null },
) =>
  postReconciliation<{ transactionId: string }>(
    { action: 'fulfil', occurrenceId, transactionIds, plan },
    'No se pudo confirmar con la compra importada.',
  )
