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
import type { IntegrationConnectionRow } from '../../../db/repositories/integrations'
import { RejectedCommandError } from '../../../db/repositories/shared'
import { recordReadOnlyChange } from '../sync/read-only-changes'
import { DataEncryptionError, type DataEncryptionEnv } from '../crypto/data-encryption'
import { materializeDueOccurrences } from '../recurring/occurrences'
import {
  fulfilOccurrencesWithImports,
  isStoredReading,
  proposeProviderOperation,
  reconcileProviderOperation,
  type ReconcileProviderOperationInput,
  type ReconciliationDecision,
  type ReconciliationResult,
} from '../reconciliation/service'
import type {
  IntegrationDuplicateResolution,
  IntegrationPreview,
  IntegrationPreviewCandidate,
  IntegrationPreviewOperation,
  IntegrationSyncCounts,
  IntegrationSyncStatus,
} from '../../../domain/integrations/types'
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

type EngineFailure = IntegrationError | RejectedCommandError | DatabaseError | DataEncryptionError

export interface ConfigureIntegrationInput {
  provider: string
  connectionId?: string
  accountId: string
  settings: unknown
  /** Serialized provider credentials; omit to keep the stored credential. */
  credentialSecret?: string
}

export interface SyncIntegrationOptions {
  /** Re-query from the earliest incompatible record of this connection. */
  retryIncompatible?: boolean
  /**
   * Run by the server on its own: without news it only moves the attempt dates,
   * so that a pass every few minutes does not fill the sync log and the audit.
   */
  automatic?: boolean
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
        : new IntegrationRetryableError({ message, cause: causeOf(error) }),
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

/** What an automatic run has done so far, to tell at the end whether it leaves a trace. */
interface AutomaticRun {
  credentialRead: boolean
  /** Some record was created, updated or newly skipped. */
  changed: boolean
}

/** `connection` is the row the attempt worked with, read before the credential. */
function recordAttemptFailure(
  userId: string,
  connection: IntegrationConnectionRow,
  error: unknown,
  automaticRun?: AutomaticRun,
): Effect.Effect<void, never, IntegrationServices> {
  const failure = describeFailure(error)
  const at = new Date().toISOString()
  // A rejected key never repeats: the connection waits for another one.
  const repeated =
    failure.status === 'failed' &&
    connection.lastAttemptStatus === 'failed' &&
    connection.lastError === failure.error
  const silent = automaticRun !== undefined && repeated && !automaticRun.changed
  return Effect.all([
    repository
      .recordConnectionFailure(userId, connection.id, {
        ...failure,
        at,
        connectionVersion: connection.version,
      })
      .pipe(
        // A page already open only learns of a rejected key from the change log.
        Effect.flatMap((recorded) =>
          recorded && failure.status === 'attention'
            ? publishConnection(userId, recorded, false)
            : Effect.void,
        ),
      ),
    ...(silent
      ? []
      : [
          ...(automaticRun?.credentialRead
            ? [auditCredentialRead(userId, connection.provider, { automatic: true })]
            : []),
          repository.recordIntegrationAudit(userId, {
            provider: connection.provider,
            action: 'sync',
            outcome: failure.status,
            detail: { error: failure.error, ...(automaticRun ? { automatic: true } : {}) },
          }),
        ]),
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

function auditCredentialRead(
  userId: string,
  provider: string,
  detail?: repository.IntegrationAuditDetail,
): Effect.Effect<void, DatabaseError, Database> {
  return repository.recordIntegrationAudit(userId, {
    provider,
    action: 'credential_read',
    outcome: 'success',
    ...(detail ? { detail } : {}),
  })
}

/** An automatic run notes the read instead, and audits it only if the run leaves a trace. */
function readCredential(
  userId: string,
  provider: string,
  env: DataEncryptionEnv,
  automaticRun?: AutomaticRun,
): Effect.Effect<string, IntegrationStateError | DatabaseError | DataEncryptionError, Database> {
  return Effect.gen(function* () {
    const stored = yield* credentials.getByProvider(userId, provider, env)
    if (!stored) {
      return yield* Effect.fail(
        new IntegrationStateError({ message: 'La conexión no tiene credenciales guardadas.' }),
      )
    }
    if (automaticRun) automaticRun.credentialRead = true
    else yield* auditCredentialRead(userId, provider)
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

/**
 * The instrument of a record that was already read and has not changed, unless
 * it is about to become a Movement. Resolving it again could create what the
 * person has removed since.
 */
function storedInstrument(
  userId: string,
  connection: IntegrationConnectionRow,
  record: NormalizedExternalRecord,
): Effect.Effect<string | null, DatabaseError | RejectedCommandError, Database> {
  return Effect.gen(function* () {
    // The provider names it: nothing to resolve, and it may have corrected it.
    if (record.compatibility !== 'incompatible' && record.instrumentId) return null
    const stored = yield* repository.findProviderOperationByExternalId(
      userId,
      connection.id,
      record.externalId,
    )
    if (!stored?.instrumentId) return null
    const input = operationInputFromRecord(connection, record, stored.instrumentId)
    if (!isStoredReading(stored, input)) return null
    if (stored.compatibility === 'pending_review') return stored.instrumentId
    const link = yield* repository.getMovementLinkByProviderOperationId(userId, stored.id)
    if (link) return stored.instrumentId
    const { suggestion } = yield* proposeProviderOperation(userId, input)
    return suggestion === 'incompatible' ? stored.instrumentId : null
  })
}

function resolveInstrument(
  adapter: AnyProviderAdapter,
  record: NormalizedExternalRecord,
  settings: unknown,
  userId: string,
  connection: IntegrationConnectionRow,
): Effect.Effect<
  string | null,
  IntegrationError | DatabaseError | RejectedCommandError,
  IntegrationServices
> {
  return Effect.gen(function* () {
    const stored = yield* storedInstrument(userId, connection, record)
    if (stored) return stored
    const resolution = yield* resolveRecord(adapter, record, settings, userId, connection.accountId)
    return resolution?.instrumentId ?? null
  })
}

function candidateOf(
  proposal: ReconciliationResult['proposals'][number],
): IntegrationPreviewCandidate {
  if (proposal.kind === 'recurringOccurrence') {
    return {
      id: proposal.occurrenceId,
      description: proposal.description?.trim() || 'Ocurrencia recurrente',
      date: proposal.dueDate,
      kind: 'recurringOccurrence',
      amount: proposal.plannedAmount,
      ruleId: proposal.ruleId,
    }
  }
  return {
    id: proposal.transactionId,
    description: proposal.description?.trim() || 'Movimiento manual',
    date: proposal.date,
    kind: 'manualMovement',
    amount: proposal.amount,
    currency: proposal.currency,
  }
}

function publishConnection(userId: string, connection: IntegrationConnectionRow, created: boolean) {
  return recordReadOnlyChange(userId, {
    entityType: 'integrationConnection',
    entityId: connection.id,
    changeType: created ? 'create' : 'update',
    payload: connection,
  }).pipe(Effect.asVoid)
}

function operationInputFromRecord(
  connection: IntegrationConnectionRow,
  record: NormalizedExternalRecord,
  instrumentId: string | null,
): ReconcileProviderOperationInput {
  if (record.compatibility === 'incompatible') {
    return {
      connectionId: connection.id,
      provider: connection.provider,
      externalId: record.externalId,
      executedAt: record.executedAt,
      compatibility: 'incompatible',
      compatibilityReason: record.compatibilityReason,
    }
  }
  return {
    connectionId: connection.id,
    provider: connection.provider,
    externalId: record.externalId,
    executedAt: record.executedAt,
    timeZone: record.timeZone,
    side: record.side,
    instrumentId: instrumentId ?? record.instrumentId ?? null,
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

function operationInputFromPreview(
  connection: IntegrationConnectionRow,
  operation: IntegrationPreviewOperation,
  resolvedInstrumentId: string | null,
): ReconcileProviderOperationInput {
  return {
    connectionId: connection.id,
    provider: connection.provider,
    externalId: operation.externalId,
    executedAt: operation.executedAt,
    timeZone: operation.timeZone,
    side: operation.side,
    instrumentId: operation.instrumentId ?? resolvedInstrumentId,
    symbol: operation.symbol,
    quantity: operation.quantity,
    unitPrice: operation.unitPrice,
    fee: operation.fee,
    amount: operation.amount,
    currency: operation.currency,
    compatibility: operation.compatibility,
    compatibilityReason: operation.compatibilityReason,
  }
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
    symbol: operation.symbol,
    ...(operation.instrumentId != null ? { instrumentId: operation.instrumentId } : {}),
    quantity: operation.quantity,
    unitPrice: operation.unitPrice,
    fee: operation.fee,
    amount: operation.amount,
    currency: operation.currency,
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

function previewOperationOf(
  record: NormalizedExternalRecord,
  proposal: ReconciliationResult,
  resolvedInstrumentId: string | null,
): IntegrationPreviewOperation {
  const incomingIncompatible = record.compatibility === 'incompatible'
  const serviceIncompatible = proposal.suggestion === 'incompatible'
  const compatibility: IntegrationPreviewOperation['compatibility'] =
    incomingIncompatible || serviceIncompatible ? 'incompatible' : record.compatibility
  const compatibilityReason =
    compatibility === 'incompatible'
      ? (proposal.reason ?? record.compatibilityReason ?? 'Operación incompatible.')
      : (record.compatibilityReason ?? null)
  const hideFields = incomingIncompatible
  const proposals = proposal.proposals
  const suggestion =
    proposal.suggestion ??
    (compatibility === 'incompatible'
      ? 'incompatible'
      : compatibility === 'pending_review'
        ? 'review'
        : 'create')
  const candidates = suggestion === 'review' ? proposals.map(candidateOf) : []
  const alreadyImported =
    suggestion === 'linked' ||
    Boolean(proposal.link) ||
    (compatibility === 'incompatible' && Boolean(proposal.operation))
  return {
    externalId: record.externalId,
    executedAt: record.executedAt,
    timeZone: hideFields ? null : record.timeZone,
    side: hideFields ? null : record.side,
    instrumentId: hideFields ? null : (resolvedInstrumentId ?? record.instrumentId ?? null),
    symbol: hideFields ? null : record.symbol,
    quantity: hideFields ? null : record.quantity,
    unitPrice: hideFields ? null : record.unitPrice,
    fee: hideFields ? null : record.fee,
    amount: hideFields ? null : record.amount,
    currency: hideFields ? null : record.currency,
    compatibility,
    compatibilityReason,
    candidates,
    alreadyImported,
    suggestion,
    proposals,
    reviewReason: suggestion === 'review' ? (proposal.reason ?? null) : null,
    requiresResolution: candidates.length > 0,
  }
}

/** Maps one reconciliation outcome to the connection's four public counters. */
function countReconciliationResult(
  counts: IntegrationSyncCounts,
  result: ReconciliationResult,
): void {
  switch (result.outcome) {
    case 'created':
      counts.created++
      return
    case 'linked':
      if (result.movementUpdated) {
        counts.updated++
      } else if (result.revision !== undefined) {
        if (result.operation?.version === 1) counts.created++
        else counts.updated++
      } else {
        counts.unchanged++
      }
      return
    case 'review':
      if (result.revision === undefined) counts.unchanged++
      else if (result.operation?.version === 1) counts.created++
      else counts.updated++
      return
    case 'incompatible':
      counts.skipped++
      return
    case 'proposal':
      return
  }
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
    yield* materializeDueOccurrences(userId)
    const id = crypto.randomUUID()
    const operations: IntegrationPreviewOperation[] = []
    for (const record of result.records) {
      const resolvedInstrumentId = yield* resolveInstrument(
        adapter,
        record,
        settings,
        userId,
        connection,
      )
      const proposal = yield* proposeProviderOperation(
        userId,
        operationInputFromRecord(connection, record, resolvedInstrumentId),
      )
      operations.push(previewOperationOf(record, proposal, resolvedInstrumentId))
    }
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

interface ResolutionChoice {
  transactionId: string | null
  occurrenceId: string | null
}

function validateResolutions(
  preview: IntegrationPreview,
  resolutions: readonly IntegrationDuplicateResolution[],
): Effect.Effect<
  { choices: Map<string, ResolutionChoice>; serialized: string },
  IntegrationValidationError
> {
  const choices = new Map<string, ResolutionChoice>()
  for (const resolution of resolutions) {
    if (choices.has(resolution.externalId)) {
      return Effect.fail(new IntegrationValidationError({ message: 'Resoluciones repetidas.' }))
    }
    const transactionId = resolution.transactionId ?? null
    const occurrenceId = resolution.occurrenceId ?? null
    if (transactionId !== null && occurrenceId !== null) {
      return Effect.fail(
        new IntegrationValidationError({ message: 'Vinculación manual inválida o repetida.' }),
      )
    }
    choices.set(resolution.externalId, { transactionId, occurrenceId })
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
    if (!choice) continue
    if (choice.transactionId === null && choice.occurrenceId === null) continue
    if (choice.occurrenceId !== null) {
      const candidate = operation.candidates.find(
        (item) => item.id === choice.occurrenceId && item.kind === 'recurringOccurrence',
      )
      const key = `occurrence:${choice.occurrenceId}`
      if (!candidate || selected.has(key)) {
        return Effect.fail(
          new IntegrationValidationError({ message: 'Vinculación manual inválida o repetida.' }),
        )
      }
      selected.add(key)
      continue
    }
    const transactionId = choice.transactionId
    const candidate = operation.candidates.find(
      (item) => item.id === transactionId && item.kind !== 'recurringOccurrence',
    )
    const key = `transaction:${transactionId}`
    if (!candidate || selected.has(key)) {
      return Effect.fail(
        new IntegrationValidationError({ message: 'Vinculación manual inválida o repetida.' }),
      )
    }
    selected.add(key)
  }
  if (
    resolutions.some((choice) => {
      const operation = preview.operations.find((item) => item.externalId === choice.externalId)
      return !operation || operation.candidates.length === 0
    })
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
        transactionId: choice.transactionId ?? null,
        occurrenceId: choice.occurrenceId ?? null,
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
      if (
        row.transactionId !== undefined &&
        row.transactionId !== null &&
        typeof row.transactionId !== 'string'
      ) {
        return false
      }
      if (
        row.occurrenceId !== undefined &&
        row.occurrenceId !== null &&
        typeof row.occurrenceId !== 'string'
      ) {
        return false
      }
      normalized.push({
        externalId: row.externalId,
        transactionId: (row.transactionId as string | null | undefined) ?? null,
        occurrenceId: (row.occurrenceId as string | null | undefined) ?? null,
      })
    }
    return canonicalResolutions(normalized) === canonical
  } catch {
    return false
  }
}

function decisionForChoice(choice: ResolutionChoice | undefined): ReconciliationDecision {
  if (!choice) return { kind: 'automatic' }
  if (choice.occurrenceId !== null) {
    return { kind: 'linkOccurrence', occurrenceId: choice.occurrenceId }
  }
  if (choice.transactionId !== null) {
    return { kind: 'linkMovement', transactionId: choice.transactionId }
  }
  return { kind: 'create' }
}

export function confirmIntegrationPreview(
  userId: string,
  previewId: string,
  resolutions: readonly IntegrationDuplicateResolution[],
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
      yield* resumable(materializeDueOccurrences(userId), PREVIEW_RETRY)
      for (const operation of preview.operations) {
        yield* resumable(renewLease(userId, active.id, token), PREVIEW_RETRY)
        let resolvedInstrumentId: string | null = null
        if (operation.compatibility !== 'incompatible' && operation.instrumentId == null) {
          const record = yield* resumable(normalizedFromPreviewOperation(operation), PREVIEW_RETRY)
          const resolution: ProviderResolution | null = yield* resumable(
            resolveRecord(adapter, record, settings, userId, active.accountId),
            PREVIEW_RETRY,
          )
          resolvedInstrumentId = resolution?.instrumentId ?? null
        }
        const applied = yield* resumable(
          reconcileProviderOperation(
            userId,
            operationInputFromPreview(active, operation, resolvedInstrumentId),
            { decision: decisionForChoice(choices.get(operation.externalId)) },
          ),
          PREVIEW_RETRY,
        )
        countReconciliationResult(counts, applied)
      }
      const skipped = yield* resumable(
        repository.listSkippedProviderOperations(userId, active.id),
        PREVIEW_RETRY,
      )
      const status: IntegrationSyncStatus = skipped.length ? 'warning' : 'success'
      const nextCursor = latestCursor(
        active.cursor,
        preview.operations.map((operation) => operation.executedAt),
      )
      const finished = yield* resumable(
        repository.finishConnectionRange(userId, active.id, token, {
          nextCursor,
          connectionVersion: active.version,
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
    const automaticRun: AutomaticRun | undefined = options.automatic
      ? { credentialRead: false, changed: false }
      : undefined
    let attempted = connection
    const token = yield* acquireLease(userId, connection.id)
    return yield* Effect.gen(function* () {
      const active = yield* repository.getConnection(userId, connection.id)
      if (!active || active.lastSuccessAt == null) {
        return yield* Effect.fail(
          new IntegrationStateError({ message: 'La conexión ya no está disponible.' }),
        )
      }
      attempted = active
      const settings = yield* adapter.parseSettings(active.settings)
      const secret = yield* readCredential(userId, active.provider, env, automaticRun)
      const parsedCredentials = yield* adapter.parseCredentials(secret)
      const now = Date.now()
      const start = adapter.initialFrom(settings, now)
      const cursorInstant = yield* readCursorInstant(active.cursor)
      let from =
        cursorInstant == null
          ? start
          : Math.max(start, cursorInstant - adapter.capabilities.overlapMs)
      if (options.retryIncompatible) {
        const previous = yield* repository.listSkippedProviderOperations(userId, active.id)
        const instants = previous
          .filter((operation) => operation.executedAt != null)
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
        cursor: active.cursor,
      })
      yield* resumable(materializeDueOccurrences(userId), SYNC_RETRY)
      const counts = emptyCounts()
      for (const record of result.records) {
        yield* resumable(renewLease(userId, active.id, token), SYNC_RETRY)
        const instrumentId = yield* resumable(
          resolveInstrument(adapter, record, settings, userId, active),
          SYNC_RETRY,
        )
        const applied = yield* resumable(
          reconcileProviderOperation(
            userId,
            operationInputFromRecord(active, record, instrumentId),
          ),
          SYNC_RETRY,
        )
        countReconciliationResult(counts, applied)
        if (automaticRun && applied.revision !== undefined) automaticRun.changed = true
      }
      // After the new records: one of them may be the planned purchase.
      yield* resumable(fulfilOccurrencesWithImports(userId), SYNC_RETRY)
      const skipped = yield* resumable(
        repository.listSkippedProviderOperations(userId, active.id),
        SYNC_RETRY,
      )
      const status: IntegrationSyncStatus = skipped.length ? 'warning' : 'success'
      const nextCursor = latestCursor(active.cursor, [
        ...result.records.map((record) => record.executedAt),
        ...(result.nextCursor ? [result.nextCursor] : []),
      ])
      const finished = yield* resumable(
        repository.finishConnectionRange(userId, active.id, token, {
          nextCursor,
          connectionVersion: active.version,
          ...(automaticRun && !automaticRun.changed ? {} : { counts }),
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
      if (
        automaticRun &&
        !automaticRun.changed &&
        finished.lastAttemptStatus === active.lastAttemptStatus
      ) {
        return { status, counts }
      }
      yield* resumable(publishConnection(userId, finished, false), SYNC_RETRY)
      if (automaticRun) {
        yield* auditCredentialRead(userId, active.provider, { automatic: true })
      }
      yield* repository.recordIntegrationAudit(userId, {
        provider: active.provider,
        action: 'sync',
        outcome: status,
        detail: {
          ...counts,
          retryIncompatible: Boolean(options.retryIncompatible),
          ...(automaticRun ? { automatic: true } : {}),
        },
      })
      return { status, counts }
    }).pipe(
      Effect.tapError((error) => recordAttemptFailure(userId, attempted, error, automaticRun)),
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
    // The deletions and the changes that tell the other devices about them go together.
    const disconnect = Effect.gen(function* () {
      const operations = yield* repository.listProviderOperationsByConnection(userId, connection.id)
      const links = (yield* repository.listMovementLinksByUser(userId)).filter(
        (link) => link.connectionId === connection.id,
      )
      const linkedOperationIds = new Set(links.map((link) => link.providerOperationId))
      // Disconnect removes configuration, credential, previews and skipped
      // records, but keeps the connection shell and every linked record,
      // compatible or not, so a reconnect recognizes existing movements by
      // (connection, externalId) instead of duplicating them.
      const removable = operations.filter((operation) => !linkedOperationIds.has(operation.id))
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
    })
    yield* transaction(disconnect).pipe(
      Effect.ensuring(releaseLease(userId, connection.id, token).pipe(Effect.ignore)),
    )
  })
}
