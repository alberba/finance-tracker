import type { Transaction } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useSyncStore } from '../../stores/sync'
import { linkTargetFor } from './link-targets'
import { buildMovementCommandData, movementFingerprint } from './movement-template'
import type { MovementCommandPlan, MovementPublicationInput } from './movement-publication'

/**
 * Movement writes as domain intentions (#611, following the pattern #607
 * fixed for categories): creating, editing, bulk-editing, deleting and
 * restoring a movement are addressed by the movement's own id — fixed when
 * the user accepts the change — and each command is rebuilt from the live
 * state in the store at publication time, never from a before/after list
 * diff. The command, its per-movement generation and its fingerprint are
 * still written atomically in one IndexedDB transaction by
 * `movement-publication.ts`: that persisted generation is what stops a late
 * durable continuation (instrument link, recurring confirmation) or a second
 * tab from overwriting an edit or resurrecting a deletion with a stale
 * snapshot (ADR 0003's rebase remains the server-side safety net).
 *
 * All movement writers (Movimientos, Inversión, recurring confirmations and
 * the instrument link) build their command here, so none can bypass the
 * discipline by holding a stale snapshot. Returns `false` when a required
 * reference cannot be resolved or the queue leaves a command unresolved:
 * the movement stays local-only until a later write resolves it.
 */

/** Publishes the creation of the movement with this id, already in the live state. */
export async function publishMovementCreate(id: string, known?: Transaction): Promise<boolean> {
  return publishSavePublications([await buildMovementSavePublication(id, 'create', known)])
}

/** Publishes the creation of several movements (e.g. materialized subscription charges). */
export async function publishMovementsCreate(
  ids: readonly string[],
  knownById?: ReadonlyMap<string, Transaction>,
): Promise<boolean> {
  const publications: (MovementPublicationInput | null)[] = []
  for (const id of ids) {
    publications.push(await buildMovementSavePublication(id, 'create', knownById?.get(id)))
  }
  return publishSavePublications(publications)
}

/** Publishes the live state of the movement with this id as an edit. */
export async function publishMovementUpdate(id: string, known?: Transaction): Promise<boolean> {
  return publishSavePublications([await buildMovementSavePublication(id, 'update', known)])
}

/** Publishes the live state of several movements as edits (a bulk edit). */
export async function publishMovementsUpdate(
  ids: readonly string[],
  knownById?: ReadonlyMap<string, Transaction>,
): Promise<boolean> {
  const publications: (MovementPublicationInput | null)[] = []
  for (const id of ids) {
    // Re-read on every step: another command may have edited or deleted the
    // movement while this one was resolving references.
    publications.push(await buildMovementSavePublication(id, 'update', knownById?.get(id)))
  }
  return publishSavePublications(publications)
}

/** One movement to remove, with the last known copy for the generation record. */
export interface MovementRemoval {
  id: string
  lastKnown: Transaction
}

/**
 * Publishes the removal of the movement with this id. `lastKnown` only feeds
 * the generation record's type/instrument metadata; the command itself is
 * addressed by the id alone.
 */
export async function publishMovementRemove(removal: MovementRemoval): Promise<boolean> {
  return publishSavePublications([await buildMovementRemovalPublication(removal)])
}

/** Publishes the removal of several movements (a bulk delete). */
export async function publishMovementsRemove(
  removals: readonly MovementRemoval[],
): Promise<boolean> {
  const publications: MovementPublicationInput[] = []
  for (const removal of removals) {
    publications.push(await buildMovementRemovalPublication(removal))
  }
  return publishSavePublications(publications)
}

async function publishSavePublications(
  publications: readonly (MovementPublicationInput | null)[],
): Promise<boolean> {
  if (publications.some((publication) => publication === null)) return false
  if (publications.length === 0) return true
  const results = await useSyncStore().publishMovementCommands(
    publications as MovementPublicationInput[],
  )
  return results.every((result) => result.outcome !== 'unresolved')
}

/**
 * Builds the publication for one save intention (create or edit) from the
 * movement's current state. A movement that is no longer live when the
 * command is built — deleted while its references were resolving — is
 * published as a removal instead of being recreated from a stale copy;
 * `known` (the movement as the store last saw it) then only feeds the
 * removal record's metadata. `null` when a required reference cannot be
 * resolved yet.
 */
export async function buildMovementSavePublication(
  id: string,
  mode: 'create' | 'update',
  known?: Transaction,
): Promise<MovementPublicationInput | null> {
  const syncStore = useSyncStore()
  const live = liveMovement(id)
  if (!live) {
    return buildMovementRemovalPublication({ id, lastKnown: known ?? fallbackMovement(id) })
  }
  const data = await buildMovementCommandData(live, useFinancialStateStore().currency)
  if (data === null) return null
  // The movement may have been deleted while its references resolved: publish
  // the removal instead of resurrecting it from this build.
  if (!liveMovement(id)) {
    return buildMovementRemovalPublication({ id, lastKnown: known ?? live })
  }
  const current = live
  let plan: MovementCommandPlan
  if (mode === 'create') {
    plan = { action: 'create', data: { ...data, id: current.id } }
  } else {
    const ref = await syncStore.getEntityRef('transaction', current.id)
    // Without a confirmed row the patch folds into the still-queued create
    // inside the publication transaction (or reports unresolved).
    plan = {
      action: 'update',
      patch: data,
      ...(ref ? { ref: { entityId: ref.entityId, baseVersion: ref.version } } : {}),
    }
  }
  const linkTarget = linkTargetFor(syncStore.userId ?? '', current.id)
  return {
    movementId: current.id,
    plan,
    origin: 'movement',
    type: current.type,
    instrumentId: current.instrumentId ?? null,
    fingerprint: movementFingerprint(current),
    // A link set this movement to its instrument; publishing it without
    // that instrument now is the user's later explicit unlink.
    ...(linkTarget !== undefined && current.instrumentId !== linkTarget ? { unlinked: true } : {}),
  }
}

async function buildMovementRemovalPublication(
  removal: MovementRemoval,
): Promise<MovementPublicationInput> {
  const syncStore = useSyncStore()
  const ref = await syncStore.getEntityRef('transaction', removal.id)
  return {
    movementId: removal.id,
    plan: {
      action: 'remove',
      ...(ref ? { ref: { entityId: ref.entityId, baseVersion: ref.version } } : {}),
    },
    origin: 'movement',
    type: removal.lastKnown.type,
    instrumentId: removal.lastKnown.instrumentId ?? null,
    fingerprint: '',
  }
}

function liveMovement(id: string): Transaction | undefined {
  return useFinancialStateStore().transactions.find((movement) => movement.id === id)
}

/**
 * Metadata-only stand-in for a movement that vanished before its save
 * intention could be built and the caller kept no copy: the removal record
 * still needs a type. The stores always pass the movement they acted on.
 */
function fallbackMovement(id: string): Transaction {
  return {
    id,
    date: '',
    month: 1,
    type: 'expense',
    accountId: '',
    categoryId: null,
    description: '',
    amount: 0,
  }
}

