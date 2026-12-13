import type { Transaction } from '../../scripts/types'
import { monthFromISO } from '../../scripts/utils'
import {
  findInstrumentByIdentity,
  inferInstrumentType,
  marketKeyFor,
  normalizeSymbol,
} from '../../domain/investment/symbol-matching'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useSyncStore } from '../../stores/sync'
import { linkTargetFor } from './link-targets'
import { settledCategoryId } from './category-write'
import { settledAccountId } from './account-write'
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
  const data = await buildMovementData(live, useFinancialStateStore().currency)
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

/** Builds the command payload for one movement from its current state. */
export async function buildMovementData(
  movement: Transaction,
  currency: string,
): Promise<Record<string, unknown> | null> {
  if (movement.remoteOperation) {
    return { declared: Boolean(movement.declared), description: movement.description }
  }
  const accountId = await settledAccountId(movement.accountId)
  if (!accountId) return null
  // A saving is meaningless without a resolvable destination: skip until it resolves.
  // An investment's account is its destination, mandatory (#622): unresolved or
  // absent, the operation waits too.
  const destinationAccountId =
    (movement.type === 'saving' || movement.type === 'investment') && movement.destinationAccountId
      ? await settledAccountId(movement.destinationAccountId)
      : null
  if (movement.type === 'saving' && !destinationAccountId) return null
  if (movement.type === 'investment' && !destinationAccountId) return null
  // The movement already carries its category's own id (#607); wait for a
  // just-created category's own create to land in the queue first, so the
  // two commands reach the server in order.
  const categoryId = await settledCategoryId(movement.categoryId)
  const operation = await buildOperation(movement, movement.movementCurrency || currency)
  return {
    accountId,
    // Explicit null clears the destination when a saving becomes another type.
    destinationAccountId,
    categoryId,
    type: movement.type,
    date: movement.date,
    description: movement.description,
    amount: movement.amount,
    currency: movement.movementCurrency || currency,
    time: movement.time ?? null,
    declared: Boolean(movement.declared),
    // Only a month other than the date's is stored; otherwise it follows the date.
    accountingMonth: movement.month === monthFromISO(movement.date) ? null : movement.month,
    // ADR 0002: the operation travels nested inside the movement command —
    // amount and operation are written together or not at all. The client
    // State keeps it flattened (see docs/architecture/sync.md).
    ...(operation === undefined ? {} : { operation }),
  }
}

async function buildOperation(movement: Transaction, currency: string) {
  if (movement.type !== 'investment') return null
  // Omission preserves the stored operation. Null is reserved for leaving investment.
  if (
    (movement.side !== 'buy' && movement.side !== 'sell' && movement.side !== 'opening') ||
    typeof movement.units !== 'number' ||
    !Number.isFinite(movement.units) ||
    typeof movement.unitPrice !== 'number' ||
    !Number.isFinite(movement.unitPrice)
  )
    return undefined
  const instrumentId = await resolveOperationInstrument(movement, currency)
  if (!instrumentId) return undefined
  return {
    instrumentId,
    side: movement.side,
    units: movement.units,
    unitPrice: movement.unitPrice,
    fee: Number(movement.fee) || 0,
  }
}

/**
 * The catalog instrument of an operation (#622): the State's own id when the
 * movement already points at one; otherwise the instrument its typed symbol
 * names — created (catalog + tracking link) when new, queued before the
 * movement command that references it.
 */
async function resolveOperationInstrument(
  movement: Transaction,
  currency: string,
): Promise<string | null> {
  const instruments = useFinancialStateStore().state.instruments
  const known = movement.instrumentId
    ? instruments.find((item) => item.id === movement.instrumentId)
    : undefined
  if (known) {
    // Its tracking link must be queued ahead of this movement (#622).
    const { useMarketStore } = await import('../../stores/market')
    await useMarketStore().persistInstrumentIfNeeded(known)
    return known.id
  }
  if (movement.instrumentId) {
    // An id the local State has not caught up with yet (the instrument link
    // resolved it from the absorbed ficha): trust it when the server cache
    // already tracks that catalog row for this user.
    const ref = await useSyncStore().findEntityRef(
      'userInstrument',
      (row) => row.instrumentId === movement.instrumentId,
    )
    if (ref) return movement.instrumentId
  }
  const symbol = movement.symbol ? normalizeSymbol(movement.symbol) : ''
  if (!symbol) return movement.instrumentId ?? null
  const type = inferInstrumentType(symbol)
  const found = findInstrumentByIdentity(instruments, symbol, undefined, type)
  if (found) return found.id
  const { useMarketStore } = await import('../../stores/market')
  const ensured = await useMarketStore().ensureInstrument({
    symbol,
    market: marketKeyFor('', type),
    type,
    currency,
  })
  return ensured?.id ?? null
}

/**
 * The movement state a publication is built from, as a compact fingerprint.
 * It identifies whether a tab that lost the generation race already sees the
 * other tab's write; it is not a snapshot that could be replayed.
 */
export function movementFingerprint(movement: Transaction): string {
  return JSON.stringify([
    movement.type,
    movement.date,
    movement.month,
    movement.accountId,
    movement.destinationAccountId ?? null,
    movement.categoryId,
    movement.description,
    movement.amount,
    movement.movementCurrency ?? null,
    movement.time ?? null,
    Boolean(movement.declared),
    movement.side ?? null,
    movement.symbol ?? null,
    movement.instrumentId ?? null,
    movement.units ?? null,
    movement.unitPrice ?? null,
    movement.fee ?? null,
  ])
}
