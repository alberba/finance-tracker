import { Effect } from 'effect'

import type { Transaction } from '../../domain/model'
import { priceCurrencyOf } from '../../domain/investment/operation-exchange'
import { carriesDestination, isTrade } from '../../domain/transactions/movement-types'
import { isProviderGoverned } from '../../domain/transactions/provenance'
import { monthFromISO } from '../dates'
import {
  findInstrumentByIdentity,
  inferInstrumentType,
  marketKeyFor,
  normalizeSymbol,
} from '../../domain/investment/symbol-matching'
import { changedFields } from '../changed-fields'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useSyncStore } from '../../stores/sync'
import { linkTargetFor } from './link-targets'
import { awaitQueuedCreate, type IntentionError } from './command-mapping'
import {
  isCompleteOperation,
  nestOperation,
  type Operation,
  type OperationExchange,
} from '../../domain/transactions/operation'
import type { MovementCommandPlan, MovementPublicationInput } from './movement-publication'
import type { ClientRuntimeServices } from './runtime'
import { nothingToSend } from './unsaved-rows'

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
 *
 * Intentions return effects (#625); the store action that accepted the
 * change runs them. The one bridge left is to the market store's own
 * actions (`ensureInstrument`/`persistInstrumentIfNeeded`), which are
 * themselves store edges: they are awaited through `Effect.promise`
 * rather than reimplemented here.
 */

type MovementEffect<A> = Effect.Effect<A, IntentionError, ClientRuntimeServices>

/** Publishes the creation of the movement with this id, already in the live state. */
export function publishMovementCreate(id: string, known?: Transaction): MovementEffect<boolean> {
  return Effect.gen(function* () {
    return yield* publishSavePublications([
      yield* buildMovementSavePublication(id, 'create', known),
    ])
  })
}

/** Publishes the creation of several movements (e.g. materialized subscription charges). */
export function publishMovementsCreate(
  ids: readonly string[],
  knownById?: ReadonlyMap<string, Transaction>,
): MovementEffect<boolean> {
  return Effect.gen(function* () {
    const publications: (MovementPublicationInput | null)[] = []
    for (const id of ids) {
      publications.push(yield* buildMovementSavePublication(id, 'create', knownById?.get(id)))
    }
    return yield* publishSavePublications(publications)
  })
}

/** Publishes what changed in the movement with this id since `known`. */
export function publishMovementUpdate(id: string, known?: Transaction): MovementEffect<boolean> {
  return publishMovementsUpdate([id], known && new Map([[id, known]]))
}

/**
 * Publishes what changed in several movements (a bulk edit). One deleted meanwhile has nothing
 * left to edit, and its own removal is already on its way; one left as it was sends nothing.
 */
export function publishMovementsUpdate(
  ids: readonly string[],
  knownById?: ReadonlyMap<string, Transaction>,
): MovementEffect<boolean> {
  return Effect.gen(function* () {
    const publications: (MovementPublicationInput | null)[] = []
    let allSaved = true
    for (const id of ids) {
      // Re-read on every step: another command may have edited or deleted the
      // movement while this one was resolving references.
      const publication = yield* buildMovementSavePublication(id, 'update', knownById?.get(id))
      if (!liveMovement(id)) continue
      if (!changesNothing(publication)) publications.push(publication)
      else if (!(yield* nothingToSend(id))) allSaved = false
    }
    return (yield* publishSavePublications(publications)) && allSaved
  })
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
export function publishMovementRemove(removal: MovementRemoval): MovementEffect<boolean> {
  return Effect.gen(function* () {
    return yield* publishSavePublications([buildMovementRemovalPublication(removal)])
  })
}

/** Publishes the removal of several movements (a bulk delete). */
export function publishMovementsRemove(
  removals: readonly MovementRemoval[],
): MovementEffect<boolean> {
  return Effect.gen(function* () {
    return yield* publishSavePublications(removals.map(buildMovementRemovalPublication))
  })
}

function changesNothing(publication: MovementPublicationInput | null): boolean {
  return publication?.plan.action === 'update' && Object.keys(publication.plan.patch).length === 0
}

function publishSavePublications(
  publications: readonly (MovementPublicationInput | null)[],
): MovementEffect<boolean> {
  return Effect.gen(function* () {
    if (publications.some((publication) => publication === null)) return false
    if (publications.length === 0) return true
    const results = yield* useSyncStore().publishMovementCommandsEffect(
      publications as MovementPublicationInput[],
    )
    return results.every((result) => result.outcome !== 'unresolved')
  })
}

/**
 * Builds the publication for one save intention (create or edit) from the
 * movement's current state. A movement that is no longer live when the
 * command is built — deleted while its references were resolving — is
 * published as a removal instead of being recreated from a stale copy;
 * `known` (the movement as the store last saw it) then only feeds the
 * removal record's metadata. An edit carries only what differs from `known`,
 * so whatever another device changed in the rest stays. `null` when a required reference cannot be
 * resolved yet.
 */
export function buildMovementSavePublication(
  id: string,
  mode: 'create' | 'update',
  known?: Transaction,
): MovementEffect<MovementPublicationInput | null> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    const live = liveMovement(id)
    if (!live) {
      return buildMovementRemovalPublication({
        id,
        lastKnown: known ?? fallbackMovement(id),
      })
    }
    // The version the person saw, captured before any await (#624): reference
    // resolution below takes time, and a fresher row landing meanwhile must
    // conflict (and rebase with a notice), not be silently based upon.
    const seenVersion = live.version
    const data = yield* buildMovementData(live, useFinancialStateStore().currency)
    if (data === null) return null
    // The movement may have been deleted while its references resolved: publish
    // the removal instead of resurrecting it from this build.
    if (!liveMovement(id)) {
      return buildMovementRemovalPublication({ id, lastKnown: known ?? live })
    }
    const current = live
    let plan: MovementCommandPlan
    if (mode === 'create') {
      plan = {
        action: 'create',
        data: {
          ...data,
          id: current.id,
          // Only the create says which charge it is; an edit never changes it.
          ...(current.subscriptionId
            ? {
                subscriptionId: current.subscriptionId,
                subscriptionChargeDate: current.subscriptionChargeDate,
              }
            : {}),
        },
      }
    } else {
      // Without a confirmed row (no seen version) the patch folds into the
      // still-queued create inside the publication transaction (or reports
      // unresolved).
      const currency = useFinancialStateStore().currency
      const changes = known && movementChanges(live, known, data, currency)
      plan = {
        action: 'update',
        ...(changes ?? { patch: data }),
        ...(typeof seenVersion === 'number'
          ? { ref: { entityId: current.id, baseVersion: seenVersion } }
          : {}),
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
      ...(linkTarget !== undefined && current.instrumentId !== linkTarget
        ? { unlinked: true }
        : {}),
    }
  })
}

function buildMovementRemovalPublication(removal: MovementRemoval): MovementPublicationInput {
  // `lastKnown` is the copy the caller captured when the person deleted the
  // movement: its version is the seen one (#624).
  const seenVersion = removal.lastKnown.version
  return {
    movementId: removal.id,
    plan: {
      action: 'remove',
      ...(typeof seenVersion === 'number'
        ? { ref: { entityId: removal.id, baseVersion: seenVersion } }
        : {}),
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

/** Everything a movement's command says of it, as the State has it. */
function movementFields(movement: Transaction, currency: string) {
  return {
    accountId: movement.accountId,
    // Explicit null clears the destination when a saving becomes another type.
    destinationAccountId:
      (carriesDestination(movement.type) && movement.destinationAccountId) || null,
    categoryId: movement.categoryId,
    type: movement.type,
    date: movement.date,
    description: movement.description,
    amount: movement.amount,
    currency: movement.movementCurrency || currency,
    time: movement.time ?? null,
    declared: Boolean(movement.declared),
    // Only a month other than the date's is stored; otherwise it follows the date.
    accountingMonth: movement.month === monthFromISO(movement.date) ? null : movement.month,
    // Said once and never taken back.
    ...(movement.notImported ? { notImported: true } : {}),
  }
}

/** The operation as it is, complete or not, to tell whether an edit changed it. */
function heldOperation(movement: Transaction) {
  if (!isTrade(movement.type)) return null
  const { side, units, unitPrice, fee, exchange } = movement
  const instrumentId = movement.instrumentId ?? movement.symbol
  return { instrumentId, side, units, unitPrice, fee, exchange: exchange ?? null }
}

/**
 * The part of `data` that `live` changes from `known`. The type, the accounts and the operation
 * are checked against each other, so they travel together, and the amount and currency of an
 * operation go with it (ADR 0002).
 */
function movementChanges(
  live: Transaction,
  known: Transaction,
  data: Record<string, unknown>,
  currency: string,
) {
  const held = (movement: Transaction) => ({
    ...movementFields(movement, currency),
    operation: heldOperation(movement),
  })
  const together = ['type', 'accountId', 'destinationAccountId', 'operation']
  if (isTrade(live.type) || isTrade(known.type)) together.push('amount', 'currency')
  const { patch, seen } = changedFields(held(live), held(known), [together])
  const sent = (fields: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(fields).filter(([field]) => field in data))
  return {
    patch: Object.fromEntries(Object.keys(sent(patch)).map((field) => [field, data[field]])),
    seen: sent(seen),
  }
}

/** Builds the command payload for one movement from its current state. */
export function buildMovementData(
  movement: Transaction,
  currency: string,
): MovementEffect<Record<string, unknown> | null> {
  return Effect.gen(function* () {
    const fields = movementFields(movement, currency)
    if (isProviderGoverned(movement)) {
      // The provider owns the financial fields; local metadata keeps traveling
      // as a narrow, server-validated update (#664).
      const { categoryId, description, declared, accountingMonth } = fields
      return { categoryId, description, declared, accountingMonth }
    }
    // References are ids (#624): the movement carries its account's, category's
    // and destination's own ids. A referenced create still landing in this
    // tab's queue is awaited (ordering only), so FIFO keeps it ahead; a
    // reference that does not exist server-side is the server's rejection to
    // show, never a reason to skip the command silently.
    const { accountId, destinationAccountId, categoryId } = fields
    if (!accountId) return null
    yield* awaitQueuedCreate('account', accountId)
    // A saving is meaningless without a destination: skip until it has one.
    // An investment's account is its destination, mandatory too (#622).
    if (carriesDestination(movement.type) && !destinationAccountId) return null
    if (destinationAccountId) yield* awaitQueuedCreate('account', destinationAccountId)
    if (categoryId) yield* awaitQueuedCreate('category', categoryId)
    const operation = yield* buildOperation(movement, fields.currency)
    return {
      ...fields,
      // ADR 0002: the operation travels nested inside the movement command —
      // amount and operation are written together or not at all. The client
      // State keeps it flattened (see docs/architecture/sync.md).
      ...(operation === undefined ? {} : { operation }),
    }
  })
}

type MovementOperation = Omit<Operation, 'exchange'> & { exchange: OperationExchange | null }

function buildOperation(
  movement: Transaction,
  currency: string,
): MovementEffect<MovementOperation | null | undefined> {
  return Effect.gen(function* () {
    if (!isTrade(movement.type)) return null
    // Omission preserves the stored operation. Null is reserved for leaving investment.
    // Completeness is checked before resolving the instrument, so an
    // incomplete operation never creates one (#623, Operation module).
    if (!isCompleteOperation(movement)) return undefined
    const instrumentId = yield* resolveOperationInstrument(
      movement,
      priceCurrencyOf(movement, currency),
    )
    if (!instrumentId) return undefined
    const nested = nestOperation({
      instrumentId,
      side: movement.side,
      units: movement.units,
      unitPrice: movement.unitPrice,
      fee: movement.fee,
    })
    // Said even when there is none: leaving it out does not remove a stored one.
    return nested && { ...nested, exchange: movement.exchange ?? null }
  })
}

/**
 * The catalog instrument of an operation (#622): the State's own id when the
 * movement already points at one; otherwise the instrument its typed symbol
 * names — created (catalog + tracking link) when new, queued before the
 * movement command that references it.
 */
function resolveOperationInstrument(
  movement: Transaction,
  currency: string,
): MovementEffect<string | null> {
  return Effect.gen(function* () {
    const instruments = useFinancialStateStore().state.instruments
    const known = movement.instrumentId
      ? instruments.find((item) => item.id === movement.instrumentId)
      : undefined
    if (known) {
      // Its tracking link must be queued ahead of this movement (#622).
      yield* Effect.promise(async () => {
        const { useMarketStore } = await import('../../stores/market')
        await useMarketStore().persistInstrumentIfNeeded(known)
      })
      return known.id
    }
    if (movement.instrumentId) {
      // An id the local State has not caught up with yet (the instrument link
      // resolved it from the absorbed ficha): a reference is an id (#624) —
      // the tracking link that publishes it is queued ahead by the link's own
      // configuration step, and the server validates the catalog row.
      return movement.instrumentId
    }
    const symbol = movement.symbol ? normalizeSymbol(movement.symbol) : ''
    if (!symbol) return movement.instrumentId ?? null
    const type = inferInstrumentType(symbol)
    const found = findInstrumentByIdentity(instruments, symbol, undefined, type)
    if (found) return found.id
    return yield* Effect.promise(async () => {
      const { useMarketStore } = await import('../../stores/market')
      const ensured = await useMarketStore().ensureInstrument({
        symbol,
        market: marketKeyFor('', type),
        type,
        currency,
      })
      return ensured?.id ?? null
    })
  })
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
    movement.exchange ?? null,
    ...(movement.notImported ? [true] : []),
  ])
}
