/**
 * WP7b — thin translation layer from domain-store mutations to the
 * per-entity sync commands `useSyncStore().enqueueCommandEffect()` expects
 * (`src/lib/server/sync/command-schemas.ts`).
 *
 * Design (documented per the WP7b assignment, "wire domain stores to
 * per-entity sync commands"):
 *
 * - The authenticated client always uses sync; the demo enqueues into
 *   its local queue through the same calls and never sends them (#606).
 * - Domain stores keep mutating `financialStateStore.state` via
 *   `commitState` exactly as before; the per-entity intention modules
 *   (`category-write.ts`, `account-write.ts`, …, since #607) call into this
 *   module *alongside* that, addressed by each entity's own id and rebuilt
 *   from the live state — never by diffing before/after lists.
 * - Money amounts are NOT converted to minor units here. `entityCreateSchemas`
 *   /`entityUpdateSchemas` (`command-schemas.ts`) declare `amount` etc. as
 *   plain decimal `z.number()` — the same shape the domain layer already
 *   uses — because the repository layer (`src/db/repositories/*`)
 *   does the integer-minor-unit conversion at the database read/write boundary,
 *   not at the API/command boundary. `src/lib/money.ts`'s own doc comment
 *   confirms this ("this module does not change any existing call site").
 *   So this file never imports it.
 *
 * Id/entity-reference correlation this module solves (#624):
 *
 * An entity created from now on carries the identity the client minted for
 * it — a UUID sent as `data.id` in its `create`, which is its primary key in
 * the server too (ADR 0001). A reference is that id and nothing else: intentions
 * carry ids, never a lookup. The outbox is FIFO, so a referenced create
 * queued ahead arrives first; a reference that does not exist server-side
 * is rejected there and shown like any other rejection. The one thing a
 * lookup used to provide is the row's `version` for `update`/`remove`:
 * that now travels on the intention, read from the `State` entity the
 * person saw (`version` in `src/scripts/types.ts`), so an edit goes out
 * with the seen version even if a fresher row has landed in a cache since
 * — the server conflicts and ADR 0003 rebases it with a notice instead of
 * silently overwriting the other device's change. While the create is
 * still queued the entity has no version yet and the edit folds into it.
 *
 * Aggregates whose identity is a real natural key are matched on those
 * attributes instead (`syncUpsertByKey`): a goal on its key, a budget cell
 * on `(categoryId, year, month)`, a snapshot on `(year, month)`. Those are
 * the entity's own columns, not a string agreed between the client and the
 * migrator. Categories are addressed by their own id since #607 — see
 * `category-write.ts`, which publishes their intentions.
 *
 * Anything not yet acknowledged is folded into its still-queued `create`
 * (`mergeIntoPendingCreate`/`cancelPendingCreate`) — see those functions' doc
 * comments in `src/stores/sync.ts`.
 *
 * Known, documented leftovers (exotic edge flows intentionally NOT covered
 * here — see the WP7b report for the full list):
 * - In-flight entity identities are scoped to the current user; a
 *   referencing intention waits for the referenced create's durable queue
 *   write (`awaitQueuedCreate`), not a server acknowledgement. Recurrence
 *   enqueues rule creates before their pending movements. A pending
 *   movement whose recurring-rule create has not landed in the queue in
 *   this tab is not enqueued and returns failure.
 * - `settings.ts`'s TWR liquidity toggle sends the whole selection through
 *   `syncTwrLiquidityAccounts` in `account-write.ts` (a `settingsUpdate`),
 *   resolved to server `account` ids.
 * - `wealth.ts`'s `saveSnapshot` publishes the snapshot by its own id
 *   (`publishWealthSnapshotSave` in `wealth-snapshot.ts`), with its balances
 *   nested under `data.balances` (each balance keyed by its account id), and
 *   its later saves as `balanceChanges`, only the accounts edited — see
 *   `command-schemas.ts`'s doc comment for why `snapshot_balances` travels nested instead of as its own command.
 * - `market.ts` syncs the tracking link through `userInstrument`: creation
 *   finds-or-creates the shared catalog row by (symbol, market) (#622);
 *   editing its catalog fields corrects the price source for everyone.
 * - `stockevents.ts` syncs its settings through `settingsUpdate`
 *   (`stockeventsEnabled`, `stockeventsCashMappings`) and its symbol/cash
 *   rows through the `stockeventsMapping`/`stockeventsCashEntry` entities.
 *   Only `integration_credentials` stays excluded.
 * - Accounts are addressed by their own id since #608 — see
 *   `account-write.ts`, which publishes their intentions; the kind travels
 *   on the account itself, not on the list the UI showed it in.
 * - `data.ts`'s JSON restore and "empezar de cero" call their own
 *   endpoints (`/api/data/import`, `/api/state/reset`) and reload —
 *   intentionally not routed through the sync command outbox.
 */

import { Deferred, Effect, Semaphore } from 'effect'

import type { DashboardLayoutPreference } from '../dashboard-layout'
import type { InvestmentGrouping } from '../investment-grouping'
import { useSyncStore } from '../../stores/sync'
import type { SyncEntityType } from '../server/sync/command-schemas'
import { newId } from './ids'
import {
  CREATED_VERSION,
  InvalidCommandError,
  type EditContext,
  type PendingCreateMatch,
} from './outbox'
import type { ClientRuntimeServices } from './runtime'
import { nothingToSend } from './unsaved-rows'
import type { ClientStorageError } from './storage'

type JsonRecord = Record<string, unknown>

/** Errors an intention can fail with (#625): the store shows these typed. */
export type IntentionError = InvalidCommandError | ClientStorageError

/**
 * Predicate over a row: it selects a cached entity out of the local cache,
 * and separately matches a still-queued `create`'s payload. One type because
 * it is one concept — the identity the client can address an entity by,
 * before and after the server acknowledges it — and before/after forms of the
 * same entity always agree.
 */
export type EntityMatch = PendingCreateMatch

/**
 * Creates still landing in this tab's outbox, by user/entity/id. The value
 * is a latch several effects can wait on (#624, #625): it completes with
 * the created id (or `null` when the create could not be queued) as soon as
 * the create's own effect settles, and is dropped then. Only ordering is
 * at stake — the create still has to land in the FIFO queue ahead of any
 * command that references it.
 */
const pendingEntityCreates = new Map<string, Deferred.Deferred<string | null>>()

function entityCreateKey(
  userId: string | null,
  entityType: SyncEntityType,
  entityId: string,
): string {
  return JSON.stringify([userId, entityType, entityId])
}

/** Matches a still-queued `create` by the identity the client gave it. */
function identityMatch(id: string): EntityMatch {
  return (entity) => entity.id === id
}

function warn(entityType: SyncEntityType, localId: string, verb: string): void {
  if (typeof console !== 'undefined') {
    console.warn(
      `[sync] No se pudo ${verb} "${entityType}" (id local "${localId}"): todavía no se ha sincronizado con el servidor.`,
    )
  }
}

/** What an edit changes: its patch and what those fields held before it. */
export interface FieldChanges {
  patch: JsonRecord
  seen: JsonRecord
}

/**
 * The fields of `data` that differ from `known`, the same row as the person had it: only those
 * travel, so whatever another device changed in the others stays. The fields of a group that are
 * checked against each other all go when one of them changes.
 */
export function changedFields(
  data: JsonRecord,
  known: JsonRecord,
  groups: readonly (readonly string[])[] = [],
): FieldChanges {
  const changed = new Set(
    Object.keys(data).filter(
      (field) => JSON.stringify(data[field] ?? null) !== JSON.stringify(known[field] ?? null),
    ),
  )
  for (const group of groups) {
    if (group.some((field) => changed.has(field))) group.forEach((field) => changed.add(field))
  }
  const pick = (row: JsonRecord) =>
    Object.fromEntries(
      [...changed].filter((field) => field in data).map((field) => [field, row[field] ?? null]),
    )
  return { patch: pick(data), seen: pick(known) }
}

/** Enqueues an `update` addressed by id with the version the intention carries. */
function enqueueUpdate(
  syncStore: ReturnType<typeof useSyncStore>,
  entityType: SyncEntityType,
  ref: { entityId: string; version: number },
  patch: JsonRecord,
  context?: EditContext,
): Effect.Effect<unknown, IntentionError, ClientRuntimeServices> {
  return syncStore.enqueueCommandEffect(
    {
      action: 'update',
      entityType,
      entityId: ref.entityId,
      baseVersion: ref.version,
      patch,
    },
    context,
  )
}

/** Enqueues a `remove` addressed by id with the version the intention carries. */
function enqueueRemove(
  syncStore: ReturnType<typeof useSyncStore>,
  entityType: SyncEntityType,
  ref: { entityId: string; version: number },
): Effect.Effect<unknown, IntentionError, ClientRuntimeServices> {
  return syncStore.enqueueCommandEffect({
    action: 'remove',
    entityType,
    entityId: ref.entityId,
    baseVersion: ref.version,
  })
}

/**
 * Enqueues a `create` command carrying the entity's own identity (`id`),
 * which the server stores as the row's primary key (ADR 0001) — re-sending
 * it is a no-op instead of a duplicate. In the demo the same create lands in
 * its local queue and is never sent (#606).
 *
 * `data.id` wins over the `id` argument when the caller already minted one
 * (e.g. a category that another command in the same batch has to reference).
 * A typed queueing failure (`InvalidCommandError`/`ClientStorageError`)
 * fails this effect; the store action running it decides how to show it.
 */
export function syncCreate(
  entityType: SyncEntityType,
  id: string,
  data: JsonRecord,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  const syncStore = useSyncStore()
  const entityId = typeof data.id === 'string' && data.id ? data.id : id
  const key = entityCreateKey(syncStore.userId, entityType, entityId)
  return Effect.gen(function* () {
    const alreadyCreating = pendingEntityCreates.get(key)
    if (alreadyCreating) {
      const created = yield* Deferred.await(alreadyCreating)
      return Boolean(created)
    }
    const deferred = yield* Deferred.make<string | null>()
    pendingEntityCreates.set(key, deferred)
    // Already queued in this outbox (this tab or another): one create per id.
    // An already-acknowledged id is the server's idempotent `noop` on replay.
    const exit = yield* Effect.exit(
      Effect.gen(function* () {
        const queuedId = yield* syncStore.peekPendingCreateIdEffect(
          entityType,
          identityMatch(entityId),
        )
        if (queuedId) return queuedId
        const entry = yield* syncStore.enqueueCommandEffect({
          action: 'create',
          entityType,
          data: { ...data, id: entityId },
        })
        return entry ? entityId : null
      }),
    )
    yield* Deferred.succeed(deferred, exit._tag === 'Success' ? exit.value : null)
    if (pendingEntityCreates.get(key) === deferred) pendingEntityCreates.delete(key)
    const createdId = yield* exit
    return Boolean(createdId)
  })
}

/**
 * Waits until an in-flight create of this tab has landed in the outbox.
 * Ordering only (#624): the reference already is the id, but a command must
 * not overtake the create it references within the same tab's cascade of
 * floating intentions. A create from another tab is already queued (that
 * is how its row reached this tab's `State`), and a synced row needs no
 * wait — FIFO does the rest.
 */
export function awaitQueuedCreate(
  entityType: SyncEntityType,
  entityId: string,
): Effect.Effect<void> {
  return Effect.gen(function* () {
    const creating = pendingEntityCreates.get(
      entityCreateKey(useSyncStore().userId, entityType, entityId),
    )
    if (creating) yield* Deferred.await(creating).pipe(Effect.ignore)
  })
}

/**
 * Enqueues an `update` addressed by id with the version the intention
 * captured when the person accepted it. When it captured none, the row is one
 * this device has just added: the patch folds into its still-queued `create`,
 * or follows it as its own command once the create has been sent. It never re-reads the version the `State` carries by the
 * time it runs (#626 review): a fresher version landing meanwhile is the
 * other device's change, and sending it would overwrite that change
 * without the conflict/rebase notice. Warns (does not throw) if neither
 * applies.
 */
export function syncUpdate(
  entityType: SyncEntityType,
  localId: string,
  patch: JsonRecord,
  version?: number,
  context?: EditContext,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  const syncStore = useSyncStore()
  return Effect.gen(function* () {
    if (typeof version === 'number') {
      return Boolean(
        yield* enqueueUpdate(syncStore, entityType, { entityId: localId, version }, patch, context),
      )
    }
    const matches = identityMatch(localId)
    const merged =
      (yield* syncStore.sentCreateIdEffect(entityType, matches)) === null &&
      (yield* syncStore.mergeIntoPendingCreateEffect(entityType, matches, patch))
    if (merged) return true
    // Asked again: the create may have left meanwhile, and then it refuses the patch.
    if ((yield* syncStore.sentCreateIdEffect(entityType, matches)) !== null) {
      const created = { entityId: localId, version: CREATED_VERSION }
      return Boolean(yield* enqueueUpdate(syncStore, entityType, created, patch, context))
    }
    warn(entityType, localId, 'actualizar')
    return false
  })
}

/** `syncUpdate` with what an edit changed; one that changed nothing has nothing to send. */
export function syncChanges(
  entityType: SyncEntityType,
  localId: string,
  { patch, ...context }: FieldChanges & EditContext,
  version?: number,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  if (Object.keys(patch).length === 0) return nothingToSend(localId)
  return syncUpdate(entityType, localId, patch, version, context)
}

/**
 * Enqueues a `remove` addressed by id with the version the intention
 * captured when the person accepted it, cancels the still-queued `create` of
 * a row that never left this device, or follows one already sent. Like `syncUpdate`, it never
 * re-reads the current `State` version as a fallback.
 */
export function syncRemove(
  entityType: SyncEntityType,
  localId: string,
  version?: number,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  const syncStore = useSyncStore()
  return Effect.gen(function* () {
    if (typeof version === 'number') {
      return Boolean(yield* enqueueRemove(syncStore, entityType, { entityId: localId, version }))
    }
    const matches = identityMatch(localId)
    const cancelled =
      (yield* syncStore.sentCreateIdEffect(entityType, matches)) === null &&
      (yield* syncStore.cancelPendingCreateEffect(entityType, matches))
    if (cancelled) return true
    if ((yield* syncStore.sentCreateIdEffect(entityType, matches)) !== null) {
      const created = { entityId: localId, version: CREATED_VERSION }
      return Boolean(yield* enqueueRemove(syncStore, entityType, created))
    }
    // Its create never reached the queue, so the server has nothing to remove.
    return true
  })
}

/**
 * One upsert at a time: the row has no id to share before its `create` is
 * queued, so two quick writes to a new key would otherwise both find nothing
 * and queue two creates, of which the server ignores the second.
 */
const upsertTurn = Semaphore.makeUnsafe(1)

/**
 * Create-if-absent, update-otherwise — for aggregates whose identity is a
 * real natural key (`matches` over the queued create's own columns) rather
 * than the UI-visible "add"/"edit" distinction: a budget cell
 * `(categoryId, year, month)`. The caller passes the already-synced row it
 * found in the `State` (`existing`: its id and seen version, #624), or
 * `null` when the cell is new — then a still-queued create is merged into,
 * or a fresh one enqueued. (A snapshot is created under its own id since
 * #610; only its later saves come through here, see `wealth-snapshot.ts`.)
 *
 * `updateData` (defaults to `data`) is what's sent as the `update` patch —
 * distinct from `data` for an entity whose identity is a natural key that
 * must never travel in an update, like a budget cell's `(categoryId, year,
 * month)` (`entityUpdateSchemas.budgetEntry` only declares `amount`/
 * `currency`): the caller passes the full create-shaped `data` for the first
 * write and a narrower `updateData` for the edits that follow, also when they
 * fold into a `create` that has not left yet.
 *
 * The `create` carries a client-minted UUID as `data.id` when the caller
 * supplied one, and one is minted here otherwise (ADR 0001) — the local id
 * *is* the row's primary key, so nothing correlates the two afterwards.
 *
 * Returns whether the write was queued.
 */
export function syncUpsertByKey(
  entityType: SyncEntityType,
  existing: { id: string; version: number } | null,
  matches: EntityMatch,
  data: JsonRecord,
  updateData: JsonRecord = data,
  context?: EditContext,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  const syncStore = useSyncStore()
  return Effect.gen(function* () {
    if (existing) {
      const ref = { entityId: existing.id, version: existing.version }
      return Boolean(yield* enqueueUpdate(syncStore, entityType, ref, updateData, context))
    }
    const merged =
      (yield* syncStore.sentCreateIdEffect(entityType, matches)) === null &&
      (yield* syncStore.mergeIntoPendingCreateEffect(entityType, matches, updateData))
    if (merged) return true
    const sentId = yield* syncStore.sentCreateIdEffect(entityType, matches)
    if (sentId !== null) {
      const created = { entityId: sentId, version: CREATED_VERSION }
      return Boolean(yield* enqueueUpdate(syncStore, entityType, created, updateData, context))
    }
    return yield* syncCreate(entityType, newId(), data)
  }).pipe(upsertTurn.withPermit)
}

/**
 * `syncUpsertByKey` for several rows at once, queued all or none; false when not queued. With `onlyIfMissing`, a row
 * another device created first stays as it is.
 */
export function syncUpsertAllByKey(
  entityType: SyncEntityType,
  rows: readonly {
    existing: { id: string; version: number } | null
    data: JsonRecord
    updateData: JsonRecord
  }[],
  onlyIfMissing: boolean,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return useSyncStore()
    .enqueueAllEffect(
      rows.map(({ existing, data, updateData }) =>
        existing
          ? {
              action: 'update',
              entityType,
              entityId: existing.id,
              baseVersion: existing.version,
              patch: updateData,
            }
          : {
              action: 'create',
              entityType,
              data: { id: newId(), ...data },
              ...(onlyIfMissing ? { onlyIfMissing } : {}),
            },
      ),
    )
    .pipe(upsertTurn.withPermit)
}

/**
 * `user_settings` singleton update. There is no entity id to resolve, so the
 * cached row's `version` is the only optimistic-concurrency guard this command
 * carries (audit §6.4); `null` means this device has never seen the row, which
 * the server reads as "create it".
 */
export function syncSettingsUpdate(patch: {
  dashboardLayout?: DashboardLayoutPreference | null
  investmentGrouping?: InvestmentGrouping
  currency?: string
  locale?: string | null
  theme?: string | null
  twrLiquidityAccountIds?: string[]
  onboardingPresented?: boolean
  onboardingDismissed?: boolean
  onboardingCompleted?: boolean
  onboardingStep?: number
  tourDesktopSeen?: boolean
  tourMobileSeen?: boolean
  stockeventsEnabled?: boolean
  stockeventsTradesToCash?: boolean
  stockeventsCashMappings?: Array<{ accountId: string | null; watchlistId: string }>
}): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  const syncStore = useSyncStore()
  return Effect.gen(function* () {
    const baseVersion = yield* syncStore.getSettingsVersionEffect()
    const entry = yield* syncStore.enqueueCommandEffect({
      action: 'settingsUpdate',
      ...(baseVersion === null ? {} : { baseVersion }),
      patch,
    })
    return entry !== null
  })
}
