/**
 * Bitvavo integration facade (#661) over the common provider engine (#660).
 *
 * Every read and write goes through the generic model: connection settings
 * and state in `integration_connections`, canonical records in
 * `provider_operations`, provenance in `movement_links`, credentials in
 * `integration_credentials` and previews in `integration_previews`. This
 * module only keeps Bitvavo's contract-specific behaviour: credential/pair
 * validation, first-import account rules and timezone rematerialization.
 * Preview, confirmation and incremental sync all delegate matching and
 * movement/occurrence reconciliation to the common service (#662/#663).
 */

import { Data, Effect } from 'effect'

import { DatabaseError, transaction, type Database } from '../../../db/database'
import * as credentials from '../../../db/repositories/integration-credentials'
import * as integrations from '../../../db/repositories/integrations'
import type {
  IntegrationConnectionRow,
  ProviderOperationRow,
} from '../../../db/repositories/integrations'
import { RejectedCommandError } from '../../../db/repositories/shared'
import type {
  IntegrationDuplicateResolution,
  IntegrationPreview,
  IntegrationSyncCounts,
  IntegrationSyncStatus,
} from '../../integration-types'
import { DataEncryptionError, type DataEncryptionEnv } from '../crypto/data-encryption'
import {
  confirmIntegrationPreview,
  configureIntegration,
  disconnectIntegration,
  previewIntegration,
  syncIntegration,
  type SyncIntegrationResult,
} from '../integrations/engine'
import type { IntegrationError } from '../integrations/errors'
import { reconcileProviderOperation } from '../reconciliation/service'
import { recordReadOnlyChange } from '../sync/read-only-changes'
import { Http } from '../http'
import {
  BITVAVO_OVERLAP_MS,
  connectionSchema,
  type BitvavoConnectionInput,
  type BitvavoSettings,
} from './adapter'

export { connectionSchema }

/** Each sync re-reads this much before the cursor to catch remote corrections. */
export const SYNC_OVERLAP_MS = BITVAVO_OVERLAP_MS

export class ImportError extends Data.TaggedError('ImportError')<{ message: string }> {}

type FacadeFailure =
  DatabaseError | DataEncryptionError | IntegrationError | RejectedCommandError | ImportError

type ConnectionInput = BitvavoConnectionInput

function listBitvavoConnections(userId: string) {
  return integrations
    .listConnectionsByUser(userId)
    .pipe(Effect.map((rows) => rows.filter((row) => row.provider === 'bitvavo')))
}

function activeConnection(
  userId: string,
): Effect.Effect<IntegrationConnectionRow, RejectedCommandError | DatabaseError, Database> {
  return Effect.gen(function* () {
    const rows = yield* listBitvavoConnections(userId)
    const active = rows.find((row) => row.settings != null)
    if (!active) {
      return yield* Effect.fail(new RejectedCommandError('Conecta Bitvavo primero.'))
    }
    return active
  })
}

function settingsOf(connection: { settings?: Record<string, unknown> | null }): {
  startDate: string | null
  timeZone: string | null
} {
  const settings = connection.settings ?? {}
  return {
    startDate: typeof settings.startDate === 'string' ? settings.startDate : null,
    timeZone: typeof settings.timeZone === 'string' ? settings.timeZone : null,
  }
}

/**
 * Existing connection for a user (active or the disconnected shell left by
 * `disconnectBitvavo`), so a reconnect reuses its identity and records.
 */
function existingConnection(
  userId: string,
): Effect.Effect<IntegrationConnectionRow | undefined, DatabaseError, Database> {
  return listBitvavoConnections(userId).pipe(
    Effect.map((rows) => rows.find((row) => row.settings != null) ?? rows[0]),
  )
}

/**
 * Rewrites the local date/time of every linked movement in a connection from
 * its UTC instant when the configured timezone changes. Each correction goes
 * through the common reconciliation service (operation + movement + sync
 * changes in one transaction, idempotent). Operations without a link only
 * update their stored timezone; one waiting for review keeps waiting, since the
 * next sync would take an old timezone for a correction and could import it.
 */
function rematerialize(
  userId: string,
  connection: IntegrationConnectionRow,
  timeZone: string,
): Effect.Effect<number, FacadeFailure, Database> {
  return Effect.gen(function* () {
    const operations = yield* integrations.listProviderOperationsByConnection(userId, connection.id)
    let changed = 0
    for (const operation of operations) {
      if (
        operation.compatibility === 'incompatible' ||
        !operation.executedAt ||
        operation.timeZone === timeZone
      ) {
        continue
      }
      const link = yield* integrations.getMovementLinkByProviderOperationId(userId, operation.id)
      if (link && operation.compatibility === 'pending_review') continue
      if (link) {
        const result = yield* reconcileProviderOperation(userId, {
          connectionId: connection.id,
          provider: connection.provider,
          externalId: operation.externalId,
          executedAt: operation.executedAt,
          timeZone,
          side: operation.side,
          instrumentId: operation.instrumentId,
          symbol: operation.symbol,
          quantity: operation.quantity,
          unitPrice: operation.unitPrice,
          fee: operation.fee,
          amount: operation.amount,
          currency: operation.currency,
          compatibility: operation.compatibility,
          compatibilityReason: operation.compatibilityReason,
        })
        if (result.movementUpdated || result.revision !== undefined) changed++
        continue
      }
      const updated = yield* transaction(
        Effect.gen(function* () {
          const next = yield* integrations.updateProviderOperation(userId, operation.id, {
            timeZone,
          })
          if (!next) {
            return yield* Effect.fail(
              new RejectedCommandError('El registro externo ya no está disponible.'),
            )
          }
          yield* recordReadOnlyChange(userId, {
            entityType: 'providerOperation',
            entityId: next.id,
            changeType: 'update',
            payload: next,
          })
          return true
        }),
      )
      if (updated) changed++
    }
    return changed
  })
}

export function configureBitvavo(
  userId: string,
  env: DataEncryptionEnv,
  input: ConnectionInput,
): Effect.Effect<void, FacadeFailure, Database | Http> {
  return Effect.gen(function* () {
    const config = yield* Effect.try({
      try: () => connectionSchema.parse(input),
      catch: () => new RejectedCommandError('Configuración de Bitvavo inválida.'),
    })
    const existing = yield* existingConnection(userId)
    if (Boolean(config.apiKey) !== Boolean(config.apiSecret)) {
      return yield* Effect.fail(new RejectedCommandError('Indica la API key y el secreto juntos.'))
    }
    const secret =
      config.apiKey && config.apiSecret
        ? { apiKey: config.apiKey, apiSecret: config.apiSecret }
        : null
    const hasCredential = yield* credentials.hasProvider(userId, 'bitvavo')
    if (!existing && !secret) {
      return yield* Effect.fail(new RejectedCommandError('Indica la API key y el secreto.'))
    }
    if (!secret && !hasCredential) {
      return yield* Effect.fail(new RejectedCommandError('Indica la API key y el secreto.'))
    }
    if (
      config.startDate >
      new Intl.DateTimeFormat('sv-SE', { timeZone: config.timeZone }).format(Date.now())
    ) {
      return yield* Effect.fail(
        new RejectedCommandError('La fecha inicial no puede estar en el futuro.'),
      )
    }
    const settings: BitvavoSettings = {
      startDate: config.startDate,
      timeZone: config.timeZone,
    }
    const previousTimeZone = existing ? settingsOf(existing).timeZone : null
    const saved = yield* configureIntegration(
      userId,
      {
        provider: 'bitvavo',
        ...(existing ? { connectionId: existing.id } : {}),
        accountId: config.accountId,
        settings,
        ...(secret ? { credentialSecret: JSON.stringify(secret) } : {}),
      },
      env,
    )
    const currentTimeZone = settingsOf(saved).timeZone ?? config.timeZone
    if (previousTimeZone != null && previousTimeZone !== currentTimeZone) {
      yield* rematerialize(userId, saved, currentTimeZone)
    } else if (previousTimeZone == null) {
      // A reconnected shell may still own operations from another zone.
      yield* rematerialize(userId, saved, currentTimeZone)
    }
  })
}

export function previewBitvavo(
  userId: string,
  env: DataEncryptionEnv,
): Effect.Effect<IntegrationPreview, FacadeFailure, Database | Http> {
  return Effect.gen(function* () {
    const connection = yield* activeConnection(userId)
    return yield* previewIntegration(userId, connection.id, env)
  })
}

export function confirmBitvavo(
  userId: string,
  previewId: string,
  resolutions: IntegrationDuplicateResolution[],
): Effect.Effect<
  { imported: number; counts: IntegrationSyncCounts },
  FacadeFailure,
  Database | Http
> {
  return Effect.gen(function* () {
    const result = yield* confirmIntegrationPreview(userId, previewId, resolutions)
    return { imported: result.counts.created, counts: result.counts }
  })
}

export interface SyncResult {
  status: IntegrationSyncStatus
  counts: IntegrationSyncCounts
}

/**
 * Incremental sync after the first import: re-reads from the cursor minus an
 * overlap, classifies each operation by its identity and only then advances
 * the cursor. `retrySkipped` widens the range to re-query the skipped ones.
 * A failure is recorded as the last attempt and can be retried as is.
 */
export function syncBitvavo(
  userId: string,
  env: DataEncryptionEnv,
  options: { retrySkipped?: boolean } = {},
): Effect.Effect<SyncResult, FacadeFailure, Database | Http> {
  return Effect.gen(function* () {
    const connection = yield* activeConnection(userId)
    if (connection.lastSuccessAt == null) {
      return yield* Effect.fail(
        new RejectedCommandError('Completa primero la importación inicial.'),
      )
    }
    return yield* syncIntegration(userId, connection.id, env, {
      retryIncompatible: Boolean(options.retrySkipped),
    }).pipe(
      Effect.map((result: SyncIntegrationResult): SyncResult => ({
        status: result.status,
        counts: result.counts,
      })),
    )
  })
}

/** Removes configuration and credential; imported movements stay and keep their identity. */
export function disconnectBitvavo(
  userId: string,
): Effect.Effect<void, DatabaseError | RejectedCommandError, Database> {
  return Effect.gen(function* () {
    const existing = yield* existingConnection(userId)
    if (!existing) {
      yield* integrations
        .recordIntegrationAudit(userId, {
          provider: 'bitvavo',
          action: 'disconnect',
          outcome: 'success',
        })
        .pipe(Effect.ignore)
      return
    }
    yield* disconnectIntegration(userId, existing.id)
  })
}

/**
 * Generic state for the Bitvavo panel: the active generic connection (if any)
 * and its incompatible provider operations as skipped records. Never reads
 * credentials or exposes lock columns.
 */
export function getBitvavoConnectionState(
  userId: string,
): Effect.Effect<
  { connection: IntegrationConnectionRow | null; skipped: ProviderOperationRow[] },
  DatabaseError,
  Database
> {
  return Effect.gen(function* () {
    const rows = yield* listBitvavoConnections(userId)
    const connection = rows.find((row) => row.settings != null) ?? null
    if (!connection) return { connection: null, skipped: [] }
    const operations = yield* integrations.listSkippedProviderOperations(userId, connection.id)
    const skipped = operations.toSorted((left, right) =>
      (right.executedAt ?? '').localeCompare(left.executedAt ?? ''),
    )
    return { connection, skipped }
  })
}
