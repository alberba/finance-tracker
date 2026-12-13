/**
 * Per-command sync-command applier (WP4), consumed by `POST /api/sync`.
 *
 * Design (per `docs/archive/work-packages.md` WP4):
 * - Each command is reserved before mutation, so concurrent replay of one
 *   `commandId` is applied at most once. Node + SQLite also wraps the remaining
 *   writes in a transaction; D1 executes them sequentially because it has no
 *   interactive multi-statement transaction API.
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
 * its optional loading/creation/edit hooks. Only WP6 repositories are called,
 * through the registry — never raw Drizzle/SQL — per the "repositories are
 * the sole caller of Drizzle" design decision.
 */

import { RejectedCommandError } from '../../../db/repositories/shared'
import { Cause, Effect, Exit } from 'effect'
import { Database, DatabaseError, transaction } from '../../../db/database'
import * as accountsRepository from '../../../db/repositories/accounts'
import * as userSettingsRepository from '../../../db/repositories/user-settings'
import * as stockeventsCashMappingsRepository from '../../../db/repositories/stockevents-cash-mappings'
import * as syncRepository from '../../../db/repositories/sync'
import * as auditEventsRepository from '../../../db/repositories/audit-events'
import {
  entityCreatePayloadSchemas,
  entityUpdateSchemas,
  haltsBatch,
  type CommandStatus,
  type SyncCommandInput,
  type SyncEntityType,
} from './command-schemas'
import {
  createEntity,
  loadEntity,
  removeEntity,
  updateEntity,
  type VersionedEntityRow,
} from './entity-registry'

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

/** Records the change/audit trail and bumps the revision cursor for a successful mutation. */
function recordChange(
  userId: string,
  entityType: SyncEntityType | 'userSettings',
  entityId: string,
  changeType: 'create' | 'update' | 'remove',
  payload: unknown,
): Effect.Effect<number, DatabaseError, Database> {
  return Effect.gen(function* () {
    const revisionRow = yield* syncRepository.bumpRevision(userId)
    yield* syncRepository.createChange(userId, {
      revision: revisionRow.revision,
      entityType,
      entityId,
      changeType,
      payload: payload === undefined ? null : JSON.stringify(payload),
    })
    yield* auditEventsRepository.create(userId, {
      eventType: `sync.${changeType}`,
      entityType,
      entityId,
      metadata: null,
    })
    return revisionRow.revision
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

/** Runs the actual mutation for one command inside an already-open transaction. */
function performMutation(
  userId: string,
  command: SyncCommandInput,
): Effect.Effect<Omit<CommandOutcome, 'commandId' | 'replayed'>, DatabaseError, Database> {
  return Effect.gen(function* () {
    switch (command.action) {
      case 'noop':
        return { status: 'noop' }

      case 'settingsUpdate': {
        const { twrLiquidityAccountIds, stockeventsCashMappings, ...settingsPatch } = command.patch
        // The row stores the flag as `0`/`1`; the patch carries a boolean, so
        // replay detection must compare like with like.
        const settingsPatchForCompare = {
          ...settingsPatch,
          ...(typeof settingsPatch.onboardingPresented === 'boolean'
            ? { onboardingPresented: settingsPatch.onboardingPresented ? 1 : 0 }
            : {}),
          ...(typeof settingsPatch.onboardingDismissed === 'boolean'
            ? { onboardingDismissed: settingsPatch.onboardingDismissed ? 1 : 0 }
            : {}),
          ...(typeof settingsPatch.onboardingCompleted === 'boolean'
            ? { onboardingCompleted: settingsPatch.onboardingCompleted ? 1 : 0 }
            : {}),
          ...(typeof settingsPatch.tourDesktopSeen === 'boolean'
            ? { tourDesktopSeen: settingsPatch.tourDesktopSeen ? 1 : 0 }
            : {}),
          ...(typeof settingsPatch.tourMobileSeen === 'boolean'
            ? { tourMobileSeen: settingsPatch.tourMobileSeen ? 1 : 0 }
            : {}),

          ...(typeof settingsPatch.stockeventsEnabled === 'boolean'
            ? { stockeventsEnabled: settingsPatch.stockeventsEnabled ? 1 : 0 }
            : {}),
          ...(typeof settingsPatch.stockeventsTradesToCash === 'boolean'
            ? { stockeventsTradesToCash: settingsPatch.stockeventsTradesToCash ? 1 : 0 }
            : {}),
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
        const revision = yield* recordChange(userId, 'userSettings', userId, 'update', entity)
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
        if (existing)
          return {
            status: 'noop',
            entityType: command.entityType,
            entityId: existing.id,
            entity: existing,
          }
        const row = yield* createEntity(userId, command.entityType, parsed)
        const revision = yield* recordChange(userId, command.entityType, row.id, 'create', row)
        return {
          status: 'applied',
          entityType: command.entityType,
          entityId: row.id,
          entity: row,
          revision,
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
        if (existing.version !== command.baseVersion) {
          if (includesPatch(existing, command.patch)) {
            return {
              status: 'noop',
              entityType: command.entityType,
              entityId: existing.id,
              entity: existing,
            }
          }
          return {
            status: 'conflict',
            entityType: command.entityType,
            entityId: command.entityId,
            currentVersion: existing.version,
            message: 'La versión base no coincide con la versión actual del servidor.',
          }
        }
        const schema = entityUpdateSchemas[command.entityType]
        const validation = schema.safeParse(command.patch)
        if (!validation.success) return rejectInvalidPayload(command.entityType, validation)
        const parsed = validation.data
        const row = yield* updateEntity(
          userId,
          command.entityType,
          command.entityId,
          parsed,
          command.baseVersion,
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
              }
            : {
                status: 'not_found',
                entityType: command.entityType,
                entityId: command.entityId,
                message: 'Entidad no encontrada.',
              }
        }
        const revision = yield* recordChange(
          userId,
          command.entityType,
          command.entityId,
          'update',
          row,
        )
        return {
          status: 'applied',
          entityType: command.entityType,
          entityId: command.entityId,
          entity: row,
          revision,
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
        const revision = yield* recordChange(
          userId,
          command.entityType,
          command.entityId,
          'remove',
          null,
        )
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
 * D1 surfaces it as `D1_ERROR: UNIQUE constraint failed: ...`, but Drizzle
 * rethrows as `DrizzleQueryError: Failed query: ...` with the D1 error as
 * `cause` — matching only the outer message misses it (FINANCE-TRACKER-6:
 * a retried command then 500s instead of replaying its stored result), so
 * the whole `cause` chain is inspected.
 */
export function isUniqueConstraintError(error: unknown): boolean {
  const pattern = /unique constraint|constraint failed/i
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

/** Finds a `RejectedCommandError` behind the DatabaseError wrapping the driver call. */
function rejectedCommandMessage(error: unknown): string | null {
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
  command: SyncCommandInput,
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
  command: SyncCommandInput,
): Effect.Effect<CommandOutcome, DatabaseError, Database> {
  return Effect.gen(function* () {
    const replay = yield* reserveCommand(userId, command)
    if (replay) {
      return replay
    }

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
      return { commandId: command.commandId, replayed: false, ...exit.value }
    }

    const message = rejectedCommandMessage(Cause.squash(exit.cause))
    if (message === null) {
      return yield* Effect.failCause(exit.cause)
    }
    // Finalize with the outer handle (the SQLite transaction was rolled
    // back; D1 has none) so the reservation never stays `processing` and a
    // replay returns the rejection. Guards throw before any write.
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
  commands: SyncCommandInput[],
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
