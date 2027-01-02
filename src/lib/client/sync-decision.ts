import {
  NATURAL_KEYS,
  type CommandResolution,
  type CommandStatus,
  type SyncEntityType,
} from '../server/sync/command-schemas'
import {
  commandOccurrenceId,
  commandTransactionId,
  SETTINGS_ROW,
  type AppliedEdit,
  type ReplacedRow,
  type RetireTransactionInput,
} from './durable-intents'
import type { OutboxEntry, RebaseTarget } from './outbox'
import type { SyncBootstrap } from './state-projection'
import { settingsStillHold, stillHolds, type RemoteChange } from './sync-read-model'

/** Refusals over one version after which an intent step stops being sent on its own. */
const MAX_REFUSALS_PER_VERSION = 5

/**
 * One entry of `POST /api/sync`'s `results` (`CommandOutcome` in
 * `src/lib/server/sync/apply-command.ts`).
 */
export interface SyncCommandResult {
  commandId: string
  status: CommandStatus
  entityType?: string
  entityId?: string
  entity?: unknown
  /** The Movement that fulfils the occurrence (`confirmOccurrence`). */
  transaction?: unknown
  revision?: number
  currentVersion?: number
  message?: string
  /** Canonical occurrence/Movement ids when the server resolved one (#657/#658). */
  occurrenceId?: string
  transactionId?: string
  resolution?: CommandResolution
  /** The server had already applied it: `entity` is the row as it was then. */
  replayed?: boolean
}

type VersionOutcome = NonNullable<OutboxEntry['reapplied']>

/** An intent step the server refused for its version, and how many times over the same one. */
export interface VersionRefusal {
  baseVersion: number
  times: number
}

/** What this device knows when the answer arrives. */
export interface DecisionContext {
  readModel: SyncBootstrap | null
  /** The last refusal of the intent step this entry belongs to. */
  lastRefusal: VersionRefusal | undefined
  /** This change, or one made here after it, skips, confirms or removes its pending. */
  pendingClosed: boolean
}

/** What a confirmed command leaves to record before it goes out of the queue. */
export interface Confirmation {
  kind: 'confirmed'
  /** Rows for the read model. */
  changes: RemoteChange[]
  /** What to say of the other device's change it met. */
  notices: VersionOutcome[]
  appliedEdit?: AppliedEdit
  /** The settings row to cache. */
  settings?: unknown
  /** It confirmed a private quote configuration (#491). */
  configuration: boolean
  /** The server has a row the read model may never have seen: it is read whole again. */
  needsBootstrap: boolean
  /** The server already held the created row under another id. */
  replaced?: { createdId: string; row: ReplacedRow }
  /** Canonical ids to adopt (#658). */
  resolution?: CommandResolution
  /** Optimistic Movement replaced by the canonical one. */
  retire?: RetireTransactionInput
}

/** What to do with a queued command, given the server's answer to it. */
export type SyncDecision =
  /** Another request holds it: it and the rest of the batch stay queued, for after a backoff. */
  | { kind: 'resendLater' }
  | Confirmation
  /** Its intent rebuilds the step; `stalled`, it fails instead and the person can retry it. */
  | { kind: 'rebuildStep'; refusal: VersionRefusal; stalled: boolean }
  /** It goes out of the queue and its link is recovered from the movement (#489). */
  | { kind: 'recoverLink'; movementId: string; instrumentId: string }
  /** It goes out of the queue and is worked out again. */
  | { kind: 'dropAdvance' }
  /** It stays queued, over the server's version (ADR 0003). */
  | { kind: 'rebase'; target: RebaseTarget }
  /** It stays queued as it is. */
  | { kind: 'keep' }
  /** It can never succeed. `lost`: something the person did is not saved, and it is said. */
  | { kind: 'refused'; lost: boolean }

/**
 * The resolution a command outcome can adopt: only explicit canonical fields
 * of a pending occurrence command, and never a derived id. A fulfilled
 * occurrence outcome is a handled success even when the HTTP status is a
 * version conflict with both canonical ids present.
 */
function adoptableResolution(
  command: OutboxEntry['command'],
  result: SyncCommandResult,
): CommandResolution | undefined {
  if (!commandOccurrenceId(command)) return undefined
  const resolution = result.resolution
  if (!resolution) return undefined
  if (result.status === 'applied' || result.status === 'noop') return resolution
  if (result.status === 'conflict' && resolution.transactionId) return resolution
  return undefined
}

/** Whether the row a `create` was applied to kept a balance another device had put there. */
function keepsOthersBalances(created: Record<string, unknown>, row: unknown): boolean {
  type Balances = { balances?: Array<{ accountId: string; balance: number }> }
  const mine = (created as Balances).balances ?? []
  return ((row as Balances).balances ?? []).some(
    ({ accountId, balance }) =>
      !mine.some((item) => item.accountId === accountId && item.balance === balance),
  )
}

/** The server's row of an entity as a change to the read model. */
function rowChange(entityType: SyncEntityType, row: unknown): RemoteChange | null {
  const id = (row as { id?: unknown } | null | undefined)?.id
  return typeof id === 'string'
    ? { entityType, entityId: id, changeType: 'update', payload: JSON.stringify(row) }
    : null
}

/** The change one command's returned entity makes to the read model. */
function confirmedChange(command: OutboxEntry['command'], entity: unknown): RemoteChange | null {
  if (command.action === 'confirmOccurrence') return rowChange('pendingMovement', entity)
  if (command.action === 'settingsUpdate') {
    return entity && typeof entity === 'object'
      ? {
          entityType: 'userSettings',
          entityId: '',
          changeType: 'update',
          payload: JSON.stringify(entity),
        }
      : null
  }
  if (command.action === 'remove') {
    return {
      entityType: command.entityType,
      entityId: command.entityId,
      changeType: 'remove',
      payload: null,
    }
  }
  if (
    (command.action === 'create' || command.action === 'update') &&
    entity &&
    typeof entity === 'object'
  ) {
    return rowChange(
      command.entityType,
      // A tracking link's row says which instrument, not what it is: until the catalog
      // comes, it keeps what the command said, so the instrument is never nameless.
      command.entityType === 'userInstrument'
        ? { ...(command.action === 'create' ? command.data : command.patch), ...entity }
        : entity,
    )
  }
  return null
}

const versionOf = (entity: unknown): number => (entity as { version: number }).version

function appliedEditOf(command: OutboxEntry['command'], entity: unknown): AppliedEdit | undefined {
  if (!entity) return undefined
  if (command.action === 'update') {
    const { entityType, entityId, baseVersion } = command
    return { entityType, entityId, baseVersion, version: versionOf(entity) }
  }
  if (command.action === 'settingsUpdate' && command.baseVersion !== undefined) {
    return { ...SETTINGS_ROW, baseVersion: command.baseVersion, version: versionOf(entity) }
  }
  return undefined
}

function confirm(
  { command, beforeRestore, reapplied }: OutboxEntry,
  result: SyncCommandResult,
  resolution: CommandResolution | undefined,
  readModel: SyncBootstrap | null,
): Confirmation {
  const { entity, entityId } = result
  const applied = result.status === 'applied'
  const tracksInstrument = 'entityType' in command && command.entityType === 'userInstrument'
  // Applied before a restore: the row just downloaded, or its absence, is what counts.
  const outdated = beforeRestore && result.replayed
  const changes: Array<RemoteChange | null> = []
  // The link to an instrument waits for its row, even if the restore took it away. A noop with an
  // explicit canonical entity (duplicate occurrence, already fulfilled externally) still
  // converges the read model and cache to that row (#658).
  if (applied ? !outdated || tracksInstrument : entity !== undefined) {
    changes.push(confirmedChange(command, entity))
    // Both rows at once: the occurrence never shows as paid without its movement.
    changes.push(rowChange('transaction', result.transaction))
  }
  const decision: Confirmation = {
    kind: 'confirmed',
    changes: [],
    notices: reapplied ? [reapplied] : [],
    appliedEdit: applied ? appliedEditOf(command, entity) : undefined,
    settings: !outdated && command.action === 'settingsUpdate' ? entity : undefined,
    configuration: applied && tracksInstrument,
    // The configuration already existed server-side: without a fresh bootstrap the dependent
    // link may not resolve its catalog reference (#491).
    needsBootstrap: result.status === 'noop' && tracksInstrument,
    resolution,
  }
  if (
    command.action === 'create' &&
    (command.entityType === 'transaction' || NATURAL_KEYS[command.entityType]) &&
    entityId &&
    entityId !== command.data.id
  ) {
    // Another device had put its own there first: ours replaced it, and it is said.
    if (applied) {
      decision.notices.push(keepsOthersBalances(command.data, entity) ? 'combined' : 'replaced')
    }
    decision.replaced = {
      createdId: String(command.data.id),
      row: {
        entityType: command.entityType,
        entityId,
        ...(applied ? { version: versionOf(entity) } : {}),
      },
    }
  }
  if (resolution) {
    // A canonical occurrence/Movement replaces the optimistic ids: hide any landed ghost Movement
    // locally and queue its removal (durable-intents does the atomic remap of the queue).
    const oldOccurrence = commandOccurrenceId(command)
    if (
      oldOccurrence &&
      oldOccurrence !== resolution.occurrenceId &&
      readModel?.pendingMovements.some((row) => row.id === oldOccurrence)
    ) {
      changes.push({
        entityType: 'pendingMovement',
        entityId: oldOccurrence,
        changeType: 'remove',
        payload: null,
      })
    }
    const oldTransaction = commandTransactionId(command)
    const ghost =
      oldTransaction &&
      resolution.transactionId &&
      oldTransaction !== resolution.transactionId &&
      readModel?.transactions.find((row) => row.id === oldTransaction)
    if (ghost) {
      decision.retire = { id: oldTransaction, baseVersion: ghost.version ?? 1 }
      changes.push({
        entityType: 'transaction',
        entityId: oldTransaction,
        changeType: 'remove',
        payload: null,
      })
    }
  }
  decision.changes = changes.filter((change) => change !== null)
  return decision
}

/**
 * ADR 0003: a same-user conflict is never worth a modal — it is reapplied over the server's
 * current version and the queue keeps moving, instead of freezing everything behind it.
 */
function resolveConflict(
  entry: OutboxEntry,
  result: SyncCommandResult,
  { readModel, lastRefusal }: DecisionContext,
): SyncDecision {
  const { command, seen } = entry
  if (entry.intent) {
    // The owning module rebuilds this step from the movement's current state after this cycle
    // pulled the server's rows. Never rebase the stored patch (#489/#487).
    const baseVersion = 'baseVersion' in command ? (command.baseVersion ?? 0) : 0
    const times = lastRefusal?.baseVersion === baseVersion ? lastRefusal.times + 1 : 1
    // A step rebuilt before the download that brings the new version is refused again, but one
    // that never moves on would be sent forever: it fails, and the user can retry it.
    const stalled = times >= MAX_REFUSALS_PER_VERSION
    return { kind: 'rebuildStep', refusal: { baseVersion, times }, stalled }
  }
  if (entry.publication?.origin === 'instrumentLink' && command.action === 'update') {
    // A link-owned command from a build without intents (#489 queue) is not blindly rebased: the
    // old recovery path re-reads the movement.
    const { movementId, instrumentId } = entry.publication
    return { kind: 'recoverLink', movementId, instrumentId }
  }
  if (entry.automatic) return { kind: 'dropAdvance' }

  let held: boolean
  if (command.action === 'update' || command.action === 'remove') {
    held = seen !== undefined && stillHolds(command.entityType, result.entity, seen)
  } else if (command.action === 'settingsUpdate') {
    // The answer does not bring the settings: they are the read model's, pulled before sending.
    held =
      seen !== undefined &&
      readModel !== null &&
      readModel.settings?.version === result.currentVersion &&
      settingsStillHold(readModel, seen)
  } else {
    return { kind: 'keep' }
  }
  return {
    kind: 'rebase',
    target: {
      seq: entry.seq,
      baseVersion: result.currentVersion ?? command.baseVersion,
      reapplied: entry.reapplied !== 'replaced' && held ? 'combined' : 'replaced',
    },
  }
}

/**
 * `not_found` (entity removed elsewhere) and `rejected` (invalid payload, dangling reference,
 * entity in use) can never succeed on retry: the command goes out of the queue, and what the
 * person loses with it is said.
 */
function losesSomething(
  { command, intent, automatic }: OutboxEntry,
  status: CommandStatus,
  pendingClosed: boolean,
): boolean {
  // An occurrence the app generated and nobody edited, or one skipped before it was sent.
  if (automatic) return false
  if (
    command.action === 'create' &&
    command.entityType === 'pendingMovement' &&
    command.data.status === 'skipped'
  ) {
    return false
  }
  if (status !== 'not_found') return true
  // Removing what another device already removed loses nothing either.
  if (command.action === 'remove') return false
  // A pending movement's rule can be removed elsewhere: the server deletes its open unfulfilled
  // occurrences (#656), so the queued update has nothing left to address. An intent records its
  // own failure (#493); an edit is lost, unless the pending was closed by it or afterwards.
  const updatesPending = 'entityType' in command && command.entityType === 'pendingMovement'
  return !(updatesPending && (intent !== undefined || pendingClosed))
}

/** Decides what to do with a queued command from the server's answer; the store carries it out. */
export function decideSyncResult(
  entry: OutboxEntry,
  result: SyncCommandResult,
  context: DecisionContext,
): SyncDecision {
  const { status } = result
  if (status === 'in_progress') return { kind: 'resendLater' }
  const resolution = adoptableResolution(entry.command, result)
  if (status === 'applied' || status === 'noop' || (status === 'conflict' && resolution)) {
    return confirm(entry, result, resolution, context.readModel)
  }
  if (status === 'conflict') return resolveConflict(entry, result, context)
  return { kind: 'refused', lost: losesSomething(entry, status, context.pendingClosed) }
}
