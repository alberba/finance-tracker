/**
 * Per-command sync-command applier, consumed by `POST /api/sync`.
 *
 * Design:
 * - Each command is reserved before mutation, so concurrent replay of one
 *   `commandId` is applied at most once. The remaining writes run in one
 *   transaction.
 * - Idempotent replay: `sync_commands.id` (the client's `commandId`) is the
 *   table's primary key. If a command with the same id was already
 *   processed, its stored `result` is returned verbatim — the mutation is
 *   never re-applied.
 * - Optimistic concurrency: `update`/`remove` commands carry `baseVersion`;
 *   the mutation itself includes `WHERE version = baseVersion` so two racing
 *   command ids cannot both win. A mismatch is a conflict and the batch halts.
 * - Every successful mutation bumps the user's `user_revisions` cursor,
 *   appends a `sync_changes` row (what `GET /api/changes?since` walks), and
 *   an `audit_events` row.
 *
 * Entities are addressed through the registry (`entity-registry.ts`): this
 * applier holds no per-entity `switch` — each entry binds its repository and
 * its optional loading/creation/edit hooks. Only repositories are called,
 * through the registry — never raw Drizzle/SQL — per the "repositories are
 * the sole caller of Drizzle" design decision.
 */

import { reportApiRouteFailure } from '../error-tracking'
import { RejectedCommandError } from '../../../db/repositories/shared'
import { Cause, Effect, Exit } from 'effect'
import { Database, DatabaseError, transaction } from '../../../db/database'
import * as accountsRepository from '../../../db/repositories/accounts'
import * as userSettingsRepository from '../../../db/repositories/user-settings'
import * as stockeventsCashMappingsRepository from '../../../db/repositories/stockevents-cash-mappings'
import * as syncRepository from '../../../db/repositories/sync'
import {
  SETTINGS_BOOLEAN_FIELDS,
  acceptedOccurrenceSchema,
  confirmedMovementSchema,
  entityCreatePayloadSchemas,
  entityUpdateSchemas,
  haltsBatch,
  settingsFlagToStored,
  type CommandResolution,
  type CommandStatus,
  type AcceptedCommandInput,
  type SyncEntityType,
} from './command-schemas'
import {
  createEntity,
  editOfCreate,
  findCreateDuplicate,
  findSameEntity,
  loadEntity,
  removeEntity,
  removalChangesFor,
  updateDuplicateMessage,
  updateEntity,
  type VersionedEntityRow,
} from './entity-registry'
import { safeParse } from '../../schema'
import { importUnmatchedReviews, reviewsProposing } from '../reconciliation/service'
import { recordSyncChange, recordSyncChanges, type RecordSyncChangeInput } from './record-change'
import {
  resolveOccurrenceWithinTransaction,
  type ResolveOccurrenceResult,
} from '../recurring/resolve-occurrence'
import * as pendingMovementsRepository from '../../../db/repositories/pending-movements'
import type { UpdatePendingMovementInput } from '../../../db/repositories/pending-movements'

const PROCESSING_LEASE_MS = 30_000

export interface CommandOutcome {
  commandId: string
  status: CommandStatus
  replayed: boolean
  entityType?: SyncEntityType | 'userSettings'
  entityId?: string
  entity?: unknown
  revision?: number
  currentVersion?: number
  message?: string
  /** Canonical occurrence id when the command resolved one (#657). */
  occurrenceId?: string
  /** Canonical Movement id when the occurrence is fulfilled (#657). */
  transactionId?: string
  /** The Movement that fulfils the occurrence, as the server holds it (`confirmOccurrence`). */
  transaction?: unknown
  /** Stable resolution/alias result the client can adopt (#657/#658). */
  resolution?: CommandResolution
}

type MutationOutcome = Omit<CommandOutcome, 'commandId' | 'replayed'>

function occurrenceResolutionOf(row: VersionedRow): CommandResolution {
  return {
    occurrenceId: row.id,
    transactionId:
      typeof row.transactionId === 'string' && row.transactionId ? row.transactionId : null,
  }
}

function occurrenceOutcomeFields(
  row: VersionedRow,
): Pick<CommandOutcome, 'occurrenceId' | 'transactionId' | 'resolution'> {
  const resolution = occurrenceResolutionOf(row)
  return {
    occurrenceId: resolution.occurrenceId,
    ...(resolution.transactionId ? { transactionId: resolution.transactionId } : {}),
    resolution,
  }
}

function duplicateCreateOutcome(entityType: SyncEntityType, row: VersionedRow): MutationOutcome {
  return {
    status: 'noop',
    entityType,
    entityId: row.id,
    entity: row,
    ...(entityType === 'pendingMovement' ? occurrenceOutcomeFields(row) : {}),
  }
}

function resolverOutcome(result: ResolveOccurrenceResult): MutationOutcome {
  if (result.status === 'not_found') {
    return {
      status: 'not_found',
      entityType: 'pendingMovement',
      ...(result.occurrenceId ? { entityId: result.occurrenceId } : {}),
      message: result.message ?? 'Entidad no encontrada.',
    }
  }
  const occurrence = result.occurrence
  const transactionId = result.transactionId ?? occurrence?.transactionId ?? null
  const canonicalOccurrenceId = occurrence?.id ?? result.occurrenceId
  const resolution: CommandResolution | undefined = canonicalOccurrenceId
    ? { occurrenceId: canonicalOccurrenceId, transactionId }
    : undefined
  const base: MutationOutcome = {
    status: result.status === 'applied' ? 'applied' : 'noop',
    entityType: 'pendingMovement',
    ...(canonicalOccurrenceId ? { entityId: canonicalOccurrenceId } : {}),
    ...(occurrence ? { entity: occurrence } : {}),
    ...(canonicalOccurrenceId ? { occurrenceId: canonicalOccurrenceId } : {}),
    ...(transactionId ? { transactionId } : {}),
    ...(resolution ? { resolution } : {}),
    ...(result.status === 'applied' && result.revision !== undefined
      ? { revision: result.revision }
      : {}),
    ...(result.message ? { message: result.message } : {}),
  }
  return base
}

type VersionedRow = VersionedEntityRow

function includesPatch(row: VersionedRow, patch: Record<string, unknown>): boolean {
  return Object.entries(patch).every(
    ([key, value]) => JSON.stringify(row[key]) === JSON.stringify(value),
  )
}

/**
 * Looks up the row the client's own identity addresses (ADR 0001).
 *
 * Same lookup `loadEntity` does — an entity carrying client identity is
 * addressable by that id from its very first `create`, with no table of
 * equivalences and no waiting for an ack.
 */
function findByClientId(
  userId: string,
  entityType: SyncEntityType,
  id: unknown,
): Effect.Effect<VersionedRow | undefined, DatabaseError, Database> {
  return Effect.gen(function* () {
    if (typeof id !== 'string' || !id) return undefined
    return yield* loadEntity(userId, entityType, id)
  })
}

function rejectInvalidPayload(
  entityType: SyncEntityType,
  error: { issues: ReadonlyArray<{ path: readonly PropertyKey[]; message: string }> },
): Omit<CommandOutcome, 'commandId' | 'replayed'> {
  const detail = error.issues
    .map((issue) => `${issue.path.map(String).join('.') || '(raíz)'}: ${issue.message}`)
    .join('; ')
  return {
    status: 'rejected',
    entityType,
    message: `Datos inválidos para ${entityType}: ${detail}`,
  }
}

/** The part of a create an update accepts: neither its id nor a budget cell's key is editable. */
function editableFields(
  entityType: SyncEntityType,
  data: Record<string, unknown>,
): Record<string, unknown> {
  const parsed = safeParse(entityUpdateSchemas[entityType].schema, data, {
    onExcessProperty: 'ignore',
  })
  return parsed.success ? parsed.data : data
}

/**
 * Records the movement and fulfils its occurrence, in the transaction of the command. An occurrence
 * already fulfilled answers with the movement it has; one skipped or cancelled is refused, so the
 * client tells the person that nothing was saved.
 */
function confirmOccurrence(
  userId: string,
  command: Extract<AcceptedCommandInput, { action: 'confirmOccurrence' }>,
): Effect.Effect<MutationOutcome, DatabaseError, Database> {
  return Effect.gen(function* () {
    const accepted = acceptedOccurrenceSchema.safeParse(command.occurrence)
    if (!accepted.success) return rejectInvalidPayload('pendingMovement', accepted)
    const movement = confirmedMovementSchema.safeParse(command.transaction)
    if (!movement.success) return rejectInvalidPayload('transaction', movement)

    const occurrence =
      (yield* pendingMovementsRepository.get(userId, command.occurrenceId)) ??
      (yield* pendingMovementsRepository.findByNaturalKey(
        userId,
        command.recurringRuleId,
        command.dueDate,
      ))
    if (!occurrence) {
      return {
        status: 'not_found',
        entityType: 'pendingMovement',
        entityId: command.occurrenceId,
        message: 'El vencimiento ya no existe.',
      }
    }
    if (occurrence.status === 'skipped' || occurrence.status === 'cancelled') {
      return {
        status: 'rejected',
        entityType: 'pendingMovement',
        entityId: occurrence.id,
        entity: occurrence,
        ...occurrenceOutcomeFields(occurrence),
        message: 'El vencimiento ya se había omitido o cancelado.',
      }
    }
    const result = yield* resolveOccurrenceWithinTransaction(userId, {
      occurrenceId: occurrence.id,
      transaction: movement.data,
      occurrencePatch: accepted.data,
    }).pipe(
      Effect.mapError((error) => {
        const message = updateConstraintMessage('transaction', error.cause)
        return message ? new DatabaseError({ cause: new RejectedCommandError(message) }) : error
      }),
    )
    return {
      ...resolverOutcome(result),
      ...(result.transaction ? { transaction: result.transaction } : {}),
    }
  })
}

/** Runs the actual mutation for one command inside an already-open transaction. */
function performMutation(
  userId: string,
  command: AcceptedCommandInput,
): Effect.Effect<Omit<CommandOutcome, 'commandId' | 'replayed'>, DatabaseError, Database> {
  return Effect.gen(function* () {
    switch (command.action) {
      case 'noop':
        return { status: 'noop' }

      case 'confirmOccurrence':
        return yield* confirmOccurrence(userId, command)

      case 'settingsUpdate': {
        const { twrLiquidityAccountIds, stockeventsCashMappings, ...settingsPatch } = command.patch
        // The row stores the flag as `0`/`1`; the patch carries a boolean, so
        // replay detection must compare like with like.
        const settingsPatchForCompare: Record<string, unknown> = { ...settingsPatch }
        for (const field of SETTINGS_BOOLEAN_FIELDS) {
          const stored = settingsFlagToStored(settingsPatch[field])
          if (stored !== undefined) settingsPatchForCompare[field] = stored
        }
        const existing = yield* userSettingsRepository.get(userId)
        // Same contract as `update`: a stale `baseVersion` is a replay when the
        // server already holds the patch, and a conflict otherwise (ADR 0003 —
        // the client rebases over `currentVersion` instead of freezing the
        // queue). `settingsPatch` is empty when the command only replaces the
        // TWR liquidity selection, and an empty patch is trivially "already
        // held", so that case must not be read as a replay: replacing the
        // selection is a write of its own.
        if (
          existing &&
          command.baseVersion !== undefined &&
          existing.version !== command.baseVersion
        ) {
          if (
            Object.keys(settingsPatch).length > 0 &&
            includesPatch(existing as unknown as VersionedRow, settingsPatchForCompare)
          ) {
            return {
              status: 'noop',
              entityType: 'userSettings',
              entityId: userId,
              entity: existing,
            }
          }
          return {
            status: 'conflict',
            entityType: 'userSettings',
            entityId: userId,
            currentVersion: existing.version,
            message: 'La versión base no coincide con la versión actual del servidor.',
          }
        }
        const row = existing
          ? yield* userSettingsRepository.update(userId, settingsPatch, command.baseVersion)
          : yield* userSettingsRepository.create(userId, settingsPatch)
        if (existing && !row) {
          const current = yield* userSettingsRepository.get(userId)
          return current
            ? {
                status: 'conflict',
                entityType: 'userSettings',
                entityId: userId,
                currentVersion: current.version,
                message: 'Los ajustes cambiaron mientras se aplicaba el comando.',
              }
            : {
                status: 'not_found',
                entityType: 'userSettings',
                entityId: userId,
                message: 'Ajustes no encontrados.',
              }
        }
        const twrLiquidityAccounts = twrLiquidityAccountIds
          ? yield* accountsRepository.replaceTwrLiquidityAccounts(userId, [
              ...twrLiquidityAccountIds,
            ])
          : undefined
        const cashMappings = stockeventsCashMappings
          ? yield* stockeventsCashMappingsRepository.replaceMappings(userId, [
              ...stockeventsCashMappings,
            ])
          : undefined
        const entity = {
          ...row,
          ...(twrLiquidityAccounts ? { twrLiquidityAccounts } : {}),
          ...(cashMappings ? { stockeventsCashMappings: cashMappings } : {}),
        }
        // The change log must carry the resulting row, not the patch: the
        // other device applies it as a whole and needs `version` to keep its
        // optimistic-concurrency guard (a patch has no version, so
        // `applyRemoteChanges` would discard it).
        const revision = yield* recordSyncChange(userId, {
          entityType: 'userSettings',
          entityId: userId,
          changeType: 'update',
          payload: entity,
          audit: true,
        })
        return {
          status: 'applied',
          entityType: 'userSettings',
          entityId: userId,
          entity,
          revision,
        }
      }

      case 'create': {
        const schema = entityCreatePayloadSchemas[command.entityType]
        const validation = schema.safeParse(command.data)
        if (!validation.success) return rejectInvalidPayload(command.entityType, validation)
        const parsed = validation.data
        // The client's own identity wins when it sent one: re-sending a `create`
        // is then a no-op instead of a duplicate, even under a fresh commandId
        // that `sync_commands`'s replay guard no longer recognises.
        const existing = yield* findByClientId(
          userId,
          command.entityType,
          (parsed as { id?: unknown }).id,
        )
        if (existing) return duplicateCreateOutcome(command.entityType, existing)
        // Natural-key collision (#657): a pending occurrence already exists for
        // the same rule and due date under another id. Return the canonical
        // row as a noop instead of inserting, emitting a second change or
        // surfacing a unique-constraint 500.
        const duplicate = yield* findCreateDuplicate(userId, command.entityType, parsed)
        if (duplicate) return duplicateCreateOutcome(command.entityType, duplicate)
        // Another device already created this same entity (a budget cell, a month's
        // snapshot): the create is an edit of that row, and its id is the canonical one.
        const same = yield* findSameEntity(userId, command.entityType, parsed)
        if (same && command.onlyIfMissing) return duplicateCreateOutcome(command.entityType, same)
        if (same) {
          return yield* performMutation(userId, {
            commandId: command.commandId,
            action: 'update',
            entityType: command.entityType,
            entityId: same.id,
            baseVersion: same.version,
            patch: editOfCreate(command.entityType, editableFields(command.entityType, parsed)),
          })
        }
        const createdExit = yield* Effect.exit(createEntity(userId, command.entityType, parsed))
        if (Exit.isFailure(createdExit)) {
          const failure = Cause.squash(createdExit.cause)
          if (!(failure instanceof DatabaseError) || !isUniqueConstraintError(failure.cause)) {
            return yield* Effect.failCause(createdExit.cause)
          }
          // A concurrent writer won the unique race: resolve its canonical
          // row (by client id first, then by natural key) as a noop.
          const [byId, byNaturalKey] = yield* Effect.all(
            [
              findByClientId(userId, command.entityType, (parsed as { id?: unknown }).id),
              findCreateDuplicate(userId, command.entityType, parsed),
            ] as const,
            { concurrency: 'unbounded' },
          )
          const canonical = byId ?? byNaturalKey
          if (canonical) return duplicateCreateOutcome(command.entityType, canonical)
          return {
            status: 'rejected',
            entityType: command.entityType,
            message: 'Ya existe una entidad con esos datos.',
          }
        }
        const row = createdExit.value
        const requestedId = (parsed as { id?: unknown }).id
        if (
          command.entityType === 'pendingMovement' &&
          typeof requestedId === 'string' &&
          requestedId &&
          row.id !== requestedId
        ) {
          return duplicateCreateOutcome(command.entityType, row)
        }
        const revision = yield* recordSyncChange(userId, {
          entityType: command.entityType,
          entityId: row.id,
          changeType: 'create',
          payload: row,
          audit: true,
        })
        return {
          status: 'applied',
          entityType: command.entityType,
          entityId: row.id,
          entity: row,
          revision,
          ...(command.entityType === 'pendingMovement' ? occurrenceOutcomeFields(row) : {}),
        }
      }

      case 'update': {
        const existing = yield* loadEntity(userId, command.entityType, command.entityId)
        if (!existing) {
          return {
            status: 'not_found',
            entityType: command.entityType,
            entityId: command.entityId,
            message: 'Entidad no encontrada.',
          }
        }
        const schema = entityUpdateSchemas[command.entityType]
        // #657: a fulfilled occurrence cannot change its Movement or reopen
        // through a generic update — not even through an ADR 0003 rebase.
        // The guard runs before the version check so a stale relink gets the
        // stable canonical outcome instead of a conflict that would be retried.
        if (command.entityType === 'pendingMovement' && existing.status === 'confirmed') {
          const validation = schema.safeParse(command.patch)
          if (!validation.success) return rejectInvalidPayload(command.entityType, validation)
          const patch = validation.data as Record<string, unknown>
          const changesLink =
            'transactionId' in patch && patch.transactionId !== existing.transactionId
          const changesStatus = 'status' in patch && patch.status !== 'confirmed'
          if (changesLink || changesStatus) {
            return {
              status: 'noop',
              entityType: 'pendingMovement',
              entityId: existing.id,
              entity: existing,
              ...occurrenceOutcomeFields(existing),
              message: changesStatus
                ? 'Una ocurrencia cumplida no puede volver a otro estado.'
                : 'Una ocurrencia ya está cumplida con otro movimiento.',
            }
          }
        }
        if (existing.version !== command.baseVersion) {
          if (includesPatch(existing, command.patch)) {
            return {
              status: 'noop',
              entityType: command.entityType,
              entityId: existing.id,
              entity: existing,
              ...(command.entityType === 'pendingMovement'
                ? occurrenceOutcomeFields(existing)
                : {}),
            }
          }
          return {
            status: 'conflict',
            entityType: command.entityType,
            entityId: command.entityId,
            // The client tells from it whether the retry combines both changes or replaces one.
            entity: existing,
            currentVersion: existing.version,
            message: 'La versión base no coincide con la versión actual del servidor.',
            ...(command.entityType === 'pendingMovement' ? occurrenceOutcomeFields(existing) : {}),
          }
        }
        const validation = schema.safeParse(command.patch)
        if (!validation.success) return rejectInvalidPayload(command.entityType, validation)
        const parsed = validation.data
        if (
          command.entityType === 'pendingMovement' &&
          typeof parsed.transactionId === 'string' &&
          parsed.transactionId
        ) {
          // #657: confirming through the command path goes through the same
          // idempotent resolution service the provider path uses.
          const result = yield* resolveOccurrenceWithinTransaction(userId, {
            occurrenceId: existing.id,
            transactionId: parsed.transactionId,
            occurrencePatch: parsed as UpdatePendingMovementInput,
            expectedOccurrenceVersion: existing.version,
          })
          return resolverOutcome(result)
        }
        const row = yield* updateEntity(
          userId,
          command.entityType,
          command.entityId,
          parsed,
          command.baseVersion,
        ).pipe(
          // A failure, not an outcome: the transaction has to undo whatever part
          // of the edit was written.
          Effect.mapError((error) => {
            const message = updateConstraintMessage(command.entityType, error.cause)
            return message ? new DatabaseError({ cause: new RejectedCommandError(message) }) : error
          }),
        )
        if (!row) {
          const current = yield* loadEntity(userId, command.entityType, command.entityId)
          return current
            ? {
                status: 'conflict',
                entityType: command.entityType,
                entityId: command.entityId,
                currentVersion: current.version,
                message: 'La entidad cambió mientras se aplicaba el comando.',
                ...(command.entityType === 'pendingMovement'
                  ? occurrenceOutcomeFields(current)
                  : {}),
              }
            : {
                status: 'not_found',
                entityType: command.entityType,
                entityId: command.entityId,
                message: 'Entidad no encontrada.',
              }
        }
        const revision = yield* recordSyncChange(userId, {
          entityType: command.entityType,
          entityId: command.entityId,
          changeType: 'update',
          payload: row,
          audit: true,
        })
        return {
          status: 'applied',
          entityType: command.entityType,
          entityId: command.entityId,
          entity: row,
          revision,
          ...(command.entityType === 'pendingMovement' ? occurrenceOutcomeFields(row) : {}),
        }
      }

      case 'remove': {
        const existing = yield* loadEntity(userId, command.entityType, command.entityId)
        if (!existing) {
          return {
            status: 'not_found',
            entityType: command.entityType,
            entityId: command.entityId,
            message: 'Entidad no encontrada.',
          }
        }
        if (existing.version !== command.baseVersion) {
          return {
            status: 'conflict',
            entityType: command.entityType,
            entityId: command.entityId,
            currentVersion: existing.version,
            message: 'La versión base no coincide con la versión actual del servidor.',
          }
        }
        const relatedChanges = yield* removalChangesFor(
          userId,
          command.entityType,
          command.entityId,
        )
        const removed = yield* removeEntity(
          userId,
          command.entityType,
          command.entityId,
          command.baseVersion,
        )
        if (!removed) {
          const current = yield* loadEntity(userId, command.entityType, command.entityId)
          return current
            ? {
                status: 'conflict',
                entityType: command.entityType,
                entityId: command.entityId,
                currentVersion: current.version,
                message: 'La entidad cambió mientras se aplicaba el comando.',
              }
            : {
                status: 'not_found',
                entityType: command.entityType,
                entityId: command.entityId,
                message: 'Entidad no encontrada.',
              }
        }
        const changes: RecordSyncChangeInput[] = []
        for (const { entityType, entityId } of relatedChanges) {
          const row = yield* loadEntity(userId, entityType, entityId)
          changes.push({
            entityType,
            entityId,
            changeType: row ? 'update' : 'remove',
            payload: row,
            audit: true,
          })
        }
        changes.push({
          entityType: command.entityType,
          entityId: command.entityId,
          changeType: 'remove',
          audit: true,
        })
        const revision = yield* recordSyncChanges(userId, changes)
        return {
          status: 'applied',
          entityType: command.entityType,
          entityId: command.entityId,
          revision,
        }
      }
    }
  })
}

/**
 * Detects a primary-key/unique violation through any wrapping layer.
 *
 * SQLite surfaces it as `UNIQUE constraint failed: ...`, but Drizzle
 * rethrows as `DrizzleQueryError: Failed query: ...` with the SQLite error as
 * `cause` — matching only the outer message misses it (FINANCE-TRACKER-6:
 * a retried command then 500s instead of replaying its stored result), so
 * the whole `cause` chain is inspected.
 */
export function isUniqueConstraintError(error: unknown): boolean {
  return constraintFailure(error, /unique constraint|constraint failed/i)
}

function constraintFailure(error: unknown, pattern: RegExp): boolean {
  let current: unknown = error
  const seen = new Set<unknown>()
  while (current !== null && current !== undefined && !seen.has(current)) {
    seen.add(current)
    const message = current instanceof Error ? current.message : String(current)
    if (pattern.test(message)) return true
    current = current instanceof Error ? current.cause : undefined
  }
  return false
}

/**
 * Why an edit the database refuses can never succeed, or null when a retry may.
 * Only a duplicate is the user's doing; any other constraint is a defect to report.
 */
function updateConstraintMessage(entityType: SyncEntityType, cause: unknown): string | null {
  if (constraintFailure(cause, /unique constraint failed/i))
    return updateDuplicateMessage(entityType)
  if (!isUniqueConstraintError(cause)) return null
  reportApiRouteFailure(cause, { route: '/api/sync', status: 200 })
  return 'El cambio tiene datos que no son válidos.'
}

/** Finds a `RejectedCommandError` behind the DatabaseError wrapping the driver call. */
export function rejectedCommandMessage(error: unknown): string | null {
  let current: unknown = error
  const seen = new Set<unknown>()
  while (current !== null && current !== undefined && !seen.has(current)) {
    seen.add(current)
    if (current instanceof RejectedCommandError) return current.message
    current = current instanceof Error ? current.cause : undefined
  }
  return null
}

function replayStoredCommand(
  commandId: string,
  command: syncRepository.SyncCommandRow,
): CommandOutcome {
  if (!command.result) {
    return {
      commandId,
      replayed: false,
      status: 'in_progress',
      message: `El comando ${commandId} ya se está procesando.`,
    }
  }
  const stored = JSON.parse(command.result) as Partial<CommandOutcome>
  return {
    commandId,
    replayed: true,
    status: stored.status ?? 'applied',
    ...stored,
  }
}

function reserveCommand(
  userId: string,
  command: AcceptedCommandInput,
): Effect.Effect<CommandOutcome | null, DatabaseError, Database> {
  return Effect.gen(function* () {
    const existing = yield* syncRepository.getCommand(userId, command.commandId)
    if (existing) {
      if (!existing.result) {
        const staleBefore = new Date(Date.now() - PROCESSING_LEASE_MS).toISOString()
        const claimed = yield* syncRepository.claimStaleCommand(
          userId,
          command.commandId,
          existing.createdAt,
          staleBefore,
        )
        if (claimed) return null
      }
      return replayStoredCommand(command.commandId, existing)
    }

    const created = yield* Effect.exit(
      syncRepository.createCommand(userId, {
        id: command.commandId,
        commandType: command.action,
        payload: JSON.stringify(command),
        status: 'processing',
        result: null,
      }),
    )
    if (Exit.isSuccess(created)) return null

    // A concurrent replay of the same commandId wins the primary-key race:
    // return its stored outcome instead of failing the request.
    const failure = Cause.squash(created.cause)
    if (!(failure instanceof DatabaseError) || !isUniqueConstraintError(failure.cause)) {
      return yield* Effect.failCause(created.cause)
    }
    const raced = yield* syncRepository.getCommand(userId, command.commandId)
    if (!raced) {
      return yield* Effect.failCause(created.cause)
    }
    return replayStoredCommand(command.commandId, raced)
  })
}

/**
 * Applies a single sync command, honoring idempotent replay via
 * `sync_commands`'s primary key. Never throws for expected outcomes
 * (conflict/not_found/noop) — only for genuine infra failures.
 */
export function applyOneCommand(
  userId: string,
  command: AcceptedCommandInput,
): Effect.Effect<CommandOutcome, DatabaseError, Database> {
  return Effect.gen(function* () {
    const replay = yield* reserveCommand(userId, command)
    if (replay) {
      return replay
    }
    const comparedReviews =
      command.action === 'remove' && command.entityType === 'transaction'
        ? yield* reviewsProposing(userId, command.entityId)
        : []

    const exit = yield* Effect.exit(
      transaction(
        Effect.gen(function* () {
          const outcome = yield* performMutation(userId, command)
          yield* syncRepository.finalizeCommand(
            userId,
            command.commandId,
            outcome.status,
            JSON.stringify(outcome),
          )
          return outcome
        }),
      ),
    )
    if (Exit.isSuccess(exit)) {
      // In its own transaction: a record that cannot be imported does not undo the removal.
      if (exit.value.status === 'applied') yield* importUnmatchedReviews(userId, comparedReviews)
      return { commandId: command.commandId, replayed: false, ...exit.value }
    }

    const message = rejectedCommandMessage(Cause.squash(exit.cause))
    if (message === null) {
      return yield* Effect.failCause(exit.cause)
    }
    // Finalize with the outer handle (the SQLite transaction was rolled
    // back) so the reservation never stays `processing` and a
    // replay returns the rejection.
    const outcome: Omit<CommandOutcome, 'commandId' | 'replayed'> = {
      status: 'rejected',
      ...('entityType' in command ? { entityType: command.entityType } : {}),
      message,
    }
    yield* syncRepository.finalizeCommand(
      userId,
      command.commandId,
      outcome.status,
      JSON.stringify(outcome),
    )
    return { commandId: command.commandId, replayed: false, ...outcome }
  })
}

export interface SyncBatchResult {
  results: CommandOutcome[]
  revision: number
  halted: boolean
}

/**
 * Applies a batch of ≤5 commands, halting on the first `conflict` or
 * `in_progress` outcome (fail-fast semantics —
 * the client must resolve the conflict before any later command in the
 * batch is considered).
 */
export function applySyncBatch(
  userId: string,
  commands: AcceptedCommandInput[],
): Effect.Effect<SyncBatchResult, DatabaseError, Database> {
  return Effect.gen(function* () {
    const results: CommandOutcome[] = []
    let halted = false
    for (const command of commands) {
      const outcome = yield* applyOneCommand(userId, command)
      results.push(outcome)
      if (haltsBatch(outcome.status)) {
        halted = true
        break
      }
    }
    const revisionRow = yield* syncRepository.ensureRevision(userId)
    return { results, revision: revisionRow.revision, halted }
  })
}
