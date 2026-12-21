/**
 * Bitvavo integration facade (#661) over the common provider engine (#660).
 *
 * Every read and write goes through the generic model: connection settings
 * and state in `integration_connections`, canonical records in
 * `provider_operations`, provenance in `movement_links`, credentials in
 * `integration_credentials` and previews in `integration_previews`. This
 * module only keeps Bitvavo's contract-specific behaviour: credential/pair
 * validation, first-import account rules, timezone rematerialization, the
 * preview duplicate-candidate query and the temporary movement materializer
 * hook until the common reconciliation service (#662/#663) arrives.
 */

import { Data, Effect } from 'effect'
import Decimal from 'decimal.js'

import { DatabaseError, transaction, type Database } from '../../../db/database'
import * as credentials from '../../../db/repositories/integration-credentials'
import * as integrations from '../../../db/repositories/integrations'
import type {
  IntegrationConnectionRow,
  ProviderOperationRow,
} from '../../../db/repositories/integrations'
import * as market from '../../../db/repositories/market'
import { RejectedCommandError } from '../../../db/repositories/shared'
import * as transactions from '../../../db/repositories/transactions'
import { isTrade } from '../../../domain/transactions/movement-types'
import type {
  IntegrationDuplicateResolution,
  IntegrationPreview,
  IntegrationPreviewCandidate,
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
  type PreviewCandidateResolver,
  type SyncIntegrationResult,
} from '../integrations/engine'
import type { IntegrationError } from '../integrations/errors'
import { recordReadOnlyChange } from '../sync/read-only-changes'
import { Http } from '../http'
import {
  BITVAVO_OVERLAP_MS,
  connectionSchema,
  type BitvavoConnectionInput,
  type BitvavoSettings,
} from './adapter'
import { localDateTime } from './client'
import { bitvavoOperationApplied, materializeBitvavoMovement } from './materialize'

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

function activePreviewCandidates(): PreviewCandidateResolver {
  return ({ userId, connection, records }) =>
    Effect.gen(function* () {
      const movements = yield* transactions.listByUser(userId)
      const details = yield* transactions.listTradeDetailsByTransactions(
        userId,
        movements.map((movement) => movement.id),
      )
      const instruments = yield* market.listInstrumentsByIds([
        ...new Set([...details.values()].map((detail) => detail.instrumentId)),
      ])
      const symbolByInstrument = new Map(
        instruments.map((instrument) => [instrument.id, instrument.symbol.toUpperCase()]),
      )
      const links = yield* integrations.listMovementLinksByUser(userId)
      const linkedTransactionIds = new Set(links.map((link) => link.transactionId))
      const candidates: Record<string, IntegrationPreviewCandidate[]> = {}
      for (const record of records) {
        if (record.compatibility === 'incompatible') continue
        const instant = Date.parse(record.executedAt)
        if (!Number.isFinite(instant)) continue
        const date = localDateTime(instant, record.timeZone).date
        const amounts = [
          Number(record.amount),
          ...(record.side === 'sell'
            ? [
                // Historical manual sales used gross + fee instead of gross - fee.
                new Decimal(record.amount).plus(new Decimal(record.fee).times(2)).toNumber(),
              ]
            : []),
        ]
        candidates[record.externalId] = movements
          .filter((movement) => {
            if (linkedTransactionIds.has(movement.id)) return false
            if (!isTrade(movement.type)) return false
            if (movement.accountId !== connection.accountId) return false
            if (movement.date !== date) return false
            const detail = details.get(movement.id)
            return (
              detail?.side === record.side &&
              symbolByInstrument.get(detail.instrumentId) === record.symbol.toUpperCase() &&
              amounts.some((amount) => Math.abs(Math.abs(movement.amount) - amount) <= 0.02)
            )
          })
          .map((movement) => ({
            id: movement.id,
            description: movement.description || '',
            date: movement.date,
          }))
      }
      return candidates
    })
}

/**
 * Rewrites the local date/time of every linked movement in a connection from
 * its UTC instant when the configured timezone changes (idempotent: each
 * provider operation + movement + change is one transaction).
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
        operation.compatibility !== 'compatible' ||
        !operation.executedAt ||
        operation.timeZone === timeZone
      ) {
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
          const link = yield* integrations.getMovementLinkByProviderOperationId(userId, next.id)
          if (!link) return false
          const outcome = yield* materializeBitvavoMovement({
            userId,
            connection,
            operation: next,
            chosenTransactionId: null,
            link,
            linkCreated: false,
          })
          return outcome === 'updated' || outcome === 'created'
        }),
      ).pipe(
        Effect.mapError((error) =>
          error instanceof DatabaseError ||
          error instanceof DataEncryptionError ||
          error instanceof RejectedCommandError
            ? error
            : new ImportError({ message: 'No se pudo rematerializar Bitvavo.' }),
        ),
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
    return yield* previewIntegration(userId, connection.id, env, {
      candidatesFor: activePreviewCandidates(),
    })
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
    const result = yield* confirmIntegrationPreview(userId, previewId, resolutions, {
      operationApplied: bitvavoOperationApplied,
    })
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
      operationApplied: bitvavoOperationApplied,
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
    const operations = yield* integrations.listProviderOperationsByConnection(userId, connection.id)
    const skipped = operations
      .filter((operation) => operation.compatibility === 'incompatible')
      .toSorted((left, right) => (right.executedAt ?? '').localeCompare(left.executedAt ?? ''))
    return { connection, skipped }
  })
}
