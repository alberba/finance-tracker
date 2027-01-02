import type { APIRoute } from 'astro'
import { z } from 'zod'

import { getDb } from '../../../db/client'
import { RejectedCommandError } from '../../../db/repositories/shared'
import type {
  ProviderOperation,
  ReconciliationResolutionResult,
  ReconciliationReview,
} from '../../../domain/integrations/types'
import { jsonResponse, requirePrincipal, withApiErrorHandling } from '../../../lib/server/api-auth'
import {
  fulfilOccurrenceWithParts,
  listPendingReconciliationReviews,
  mergeImportedTwin,
  resolveReconciliationReview,
} from '../../../lib/server/reconciliation/service'
import { runServer } from '../../../lib/server/runtime'
import { deliverInBackground } from '../../../lib/server/stockevents-background'

const decisionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('create') }).strict(),
  z.object({ kind: z.literal('linkOccurrence'), occurrenceId: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('linkMovement'), transactionId: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('mergeTwin'), transactionId: z.string().min(1) }).strict(),
])

const requestSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('resolve'),
      operationId: z.string().min(1),
      decision: decisionSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('fulfil'),
      occurrenceId: z.string().min(1),
      transactionIds: z.array(z.string().min(1)).min(1).max(100),
      plan: z
        .object({
          description: z.string().trim().min(1),
          categoryId: z.string().min(1),
          accountingMonth: z.number().int().min(1).max(12).nullable(),
        })
        .partial()
        .strict(),
    })
    .strict(),
])

function publicOperation(row: ProviderOperation & { userId?: string }): ProviderOperation {
  return {
    id: row.id,
    connectionId: row.connectionId,
    provider: row.provider,
    externalId: row.externalId,
    executedAt: row.executedAt,
    timeZone: row.timeZone,
    side: row.side,
    instrumentId: row.instrumentId,
    symbol: row.symbol,
    quantity: row.quantity,
    unitPrice: row.unitPrice,
    fee: row.fee,
    amount: row.amount,
    currency: row.currency,
    compatibility: row.compatibility,
    compatibilityReason: row.compatibilityReason,
    ...(row.version !== undefined ? { version: row.version } : {}),
    ...(row.createdAt !== undefined ? { createdAt: row.createdAt } : {}),
    ...(row.updatedAt !== undefined ? { updatedAt: row.updatedAt } : {}),
  }
}

export const GET: APIRoute = async ({ locals }) =>
  withApiErrorHandling('/api/integrations/reconciliation', async () => {
    const principal = requirePrincipal(locals)
    const reviews = await runServer(getDb(), listPendingReconciliationReviews(principal.userId))
    const publicReviews: ReconciliationReview[] = reviews.map((review) => ({
      operation: publicOperation(review.operation),
      reason: review.reason,
      proposals: review.proposals,
      linkedMovement: review.linkedMovement,
    }))
    return jsonResponse({ reviews: publicReviews }, 200)
  })

export const POST: APIRoute = async ({ locals, request }) =>
  withApiErrorHandling('/api/integrations/reconciliation', async () => {
    const principal = requirePrincipal(locals)
    try {
      const input = requestSchema.parse(await request.json())
      if (input.action === 'fulfil') {
        const { occurrenceId, transactionIds, plan } = input
        const fulfilled = await runServer(
          getDb(),
          fulfilOccurrenceWithParts(principal.userId, occurrenceId, transactionIds, plan),
        )
        return jsonResponse(fulfilled, 200)
      }
      const { operationId, decision } = input
      if (decision.kind === 'mergeTwin') {
        const { transactionId } = await runServer(
          getDb(),
          mergeImportedTwin(principal.userId, operationId, decision.transactionId),
        )
        const merged: ReconciliationResolutionResult = {
          outcome: 'linked',
          operationId,
          transactionId,
          occurrenceId: null,
          reason: null,
        }
        return jsonResponse(merged, 200)
      }
      const result = await runServer(
        getDb(),
        resolveReconciliationReview(principal.userId, operationId, decision),
      )
      if (result.outcome === 'created') deliverInBackground(request, locals)
      const outcome: ReconciliationResolutionResult['outcome'] =
        result.outcome === 'created' ||
        result.outcome === 'linked' ||
        result.outcome === 'incompatible'
          ? result.outcome
          : 'review'
      const body: ReconciliationResolutionResult = {
        outcome,
        operationId: result.operation?.id ?? input.operationId,
        transactionId: result.movement?.id ?? result.link?.transactionId ?? null,
        occurrenceId: result.occurrence?.id ?? null,
        reason: result.reason,
      }
      return jsonResponse(body, 200)
    } catch (error) {
      if (error instanceof z.ZodError || error instanceof SyntaxError) {
        return jsonResponse({ error: 'Solicitud de conciliación inválida.' }, 400)
      }
      if (error instanceof RejectedCommandError) {
        return jsonResponse({ error: error.message }, 409)
      }
      throw error
    }
  })
