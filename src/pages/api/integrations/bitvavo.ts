import { bitvavoHttpForRequest } from '../../../lib/server/bitvavo/test-http'
import * as accounts from '../../../db/repositories/accounts'
import * as market from '../../../db/repositories/market'
import type { APIRoute } from 'astro'
import type { IntegrationConnectionState } from '../../../domain/integrations/types'
import { z } from 'zod'
import { getDb } from '../../../db/client'
import { RejectedCommandError } from '../../../db/repositories/shared'
import { getRuntimeEnv } from '../../../lib/server/runtime-env'
import { jsonResponse, requirePrincipal, withApiErrorHandling } from '../../../lib/server/api-auth'
import {
  configureBitvavo,
  previewBitvavo,
  confirmBitvavo,
  syncBitvavo,
  disconnectBitvavo,
  connectionSchema,
  getBitvavoConnectionState,
} from '../../../lib/server/bitvavo/import'
import { linkProviderMovementInstrument } from '../../../lib/server/integrations/movement-link'
import { runServer } from '../../../lib/server/runtime'
import { deliverInBackground } from '../../../lib/server/stockevents-background'
import { DataEncryptionError } from '../../../lib/server/crypto/data-encryption'
import {
  IntegrationCredentialError,
  IntegrationInputError,
  IntegrationLeaseError,
  IntegrationProviderError,
  IntegrationProviderNotFoundError,
  IntegrationRateLimitError,
  IntegrationRetryableError,
  IntegrationStateError,
  IntegrationValidationError,
} from '../../../lib/server/integrations/errors'

const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('preview') }).strict(),
  z.object({ action: z.literal('sync') }).strict(),
  z.object({ action: z.literal('retrySkipped') }).strict(),
  z
    .object({
      action: z.literal('confirm'),
      previewId: z.string(),
      resolutions: z.array(
        z
          .object({
            externalId: z.string(),
            transactionId: z.string().nullable().optional(),
            occurrenceId: z.string().nullable().optional(),
          })
          .strict(),
      ),
    })
    .strict(),
  z
    .object({
      action: z.literal('linkInstrument'),
      transactionId: z.string(),
      instrumentId: z.string(),
    })
    .strict(),
])

async function handle(
  locals: App.Locals,
  work: (context: {
    db: ReturnType<typeof getDb>
    userId: string
    env: ReturnType<typeof getRuntimeEnv>
  }) => Promise<Response>,
) {
  return withApiErrorHandling('/api/integrations/bitvavo', async () => {
    const principal = requirePrincipal(locals)
    const context = { db: getDb(), userId: principal.userId, env: getRuntimeEnv(locals) }
    try {
      return await work(context)
    } catch (error) {
      if (error instanceof z.ZodError || error instanceof SyntaxError)
        return jsonResponse({ error: 'Configuración o solicitud inválida.' }, 400)
      if (
        error instanceof RejectedCommandError ||
        error instanceof IntegrationValidationError ||
        error instanceof IntegrationStateError ||
        error instanceof IntegrationLeaseError ||
        error instanceof IntegrationInputError ||
        error instanceof IntegrationProviderNotFoundError
      )
        return jsonResponse({ error: error.message }, 409)
      if (error instanceof IntegrationCredentialError)
        return jsonResponse({ error: error.message }, 422)
      if (error instanceof IntegrationRateLimitError)
        return jsonResponse({ error: error.message }, 429)
      // Our own sanitized messages: the provider body never reaches the client.
      if (error instanceof DataEncryptionError)
        return jsonResponse({ error: `Cifrado de credenciales: ${error.message}` }, 503)
      if (error instanceof IntegrationProviderError || error instanceof IntegrationRetryableError)
        return jsonResponse({ error: error.message }, 502)
      throw error
    }
  })
}
export const GET: APIRoute = async ({ locals }) =>
  handle(locals, async ({ db, userId }) => {
    const { connection, skipped } = await runServer(db, getBitvavoConnectionState(userId))
    const links = await runServer(db, market.listUserInstrumentsByUser(userId))
    const instruments = (
      await runServer(db, market.listInstrumentsByIds(links.map((link) => link.instrumentId)))
    ).map((instrument) => ({
      id: instrument.id,
      symbol: instrument.symbol,
      name: instrument.name,
    }))
    const destinations = (await runServer(db, accounts.listByUser(userId)))
      .filter(
        (account) =>
          account.currency === 'EUR' && account.kind !== 'liability' && !account.isArchived,
      )
      .map((account) => ({ id: account.id, name: account.name }))
    const state: IntegrationConnectionState | null = connection
      ? {
          ...connection,
          imported: connection.lastSuccessAt != null,
          skipped,
        }
      : null
    return jsonResponse(
      { configured: Boolean(state), destinations, instruments, connection: state },
      200,
    )
  })
export const PUT: APIRoute = async ({ locals, request }) =>
  handle(locals, async ({ db, userId, env }) => {
    await runServer(
      db,
      configureBitvavo(userId, env, connectionSchema.parse(await request.json())),
      bitvavoHttpForRequest(request, requirePrincipal(locals), env),
    )
    return jsonResponse({ configured: true }, 200)
  })
export const POST: APIRoute = async ({ locals, request }) =>
  handle(locals, async ({ db, userId, env }) => {
    const action = actionSchema.parse(await request.json())
    const afterImport = (result: unknown) => {
      deliverInBackground(request, locals)
      return jsonResponse(result, 200)
    }
    switch (action.action) {
      case 'preview':
        return jsonResponse(
          await runServer(
            db,
            previewBitvavo(userId, env),
            bitvavoHttpForRequest(request, requirePrincipal(locals), env),
          ),
          200,
        )
      case 'sync':
      case 'retrySkipped':
        return afterImport(
          await runServer(
            db,
            syncBitvavo(userId, env, { retrySkipped: action.action === 'retrySkipped' }),
            bitvavoHttpForRequest(request, requirePrincipal(locals), env),
          ),
        )
      case 'confirm':
        return afterImport(
          await runServer(db, confirmBitvavo(userId, action.previewId, action.resolutions)),
        )
      case 'linkInstrument':
        await runServer(
          db,
          linkProviderMovementInstrument(userId, action.transactionId, action.instrumentId),
        )
        return jsonResponse({ linked: true }, 200)
    }
  })
export const DELETE: APIRoute = async ({ locals }) =>
  handle(locals, async ({ db, userId }) => {
    await runServer(db, disconnectBitvavo(userId))
    return jsonResponse({ configured: false }, 200)
  })
