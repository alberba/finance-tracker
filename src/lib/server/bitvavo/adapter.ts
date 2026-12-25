/**
 * Bitvavo provider adapter (#660).
 *
 * This is the only module that translates Bitvavo's HTTP client and
 * accounting contract into the common provider contract. Signing, endpoint,
 * pagination, rate limits and contract validation remain in `client.ts` and
 * its fixtures/tests; the common engine only sees normalized records.
 */

import { Effect } from 'effect'
import { z } from 'zod'
import { transaction, type DatabaseError } from '../../../db/database'
import * as market from '../../../db/repositories/market'
import type {
  IntegrationServices,
  NormalizedExternalRecord,
  ProviderAdapter,
  ProviderResolution,
  ProviderRangeResult,
} from '../integrations/contract'
import {
  IntegrationCredentialError,
  IntegrationInputError,
  IntegrationProviderError,
  IntegrationRateLimitError,
  type IntegrationAdapterError,
} from '../integrations/errors'
import { registerProviderAdapter } from '../integrations/registry'
import { recordSyncChange } from '../sync/record-change'
import { BITVAVO_PROVIDER_PRESENTATION } from '../../bitvavo/provider'
import {
  fetchBitvavoHistory,
  InvalidCredential,
  NonEuroOperation,
  ProviderError,
  RateLimit,
  type BitvavoCredentials,
  type BitvavoHistory,
  type ClientError,
} from './client'

export const BITVAVO_OVERLAP_MS = 7 * 86_400_000

const timeZone = z.string().refine((zone) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone })
    return true
  } catch {
    return false
  }
})

const settingsFields = {
  startDate: z.iso.date(),
  timeZone,
}

const settingsSchema = z.object(settingsFields).strict()

const credentialSchema = z
  .object({
    apiKey: z.string().trim().min(1).max(512),
    apiSecret: z.string().trim().min(1).max(512),
  })
  .strict()

/** Credentials are optional once connected: omitting both keeps the stored key. */
export const connectionSchema = z
  .object({
    apiKey: z.string().trim().min(1).max(512).optional(),
    apiSecret: z.string().trim().min(1).max(512).optional(),
    accountId: z.string().min(1),
    ...settingsFields,
  })
  .strict()

export type BitvavoSettings = z.infer<typeof settingsSchema>
export type BitvavoConnectionInput = z.infer<typeof connectionSchema>
export type { BitvavoCredentials }

export function mapBitvavoError(error: ClientError | NonEuroOperation): IntegrationAdapterError {
  if (error instanceof InvalidCredential) {
    return new IntegrationCredentialError({ message: error.message })
  }
  if (error instanceof RateLimit) {
    return new IntegrationRateLimitError({
      message: error.message,
      retryAfterMs: error.retryAfterMs,
    })
  }
  if (error instanceof ProviderError) {
    return new IntegrationProviderError({ message: error.message, retryable: error.retryable })
  }
  if (error instanceof NonEuroOperation) {
    return new IntegrationInputError({ message: error.message })
  }
  return new IntegrationProviderError({
    message: 'No se pudo contactar con Bitvavo.',
    retryable: true,
  })
}

/** First day requested from Bitvavo: UTC midnight minus a day covers every zone. */
function rangeStart(startDate: string): number {
  return Math.max(0, Date.parse(`${startDate}T00:00:00Z`) - 86_400_000)
}

/** Converts the client's history result into normalized external records. */
function adaptHistory(history: BitvavoHistory): readonly NormalizedExternalRecord[] {
  return [
    ...history.operations.map((operation) => ({
      externalId: operation.externalId,
      executedAt: operation.executedAt,
      timeZone: operation.timeZone,
      side: operation.side,
      symbol: operation.symbol,
      quantity: operation.quantity,
      unitPrice: operation.unitPrice,
      fee: operation.fee,
      amount: operation.cashAmount,
      currency: operation.currency,
      compatibility: 'compatible' as const,
    })),
    ...history.incompatible.map((operation) => ({
      externalId: operation.externalId,
      executedAt: operation.executedAt,
      compatibility: 'incompatible' as const,
      compatibilityReason: operation.reason,
    })),
  ]
}

export const bitvavoAdapter: ProviderAdapter<BitvavoCredentials, BitvavoSettings> = {
  id: 'bitvavo',
  presentation: BITVAVO_PROVIDER_PRESENTATION,
  capabilities: {
    overlapMs: BITVAVO_OVERLAP_MS,
    compatibility: 'per-record',
    resolvesInstrument: true,
    resolvesMappings: false,
  },
  parseSettings: (input) =>
    Effect.try({
      try: () => settingsSchema.parse(input),
      catch: () => new IntegrationInputError({ message: 'Configuración de Bitvavo inválida.' }),
    }),
  parseCredentials: (secret) =>
    Effect.try({
      try: () => credentialSchema.parse(JSON.parse(secret)),
      catch: () => new IntegrationInputError({ message: 'Credenciales de Bitvavo inválidas.' }),
    }),
  validateAccount: ({ account }) =>
    account.currency !== 'EUR' || account.kind === 'liability' || account.isArchived
      ? Effect.fail(new IntegrationInputError({ message: 'Selecciona una cuenta EUR propia.' }))
      : Effect.void,
  validateCredentials: ({ credentials, settings, now }) =>
    fetchBitvavoHistory(credentials, {
      from: now - 86_400_000,
      to: now,
      timeZone: settings.timeZone,
    }).pipe(Effect.mapError(mapBitvavoError), Effect.asVoid),
  initialFrom: (settings) => rangeStart(settings.startDate),
  fetchRange: ({
    credentials,
    settings,
    from,
    to,
  }): Effect.Effect<
    ProviderRangeResult,
    IntegrationAdapterError | DatabaseError,
    IntegrationServices
  > =>
    fetchBitvavoHistory(credentials, {
      from,
      to,
      timeZone: settings.timeZone,
      startDate: settings.startDate,
    }).pipe(
      Effect.mapError(mapBitvavoError),
      Effect.map((history) => ({ records: adaptHistory(history) })),
    ),
  resolve: ({
    record,
    userId,
  }): Effect.Effect<
    ProviderResolution | null,
    IntegrationAdapterError | DatabaseError,
    IntegrationServices
  > =>
    Effect.gen(function* () {
      if (record.compatibility === 'incompatible') return null
      if (!record.symbol) return null
      const links = yield* market.listUserInstrumentsByUser(userId)
      const instruments = yield* market.listInstrumentsByIds(links.map((link) => link.instrumentId))
      const symbol = record.symbol.toUpperCase()
      const matches = instruments.filter(
        (instrument) => instrument.normalizedSymbol === symbol && instrument.market === 'cripto',
      )
      if (matches.length === 1) return { instrumentId: matches[0].id }
      const newSymbol = record.symbol
      // Open devices only load an instrument they do not know when its link is published.
      return yield* transaction(
        Effect.gen(function* () {
          const catalog = yield* market.findOrCreateInstrument({
            symbol: newSymbol,
            market: 'cripto',
            type: 'crypto',
            currency: 'EUR',
          })
          const { userInstrument, created } = yield* market.ensureUserInstrument(userId, catalog.id)
          if (created) {
            yield* recordSyncChange(userId, {
              entityType: 'userInstrument',
              entityId: userInstrument.id,
              changeType: 'create',
              payload: userInstrument,
              audit: true,
            })
          }
          return { instrumentId: catalog.id }
        }),
      )
    }),
  shouldResetCursor: (previous, next) => next.startDate < previous.startDate,
}

/** Explicit provider registration: only the provider module names itself. */
registerProviderAdapter(bitvavoAdapter)
