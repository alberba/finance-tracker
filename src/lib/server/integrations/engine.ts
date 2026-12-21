/**
 * Common integration engine (#660).
 *
 * Generic connections, per-connection database lease, range overlap and
 * cursor advancement (only when a range is closed), attempt status and last
 * error, audit with sanitized details, preview identity/resolutions and
 * normalized external record ingestion. Provider differences live behind the
 * adapter contract; this module never names a provider.
 */

import { Effect } from 'effect'
import { Database, DatabaseError, transaction } from '../../../db/database'
import * as accounts from '../../../db/repositories/accounts'
import * as credentials from '../../../db/repositories/integration-credentials'
import * as repository from '../../../db/repositories/integrations'
import type {
  IntegrationConnectionRow,
  MovementLinkRow,
  ProviderOperationOutcome,
  ProviderOperationRow,
} from '../../../db/repositories/integrations'
import { RejectedCommandError } from '../../../db/repositories/shared'
import { recordReadOnlyChange } from '../sync/read-only-changes'
import { DataEncryptionError, type DataEncryptionEnv } from '../crypto/data-encryption'
import type {
  IntegrationDuplicateResolution,
  IntegrationPreview,
  IntegrationPreviewCandidate,
  IntegrationPreviewOperation,
  IntegrationSyncCounts,
  IntegrationSyncStatus,
} from '../../integration-types'
import type {
  AnyProviderAdapter,
  IntegrationServices,
  NormalizedExternalRecord,
  ProviderAccount,
  ProviderResolution,
} from './contract'
import {
  IntegrationCredentialError,
  IntegrationInputError,
  IntegrationLeaseError,
  IntegrationProviderError,
  IntegrationRateLimitError,
  IntegrationRetryableError,
  IntegrationStateError,
  IntegrationValidationError,
  type IntegrationError,
} from './errors'
import { resolveProviderAdapter } from './registry'

/** How long a run may hold a connection before another may take over. */
const LEASE_TTL_MS = 600_000
const PREVIEW_RETRY =
  'No se pudo completar la importación. Puedes reintentar la misma vista previa.'
const SYNC_RETRY = 'La sincronización se interrumpió. Reintenta: no se duplicará nada.'

type EngineFailure = IntegrationError | DatabaseError | DataEncryptionError

interface PreviewCandidateContext {
  userId: string
  connection: IntegrationConnectionRow
  records: readonly NormalizedExternalRecord[]
}

export type PreviewCandidateResolver = (
  context: PreviewCandidateContext,
) => Effect.Effect<
  Readonly<Record<string, readonly IntegrationPreviewCandidate[]>>,
  IntegrationError | DatabaseError,
  IntegrationServices
>

export interface PreviewIntegrationOptions {
  /** Optional duplicate-candidate hook supplied by the reconciliation layer. */
  candidatesFor?: PreviewCandidateResolver
}

export interface ConfigureIntegrationInput {
  provider: string
  connectionId?: string
  accountId: string
  settings: unknown
  /** Serialized provider credentials; omit to keep the stored credential. */
  credentialSecret?: string
}

export interface ProviderOperationAppliedContext {
  userId: string
  connection: IntegrationConnectionRow
  operation: ProviderOperationRow
  outcome: ProviderOperationOutcome
  chosenTransactionId: string | null
  link: MovementLinkRow | undefined
  linkCreated: boolean
  record: NormalizedExternalRecord
}

/**
 * Optional per-operation hook supplied by the caller while the generic
 * reconciliation service is not in place (#661 preserves the provider's
 * movement materialization). Returning an outcome overrides the counter for
 * that operation; omitted keeps the external record's outcome.
 */
export type ProviderOperationAppliedHook = (
  context: ProviderOperationAppliedContext,
) => Effect.Effect<
  ProviderOperationOutcome | void,
  IntegrationError | RejectedCommandError | DatabaseError,
  Database
>

export interface ConfirmIntegrationOptions {
  operationApplied?: ProviderOperationAppliedHook
}

export interface SyncIntegrationOptions {
  /** Re-query from the earliest incompatible record of this connection. */
  retryIncompatible?: boolean
  operationApplied?: ProviderOperationAppliedHook
}

export interface SyncIntegrationResult {
  status: IntegrationSyncStatus
  counts: IntegrationSyncCounts
}

export interface ConfirmIntegrationResult {
  counts: IntegrationSyncCounts
}

function emptyCounts(): IntegrationSyncCounts {
  return { created: 0, updated: 0, unchanged: 0, skipped: 0 }
}

function providerAccount(account: {
  id: string
  name: string
  kind: string
  currency: string
  isArchived: boolean
}): ProviderAccount {
  return {
    id: account.id,
    name: account.name,
    kind: account.kind,
    currency: account.currency,
    isArchived: account.isArchived,
  }
}

function resumable<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  message: string,
): Effect.Effect<A, IntegrationRetryableError, R> {
  return effect.pipe(
    Effect.mapError((error) =>
      error instanceof IntegrationRetryableError
        ? error
        : new IntegrationRetryableError({ message }),
    ),
  )
}

function causeOf(error: unknown): unknown {
  return error instanceof DatabaseError ? error.cause : error
}

/** Sanitized failure persisted in last_error/audit; never a provider body. */
function describeFailure(error: unknown): { status: 'failed' | 'attention'; error: string } {
  const cause = causeOf(error)
  if (cause instanceof IntegrationCredentialError) {
    return { status: 'attention', error: cause.message }
  }
  if (
    cause instanceof IntegrationRetryableError ||
    cause instanceof IntegrationLeaseError ||
    cause instanceof IntegrationInputError ||
    cause instanceof IntegrationValidationError ||
    cause instanceof IntegrationRateLimitError ||
    cause instanceof IntegrationProviderError
  ) {
    return { status: 'failed', error: cause.message }
  }
  if (cause instanceof RejectedCommandError) {
    return { status: 'failed', error: cause.message }
  }
  return { status: 'failed', error: 'No se pudo completar la sincronización.' }
}

function recordAttemptFailure(
  userId: string,
  connection: IntegrationConnectionRow,
  error: unknown,
): Effect.Effect<void, never, IntegrationServices> {
  const failure = describeFailure(error)
  const at = new Date().toISOString()
  return Effect.all([
    repository.recordConnectionFailure(userId, connection.id, { ...failure, at }),
    repository.recordIntegrationAudit(userId, {
      provider: connection.provider,
      action: 'sync',
      outcome: failure.status,
      detail: { error: failure.error },
    }),
  ]).pipe(Effect.ignore)
}

function auditConfigureFailure(
  userId: string,
  provider: string,
): Effect.Effect<void, never, Database> {
  return repository
    .recordIntegrationAudit(userId, {
      provider,
      action: 'configure',
      outcome: 'failed',
      detail: { credentialReplaced: true },
    })
    .pipe(Effect.ignore)
}

function readCredential(
  userId: string,
  provider: string,
  env: DataEncryptionEnv,
): Effect.Effect<string, IntegrationStateError | DatabaseError | DataEncryptionError, Database> {
  return Effect.gen(function* () {
    const stored = yield* credentials.getByProvider(userId, provider, env)
    if (!stored) {
      return yield* Effect.fail(
        new IntegrationStateError({ message: 'La conexión no tiene credenciales guardadas.' }),
      )
    }
    yield* repository.recordIntegrationAudit(userId, {
      provider,
      action: 'credential_read',
      outcome: 'success',
    })
    return stored.secret
  })
}

function acquireLease(
  userId: string,
  connectionId: string,
): Effect.Effect<string, IntegrationLeaseError | DatabaseError, Database> {
  return Effect.gen(function* () {
    const token = crypto.randomUUID()
    const acquired = yield* repository.acquireConnectionLease(
      userId,
      connectionId,
      token,
      Date.now(),
      LEASE_TTL_MS,
    )
    if (!acquired) {
      return yield* Effect.fail(
        new IntegrationLeaseError({
          message: 'Ya hay una sincronización en curso para esta conexión.',
        }),
      )
    }
    return token
  })
}

function renewLease(
  userId: string,
  connectionId: string,
  token: string,
): Effect.Effect<void, IntegrationLeaseError | DatabaseError, Database> {
  return Effect.gen(function* () {
    const renewed = yield* repository.renewConnectionLease(
      userId,
      connectionId,
      token,
      Date.now(),
      LEASE_TTL_MS,
    )
    if (!renewed) {
      return yield* Effect.fail(
        new IntegrationLeaseError({
          message: 'La reserva de la conexión ha caducado. Reintenta.',
        }),
      )
    }
  })
}

function releaseLease(
  userId: string,
  connectionId: string,
  token: string,
): Effect.Effect<void, DatabaseError, Database> {
  return repository.releaseConnectionLease(userId, connectionId, token)
}

function asSettingsObject(settings: unknown) {
  if (settings && typeof settings === 'object' && !Array.isArray(settings)) {
    return Effect.succeed(settings as Record<string, unknown>)
  }
  return Effect.fail(
    new IntegrationValidationError({ message: 'Los ajustes de la conexión no son válidos.' }),
  )
}

function readCursorInstant(
  cursor: string | null,
): Effect.Effect<number | null, IntegrationValidationError> {
  if (cursor == null) return Effect.succeed(null)
  const instant = Date.parse(cursor)
  if (!Number.isFinite(instant)) {
    return Effect.fail(
      new IntegrationValidationError({ message: 'El cursor guardado no es válido.' }),
    )
  }
  return Effect.succeed(instant)
}

/** Advances to the greatest parseable instant; never moves a cursor backwards. */
function latestCursor(
  current: string | null,
  candidates: ReadonlyArray<string | null | undefined>,
): string | null {
  let best: number | null = null
  let value = current
  if (current != null) {
    const instant = Date.parse(current)
    if (Number.isFinite(instant)) best = instant
  }
  for (const candidate of candidates) {
    if (!candidate) continue
    const instant = Date.parse(candidate)
    if (!Number.isFinite(instant)) continue
    if (best == null || instant > best) {
      best = instant
      value = new Date(instant).toISOString()
    }
  }
  return value
}

function resolveRecord(
  adapter: AnyProviderAdapter,
  record: NormalizedExternalRecord,
  settings: unknown,
  userId: string,
  accountId: string | null,
): Effect.Effect<ProviderResolution | null, IntegrationError | DatabaseError, IntegrationServices> {
  if (record.compatibility === 'incompatible' || record.instrumentId || !adapter.resolve) {
    return Effect.succeed(null)
  }
  return adapter.resolve({ record, settings, userId, accountId })
}

function normalizedOperationFields(record: NormalizedExternalRecord) {
  if (record.compatibility === 'incompatible') {
    return {
      executedAt: record.executedAt,
      timeZone: null,
      side: null,
      instrumentId: null,
      symbol: null,
      quantity: null,
      unitPrice: null,
      fee: null,
      amount: null,
      currency: null,
      compatibility: record.compatibility,
      compatibilityReason: record.compatibilityReason,
    }
  }
  return {
    executedAt: record.executedAt,
    timeZone: record.timeZone,
    side: record.side,
    symbol: record.symbol,
    quantity: record.quantity,
    unitPrice: record.unitPrice,
    fee: record.fee,
    amount: record.amount,
    currency: record.currency,
    compatibility: record.compatibility,
    compatibilityReason: record.compatibilityReason ?? null,
  }
}

function publishProviderOperation(
  userId: string,
  outcome: repository.ProviderOperationOutcome,
  operation: ProviderOperationRow,
) {
  if (outcome === 'unchanged') return Effect.void
  return recordReadOnlyChange(userId, {
    entityType: 'providerOperation',
    entityId: operation.id,
    changeType: outcome === 'created' ? 'create' : 'update',
    payload: operation,
  }).pipe(Effect.asVoid)
}

function publishConnection(userId: string, connection: IntegrationConnectionRow, created: boolean) {
  return recordReadOnlyChange(userId, {
    entityType: 'integrationConnection',
    entityId: connection.id,
    changeType: created ? 'create' : 'update',
    payload: connection,
  }).pipe(Effect.asVoid)
}

function normalizedFromPreviewOperation(
  operation: IntegrationPreviewOperation,
): Effect.Effect<NormalizedExternalRecord, IntegrationValidationError> {
  if (operation.compatibility === 'incompatible') {
    return Effect.succeed({
      externalId: operation.externalId,
      executedAt: operation.executedAt,
      compatibility: 'incompatible',
      compatibilityReason: operation.compatibilityReason ?? 'Operación incompatible.',
    })
  }
  if (
    operation.executedAt == null ||
    operation.timeZone == null ||
    operation.side == null ||
    operation.symbol == null ||
    operation.quantity == null ||
    operation.unitPrice == null ||
    operation.fee == null ||
    operation.amount == null ||
    operation.currency == null
  ) {
    return Effect.fail(
      new IntegrationValidationError({ message: 'La vista previa está incompleta.' }),
    )
  }
  const fields = {
    externalId: operation.externalId,
    executedAt: operation.executedAt,
    timeZone: operation.timeZone,
    side: operation.side,
    instrumentId: operation.instrumentId,
    symbol: operation.symbol,
    quantity: operation.quantity,
    unitPrice: operation.unitPrice,
    fee: operation.fee,
    amount: operation.amount,
    currency: operation.currency,
    compatibility: operation.compatibility,
    compatibilityReason: operation.compatibilityReason ?? undefined,
  }
  return Effect.succeed(
    operation.compatibility === 'pending_review'
      ? {
          ...fields,
          compatibility: 'pending_review',
          compatibilityReason: operation.compatibilityReason ?? 'Revisión pendiente.',
        }
      : { ...fields, compatibility: 'compatible', compatibilityReason: null },
  )
}

export function configureIntegration(
  userId: string,
  input: ConfigureIntegrationInput,
  env: DataEncryptionEnv,
): Effect.Effect<IntegrationConnectionRow, EngineFailure, IntegrationServices> {
  return Effect.gen(function* () {
    const adapter = yield* resolveProviderAdapter(input.provider)
    const settings = yield* adapter.parseSettings(input.settings)
    const settingsRecord = yield* asSettingsObject(settings)

    const account = yield* accounts.get(userId, input.accountId)
    if (!account) {
      return yield* Effect.fail(
        new IntegrationValidationError({ message: 'La cuenta indicada no existe.' }),
      )
    }
    if (account.isArchived) {
      return yield* Effect.fail(
        new IntegrationValidationError({ message: 'La cuenta seleccionada está archivada.' }),
      )
    }
    if (adapter.validateAccount) {
      yield* adapter.validateAccount({ account: providerAccount(account), settings })
    }

    const existing = input.connectionId
      ? yield* repository.getConnection(userId, input.connectionId)
      : undefined
    if (input.connectionId && !existing) {
      return yield* Effect.fail(
        new IntegrationValidationError({ message: 'La conexión no existe.' }),
      )
    }
    if (existing && existing.provider !== input.provider) {
      return yield* Effect.fail(
        new IntegrationValidationError({ message: 'La conexión pertenece a otro proveedor.' }),
      )
    }
    if (existing?.lastSuccessAt != null && existing.accountId !== input.accountId) {
      return yield* Effect.fail(
        new IntegrationValidationError({
          message: 'La cuenta vinculada no puede cambiar después de la primera importación.',
        }),
      )
    }

    if (input.credentialSecret !== undefined) {
      const validated = Effect.gen(function* () {
        const parsed = yield* adapter.parseCredentials(input.credentialSecret!)
        yield* adapter.validateCredentials({
          credentials: parsed,
          settings,
          account: providerAccount(account),
          now: Date.now(),
        })
      })
      yield* validated.pipe(Effect.tapError(() => auditConfigureFailure(userId, input.provider)))
    } else {
      const hasCredential = yield* credentials.hasProvider(userId, input.provider)
      if (!hasCredential) {
        return yield* Effect.fail(
          new IntegrationValidationError({ message: 'Indica las credenciales.' }),
        )
      }
    }

    let resetCursor = false
    if (existing?.settings != null) {
      const previousSettings = yield* adapter.parseSettings(existing.settings)
      resetCursor = Boolean(adapter.shouldResetCursor?.(previousSettings, settings))
    }

    return yield* transaction(
      Effect.gen(function* () {
        let saved: IntegrationConnectionRow
        if (existing) {
          const updated = yield* repository.updateConnection(userId, existing.id, {
            accountId: input.accountId,
            settings: settingsRecord,
            ...(resetCursor ? { cursor: null } : {}),
            ...(input.credentialSecret !== undefined ? { needsAttention: false } : {}),
          })
          if (!updated) {
            return yield* Effect.fail(
              new IntegrationStateError({ message: 'La conexión ya no está disponible.' }),
            )
          }
          saved = updated
        } else {
          saved = yield* repository.createConnection(userId, {
            provider: input.provider,
            accountId: input.accountId,
            settings: settingsRecord,
          })
        }

        if (input.credentialSecret !== undefined) {
          yield* credentials.upsert(userId, input.provider, input.credentialSecret, env)
        }

        yield* publishConnection(userId, saved, !existing)
        yield* repository.recordIntegrationAudit(userId, {
          provider: input.provider,
          action: 'configure',
          outcome: 'success',
          detail: {
            credentialReplaced: input.credentialSecret !== undefined,
            settingsChanged: Boolean(
              existing &&
              JSON.stringify(existing.settings ?? null) !== JSON.stringify(settingsRecord),
            ),
            cursorReset: resetCursor,
          },
        })
        return saved
      }),
    )
  })
}

export function previewIntegration(
  userId: string,
  connectionId: string,
  env: DataEncryptionEnv,
  options: PreviewIntegrationOptions = {},
): Effect.Effect<IntegrationPreview, EngineFailure, IntegrationServices> {
  return Effect.gen(function* () {
    const connection = yield* repository.getConnection(userId, connectionId)
    if (!connection) {
      return yield* Effect.fail(
        new IntegrationStateError({ message: 'No hay ninguna conexión configurada.' }),
      )
    }
    const adapter = yield* resolveProviderAdapter(connection.provider)
    const settings = yield* adapter.parseSettings(connection.settings)
    const secret = yield* readCredential(userId, connection.provider, env)
    const parsedCredentials = yield* adapter.parseCredentials(secret)
    const now = Date.now()
    const from = adapter.initialFrom(settings, now)
    const to = now
    const result = yield* adapter
      .fetchRange({
        credentials: parsedCredentials,
        settings,
        from,
        to,
        cursor: null,
      })
      .pipe(
        Effect.tapError((error) =>
          error instanceof IntegrationCredentialError
            ? recordAttemptFailure(userId, connection, error)
            : Effect.void,
        ),
      )
    const existing = yield* repository.listProviderOperationsByConnection(userId, connection.id)
    const importedIds = new Set(existing.map((operation) => operation.externalId))
    const candidates = options.candidatesFor
      ? yield* options.candidatesFor({ userId, connection, records: result.records })
      : {}
    const id = crypto.randomUUID()
    const operations: IntegrationPreviewOperation[] = result.records.map((record) => ({
      externalId: record.externalId,
      executedAt: record.executedAt,
      timeZone: record.compatibility === 'incompatible' ? null : record.timeZone,
      side: record.compatibility === 'incompatible' ? null : record.side,
      instrumentId: record.compatibility === 'incompatible' ? null : (record.instrumentId ?? null),
      symbol: record.compatibility === 'incompatible' ? null : record.symbol,
      quantity: record.compatibility === 'incompatible' ? null : record.quantity,
      unitPrice: record.compatibility === 'incompatible' ? null : record.unitPrice,
      fee: record.compatibility === 'incompatible' ? null : record.fee,
      amount: record.compatibility === 'incompatible' ? null : record.amount,
      currency: record.compatibility === 'incompatible' ? null : record.currency,
      compatibility: record.compatibility,
      compatibilityReason:
        record.compatibility === 'incompatible'
          ? record.compatibilityReason
          : (record.compatibilityReason ?? null),
      candidates: [...(candidates[record.externalId] ?? [])],
      alreadyImported: importedIds.has(record.externalId),
    }))
    const preview: IntegrationPreview = {
      id,
      connectionId: connection.id,
      connectionVersion: connection.version,
      provider: connection.provider,
      accountId: connection.accountId,
      from,
      to,
      operations,
    }
    yield* repository.createPreview(userId, {
      id,
      connectionId: connection.id,
      provider: connection.provider,
      connectionVersion: connection.version,
      from,
      to,
      preview,
    })
    return preview
  })
}

function validateResolutions(
  preview: IntegrationPreview,
  resolutions: readonly IntegrationDuplicateResolution[],
): Effect.Effect<
  { choices: Map<string, string | null>; serialized: string },
  IntegrationValidationError
> {
  const choices = new Map(resolutions.map((choice) => [choice.externalId, choice.transactionId]))
  if (choices.size !== resolutions.length) {
    return Effect.fail(new IntegrationValidationError({ message: 'Resoluciones repetidas.' }))
  }
  const selected = new Set<string>()
  for (const operation of preview.operations) {
    if (operation.alreadyImported) continue
    const choice = choices.get(operation.externalId)
    if (operation.candidates.length && choice === undefined) {
      return Effect.fail(
        new IntegrationValidationError({ message: 'Resuelve todos los posibles duplicados.' }),
      )
    }
    if (choice != null) {
      if (
        !operation.candidates.some((candidate) => candidate.id === choice) ||
        selected.has(choice)
      ) {
        return Effect.fail(
          new IntegrationValidationError({ message: 'Vinculación manual inválida o repetida.' }),
        )
      }
      selected.add(choice)
    }
  }
  if (
    resolutions.some(
      (choice) =>
        !preview.operations.some(
          (operation) => operation.externalId === choice.externalId && operation.candidates.length,
        ),
    )
  ) {
    return Effect.fail(
      new IntegrationValidationError({ message: 'Resolución fuera de la vista previa.' }),
    )
  }
  return Effect.succeed({ choices, serialized: canonicalResolutions(resolutions) })
}

function canonicalResolutions(resolutions: readonly IntegrationDuplicateResolution[]): string {
  return JSON.stringify(
    resolutions
      .map((choice) => ({
        externalId: choice.externalId,
        transactionId: choice.transactionId,
      }))
      .toSorted((a, b) => a.externalId.localeCompare(b.externalId)),
  )
}

/** Normalizes a stored resolutions snapshot so migrated previews compare by meaning, not key order. */
function storedResolutionsMatch(stored: string | null, canonical: string): boolean {
  if (stored === null) return true
  try {
    const parsed = JSON.parse(stored) as unknown
    if (!Array.isArray(parsed)) return false
    const normalized: IntegrationDuplicateResolution[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object') return false
      const row = item as Record<string, unknown>
      if (typeof row.externalId !== 'string') return false
      if (row.transactionId !== null && typeof row.transactionId !== 'string') return false
      normalized.push({
        externalId: row.externalId,
        transactionId: row.transactionId as string | null,
      })
    }
    return canonicalResolutions(normalized) === canonical
  } catch {
    return false
  }
}

type ApplyRecordFailure = IntegrationError | RejectedCommandError | DatabaseError

function applyPreviewRecord(input: {
  userId: string
  connection: IntegrationConnectionRow
  record: NormalizedExternalRecord
  resolution: ProviderResolution | null
  chosenTransactionId: string | null
  operationApplied?: ProviderOperationAppliedHook
}): Effect.Effect<ProviderOperationOutcome, ApplyRecordFailure, Database> {
  return Effect.gen(function* () {
    const { userId, connection, record, resolution, chosenTransactionId, operationApplied } = input
    const outcome = yield* repository.upsertProviderOperationInTransaction(userId, {
      connectionId: connection.id,
      provider: connection.provider,
      externalId: record.externalId,
      ...normalizedOperationFields(record),
      instrumentId:
        record.compatibility === 'incompatible'
          ? null
          : (record.instrumentId ?? resolution?.instrumentId ?? null),
    })
    yield* publishProviderOperation(userId, outcome.outcome, outcome.operation)
    let link = yield* repository.getMovementLinkByProviderOperationId(userId, outcome.operation.id)
    let linkCreated = false
    if (chosenTransactionId) {
      if (link && link.transactionId !== chosenTransactionId) {
        return yield* Effect.fail(
          new IntegrationValidationError({
            message: 'El movimiento ya tiene un registro externo vinculado.',
          }),
        )
      }
      if (!link) {
        link = yield* repository.createMovementLink(userId, {
          provider: connection.provider,
          connectionId: connection.id,
          providerOperationId: outcome.operation.id,
          transactionId: chosenTransactionId,
          role: 'origin',
          reason: 'Resolución en vista previa',
        })
        yield* recordReadOnlyChange(userId, {
          entityType: 'movementLink',
          entityId: link.id,
          changeType: 'create',
          payload: link,
        })
        linkCreated = true
      }
    }
    if (record.compatibility !== 'incompatible' && operationApplied) {
      const override = yield* operationApplied({
        userId,
        connection,
        operation: outcome.operation,
        outcome: outcome.outcome,
        chosenTransactionId,
        link,
        linkCreated,
        record,
      })
      return override === undefined ? outcome.outcome : override
    }
    return outcome.outcome
  })
}

function applySyncRecord(input: {
  userId: string
  connection: IntegrationConnectionRow
  record: NormalizedExternalRecord
  instrumentId: string | null
  operationApplied?: ProviderOperationAppliedHook
}): Effect.Effect<ProviderOperationOutcome, ApplyRecordFailure, Database> {
  return Effect.gen(function* () {
    const { userId, connection, record, instrumentId, operationApplied } = input
    const outcome = yield* repository.upsertProviderOperationInTransaction(userId, {
      connectionId: connection.id,
      provider: connection.provider,
      externalId: record.externalId,
      ...normalizedOperationFields(record),
      instrumentId,
    })
    yield* publishProviderOperation(userId, outcome.outcome, outcome.operation)
    if (!operationApplied) return outcome.outcome
    const link = yield* repository.getMovementLinkByProviderOperationId(
      userId,
      outcome.operation.id,
    )
    const override = yield* operationApplied({
      userId,
      connection,
      operation: outcome.operation,
      outcome: outcome.outcome,
      chosenTransactionId: null,
      link,
      linkCreated: false,
      record,
    })
    return override === undefined ? outcome.outcome : override
  })
}

export function confirmIntegrationPreview(
  userId: string,
  previewId: string,
  resolutions: readonly IntegrationDuplicateResolution[],
  options: ConfirmIntegrationOptions = {},
): Effect.Effect<ConfirmIntegrationResult, EngineFailure, IntegrationServices> {
  return Effect.gen(function* () {
    const stored = yield* repository.getPreview(userId, previewId)
    if (!stored) {
      return yield* Effect.fail(
        new IntegrationStateError({ message: 'Vista previa no encontrada.' }),
      )
    }
    if (stored.status === 'complete') return { counts: emptyCounts() }
    const connection = yield* repository.getConnection(userId, stored.connectionId)
    if (!connection) {
      return yield* Effect.fail(
        new IntegrationStateError({ message: 'La conexión de la vista previa no existe.' }),
      )
    }
    const preview = stored.preview
    if (preview.connectionVersion !== connection.version) {
      return yield* Effect.fail(
        new IntegrationValidationError({
          message: 'La configuración cambió: genera otra vista previa.',
        }),
      )
    }
    const adapter = yield* resolveProviderAdapter(connection.provider)
    const { choices, serialized } = yield* validateResolutions(preview, resolutions)
    if (!storedResolutionsMatch(stored.resolutions, serialized)) {
      return yield* Effect.fail(
        new IntegrationValidationError({ message: 'Reanuda con las mismas resoluciones.' }),
      )
    }
    const token = yield* acquireLease(userId, connection.id)
    return yield* Effect.gen(function* () {
      const current = yield* repository.getPreview(userId, previewId)
      if (current?.status === 'complete') return { counts: emptyCounts() }
      const active = yield* repository.getConnection(userId, connection.id)
      if (!active || active.version !== preview.connectionVersion) {
        return yield* Effect.fail(
          new IntegrationValidationError({
            message: 'La configuración cambió: genera otra vista previa.',
          }),
        )
      }
      if (current && !storedResolutionsMatch(current.resolutions, serialized)) {
        return yield* Effect.fail(
          new IntegrationValidationError({ message: 'Reanuda con las mismas resoluciones.' }),
        )
      }
      if (!active.accountId) {
        return yield* Effect.fail(
          new IntegrationValidationError({
            message: 'La conexión no tiene una cuenta de destino.',
          }),
        )
      }
      const account = yield* accounts.get(userId, active.accountId)
      if (!account || account.isArchived) {
        return yield* Effect.fail(
          new IntegrationValidationError({
            message: 'La cuenta de destino ya no está disponible.',
          }),
        )
      }
      const settings = yield* adapter.parseSettings(active.settings)
      if (adapter.validateAccount) {
        yield* adapter.validateAccount({ account: providerAccount(account), settings })
      }
      const reserved = yield* resumable(
        repository.reservePreview(userId, previewId, serialized),
        PREVIEW_RETRY,
      )
      if (!reserved) {
        return yield* Effect.fail(
          new IntegrationStateError({ message: 'Vista previa no encontrada.' }),
        )
      }
      const counts = emptyCounts()
      counts.skipped = preview.operations.filter(
        (operation) => operation.compatibility === 'incompatible',
      ).length
      for (const operation of preview.operations) {
        yield* resumable(renewLease(userId, active.id, token), PREVIEW_RETRY)
        const record = yield* resumable(normalizedFromPreviewOperation(operation), PREVIEW_RETRY)
        const resolution: ProviderResolution | null = yield* resumable(
          resolveRecord(adapter, record, settings, userId, active.accountId),
          PREVIEW_RETRY,
        )
        const chosenTransaction = choices.get(operation.externalId) ?? null
        const appliedOutcome: ProviderOperationOutcome = yield* resumable(
          transaction(
            applyPreviewRecord({
              userId,
              connection: active,
              record,
              resolution,
              chosenTransactionId: chosenTransaction,
              operationApplied: options.operationApplied,
            }),
          ),
          PREVIEW_RETRY,
        )
        if (record.compatibility !== 'incompatible') counts[appliedOutcome]++
      }
      const remaining = yield* resumable(
        repository.listProviderOperationsByConnection(userId, active.id),
        PREVIEW_RETRY,
      )
      const status: IntegrationSyncStatus = remaining.some(
        (operation) => operation.compatibility === 'incompatible',
      )
        ? 'warning'
        : 'success'
      const nextCursor = latestCursor(
        active.cursor,
        preview.operations.map((operation) => operation.executedAt),
      )
      const finished = yield* resumable(
        repository.finishConnectionRange(userId, active.id, token, {
          nextCursor,
          counts,
          status,
          attemptAt: new Date().toISOString(),
          successAt: new Date().toISOString(),
          previewId,
        }),
        PREVIEW_RETRY,
      )
      if (!finished) {
        return yield* Effect.fail(
          new IntegrationLeaseError({ message: 'La reserva de la conexión ha caducado.' }),
        )
      }
      yield* resumable(publishConnection(userId, finished, false), PREVIEW_RETRY)
      yield* repository.recordIntegrationAudit(userId, {
        provider: active.provider,
        action: 'sync',
        outcome: status,
        detail: { ...counts, initial: true },
      })
      return { counts }
    }).pipe(
      Effect.tapError((error) => recordAttemptFailure(userId, connection, error)),
      Effect.ensuring(releaseLease(userId, connection.id, token).pipe(Effect.ignore)),
    )
  })
}

export function syncIntegration(
  userId: string,
  connectionId: string,
  env: DataEncryptionEnv,
  options: SyncIntegrationOptions = {},
): Effect.Effect<SyncIntegrationResult, EngineFailure, IntegrationServices> {
  return Effect.gen(function* () {
    const connection = yield* repository.getConnection(userId, connectionId)
    if (!connection) {
      return yield* Effect.fail(
        new IntegrationStateError({ message: 'No hay ninguna conexión configurada.' }),
      )
    }
    if (connection.lastSuccessAt == null) {
      return yield* Effect.fail(
        new IntegrationStateError({ message: 'Completa primero la importación inicial.' }),
      )
    }
    const adapter = yield* resolveProviderAdapter(connection.provider)
    const token = yield* acquireLease(userId, connection.id)
    return yield* Effect.gen(function* () {
      const settings = yield* adapter.parseSettings(connection.settings)
      const secret = yield* readCredential(userId, connection.provider, env)
      const parsedCredentials = yield* adapter.parseCredentials(secret)
      const now = Date.now()
      const start = adapter.initialFrom(settings, now)
      const cursorInstant = yield* readCursorInstant(connection.cursor)
      let from =
        cursorInstant == null
          ? start
          : Math.max(start, cursorInstant - adapter.capabilities.overlapMs)
      if (options.retryIncompatible) {
        const previous = yield* repository.listProviderOperationsByConnection(userId, connection.id)
        const instants = previous
          .filter(
            (operation) =>
              operation.compatibility === 'incompatible' && operation.executedAt != null,
          )
          .map((operation) => Date.parse(operation.executedAt!))
          .filter(Number.isFinite)
        if (instants.length) from = Math.max(start, Math.min(from, Math.min(...instants) - 1000))
      }
      const to = now
      const result = yield* adapter.fetchRange({
        credentials: parsedCredentials,
        settings,
        from,
        to,
        cursor: connection.cursor,
      })
      const counts = emptyCounts()
      counts.skipped = result.records.filter(
        (record) => record.compatibility === 'incompatible',
      ).length
      for (const record of result.records) {
        yield* resumable(renewLease(userId, connection.id, token), SYNC_RETRY)
        if (record.compatibility === 'incompatible') {
          yield* resumable(
            transaction(
              Effect.gen(function* () {
                const outcome = yield* repository.upsertProviderOperationInTransaction(userId, {
                  connectionId: connection.id,
                  provider: connection.provider,
                  externalId: record.externalId,
                  ...normalizedOperationFields(record),
                })
                yield* publishProviderOperation(userId, outcome.outcome, outcome.operation)
                return outcome.outcome
              }),
            ),
            SYNC_RETRY,
          )
          continue
        }
        const resolution: ProviderResolution | null = yield* resumable(
          resolveRecord(adapter, record, settings, userId, connection.accountId),
          SYNC_RETRY,
        )
        const appliedOutcome: ProviderOperationOutcome = yield* resumable(
          transaction(
            applySyncRecord({
              userId,
              connection,
              record,
              instrumentId: record.instrumentId ?? resolution?.instrumentId ?? null,
              operationApplied: options.operationApplied,
            }),
          ),
          SYNC_RETRY,
        )
        counts[appliedOutcome]++
      }
      const remaining = yield* resumable(
        repository.listProviderOperationsByConnection(userId, connection.id),
        SYNC_RETRY,
      )
      const status: IntegrationSyncStatus = remaining.some(
        (operation) => operation.compatibility === 'incompatible',
      )
        ? 'warning'
        : 'success'
      const nextCursor = latestCursor(connection.cursor, [
        ...result.records.map((record) => record.executedAt),
        ...(result.nextCursor ? [result.nextCursor] : []),
      ])
      const finished = yield* resumable(
        repository.finishConnectionRange(userId, connection.id, token, {
          nextCursor,
          counts,
          status,
          attemptAt: new Date().toISOString(),
          successAt: new Date().toISOString(),
        }),
        SYNC_RETRY,
      )
      if (!finished) {
        return yield* Effect.fail(
          new IntegrationLeaseError({ message: 'La reserva de la conexión ha caducado.' }),
        )
      }
      yield* resumable(publishConnection(userId, finished, false), SYNC_RETRY)
      yield* repository.recordIntegrationAudit(userId, {
        provider: connection.provider,
        action: 'sync',
        outcome: status,
        detail: { ...counts, retryIncompatible: Boolean(options.retryIncompatible) },
      })
      return { status, counts }
    }).pipe(
      Effect.tapError((error) => recordAttemptFailure(userId, connection, error)),
      Effect.ensuring(releaseLease(userId, connection.id, token).pipe(Effect.ignore)),
    )
  })
}

export function disconnectIntegration(
  userId: string,
  connectionId: string,
): Effect.Effect<void, IntegrationError | DatabaseError, Database> {
  return Effect.gen(function* () {
    const connection = yield* repository.getConnection(userId, connectionId)
    if (!connection) return
    const token = yield* acquireLease(userId, connection.id)
    yield* Effect.gen(function* () {
      const operations = yield* repository.listProviderOperationsByConnection(userId, connection.id)
      const links = (yield* repository.listMovementLinksByUser(userId)).filter(
        (link) => link.connectionId === connection.id,
      )
      const linkedOperationIds = new Set(links.map((link) => link.providerOperationId))
      // Disconnect removes configuration, credential, previews and skipped
      // records, but keeps the connection shell and the linked compatible
      // records so a reconnect recognizes existing movements by
      // (connection, externalId) instead of duplicating them.
      const removable = operations.filter(
        (operation) =>
          operation.compatibility !== 'compatible' || !linkedOperationIds.has(operation.id),
      )
      const removableIds = new Set(removable.map((operation) => operation.id))
      const removedLinks = links.filter((link) => removableIds.has(link.providerOperationId))
      yield* repository.removePreviewsByConnection(userId, connection.id)
      for (const operation of removable) {
        yield* repository.removeProviderOperation(userId, operation.id)
      }
      const updated = yield* repository.updateConnection(userId, connection.id, {
        accountId: null,
        settings: null,
        cursor: null,
        lastAttemptAt: null,
        lastAttemptStatus: null,
        lastError: null,
        lastSuccessAt: null,
        lastCounts: null,
        needsAttention: false,
      })
      if (!updated) {
        return yield* Effect.fail(
          new IntegrationStateError({ message: 'La conexión ya no está disponible.' }),
        )
      }
      const remaining = (yield* repository.listConnectionsByUser(userId)).filter(
        (item) => item.id !== connection.id && item.provider === connection.provider,
      )
      if (!remaining.length) {
        yield* credentials.removeByProvider(userId, connection.provider)
      }
      yield* repository.recordIntegrationAudit(userId, {
        provider: connection.provider,
        action: 'disconnect',
        outcome: 'success',
      })
      yield* recordReadOnlyChange(userId, {
        entityType: 'integrationConnection',
        entityId: connection.id,
        changeType: 'update',
        payload: updated,
      })
      for (const operation of removable) {
        yield* recordReadOnlyChange(userId, {
          entityType: 'providerOperation',
          entityId: operation.id,
          changeType: 'remove',
        })
      }
      for (const link of removedLinks) {
        yield* recordReadOnlyChange(userId, {
          entityType: 'movementLink',
          entityId: link.id,
          changeType: 'remove',
        })
      }
    }).pipe(Effect.ensuring(releaseLease(userId, connection.id, token).pipe(Effect.ignore)))
  })
}
