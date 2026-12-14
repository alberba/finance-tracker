/**
 * Plantilla de movimiento → Comando: the one module that turns a movement
 * template into the data a Comando carries, for every form a template takes
 * — a live movimiento (`Transaction`), a `RecurringRule` or a
 * `PendingMovement`, plus the patch that confirms a pending movement.
 *
 * What lives here, once, instead of once per form:
 * - Reference settling decisions: which unresolved references make the
 *   command wait (`null` result) and which degrade (ADR-0012 destination,
 *   category fallback). The lookups themselves come through the injected
 *   `MovementTemplateResolver` seam — the sync store in production, a fake
 *   in tests — because a just-created account/category can still be in
 *   flight in the Cola de comandos.
 * - The destination rule (ADR-0012): a saving carries its cash destination
 *   (required), an investment carries its investment account when it has
 *   one (present but unresolved waits; absent sends `null`), every other
 *   type sends `null` so a stale destination is cleared.
 * - The Operación per entity schema (ADR-0002): nested inside the movement
 *   command — complete only, omitted when incomplete so the stored one is
 *   preserved, `null` when leaving investment — but flat fields on rule
 *   and pending commands, whose schemas declare them that way.
 * - The mes contable each form sends: the movement's own month when it
 *   differs from its date, the pending's distinct accounting month, none
 *   on a rule (a rule has no month).
 * - `movementFingerprint`: a pure function of the template that must agree
 *   with what the conversion emits, so it lives here beside it. The
 *   generation guard and the atomic publication stay in
 *   `movement-publication.ts`: persistence, not conversion.
 *
 * Every builder returns `null` for the single "wait" outcome — a required
 * reference cannot be resolved yet — and callers translate that into their
 * own waiting state. Preserved divergences (documented in the interface, per
 * form): the movement form never waits on its category (the resolver falls
 * back to the raw id), while rule/pending/confirmation forms do wait on a
 * null category; only the movement form carries `instrumentId` in its
 * nested Operación (rules and pendings carry symbol only); a movement with
 * `remoteOperation` converts to just `{declared, description}`.
 */

import { distinctAccountingMonth, type ResolvedPendingEdit } from '../../domain/recurring/pending'
import { monthFromISO } from '../../scripts/utils'
import type {
  PendingMovement,
  RecurringRule,
  Transaction,
  TransactionType,
} from '../../scripts/types'
import type { SyncEntityType } from '../server/sync/command-schemas'
import { resolveEntityId } from './command-mapping'
import { settledId } from './entity-write'
import type { OutboxCommandInput } from './outbox'
import { useSyncStore } from '../../stores/sync'

/**
 * How a template's not-yet-server-side references resolve to the ids the
 * server knows. Two adapters justify this seam: the sync store (cached
 * rows + queued creates + in-flight creates) in production, and a plain
 * fake in tests, so the conversion matrix is testable without mounting
 * stores.
 */
export interface MovementTemplateResolver {
  /** Server id for an account id, or `null` while it cannot be known yet. */
  resolveAccountId(id: string | null): Promise<string | null>
  /**
   * Server id for a category id. Falls back to the raw id when no create is
   * in flight (already synced or never published), so this only returns
   * `null` for a null/empty input.
   */
  resolveCategoryId(id: string | null): Promise<string | null>
  /** Queued-create or cached-row id for a foreign key, `null` if unresolved. */
  resolveEntityId(entityType: SyncEntityType, localId: string): Promise<string | null>
  /** A confirmed row's ref (id + version), for addressing an update patch. */
  confirmedRef(
    entityType: SyncEntityType,
    localId: string,
  ): Promise<{ entityId: string; version: number } | null>
  /** Catalog instrument id for a configured user instrument, `null` if unknown. */
  instrumentId(localId: string): Promise<string | null>
}

/** The production adapter: every lookup against the live sync store. */
export const liveMovementTemplateResolver: MovementTemplateResolver = {
  resolveAccountId: (id) => settledId('account', id),
  // The movement form never waits on its category (see the module header):
  // unresolved, the category travels by its own id, as it always has.
  resolveCategoryId: async (id) => (await settledId('category', id)) ?? id,
  resolveEntityId: (entityType, localId) => resolveEntityId(entityType, localId),
  confirmedRef: (entityType, localId) => useSyncStore().getEntityRef(entityType, localId),
  instrumentId: (localId) => useSyncStore().getInstrumentId(localId),
}

/**
 * The template's destination as a server id: `null` when the template
 * carries none (a saving is then meaningless and the caller waits; an
 * investment or any other type sends the `null`), and `undefined` when a
 * destination is present but cannot be resolved yet — the caller waits
 * instead of dropping it (ADR-0012).
 */
async function resolveDestination(
  template: { type: TransactionType; destinationAccountId?: string },
  resolver: MovementTemplateResolver,
): Promise<string | null | undefined> {
  if (template.type !== 'saving' && template.type !== 'investment') return null
  if (!template.destinationAccountId) return template.type === 'saving' ? undefined : null
  return (await resolver.resolveAccountId(template.destinationAccountId)) ?? undefined
}

/**
 * The Operación of a rule/pending template, flattened as those entities'
 * command schemas declare it: every field present, `null` when the
 * template does not carry it, whatever the type.
 */
function operationFields(template: {
  symbol?: string
  side?: Transaction['side']
  units?: number
  unitPrice?: number
  fee?: number
  time?: string
}): Record<string, unknown> {
  return {
    symbol: template.symbol ?? null,
    side: template.side ?? null,
    units: template.units ?? null,
    unitPrice: template.unitPrice ?? null,
    fee: template.fee ?? null,
    time: template.time ?? null,
  }
}

/**
 * The movement command's nested Operación (ADR-0002): `null` outside
 * investment (which clears a stored one when the type leaves investment),
 * `undefined` when the operation is incomplete — the key is then omitted
 * so the stored operation is preserved — and the nested object only when
 * side, units and unit price are all explicitly there. `instrumentId`
 * joins it only when the movement carries one and it resolves.
 */
async function nestedOperation(movement: Transaction, resolver: MovementTemplateResolver) {
  if (movement.type !== 'investment') return null
  if (
    (movement.side !== 'buy' && movement.side !== 'sell') ||
    typeof movement.units !== 'number' ||
    !Number.isFinite(movement.units) ||
    typeof movement.unitPrice !== 'number' ||
    !Number.isFinite(movement.unitPrice)
  )
    return undefined
  const instrumentId = movement.instrumentId
    ? await resolver.instrumentId(movement.instrumentId)
    : null
  return {
    symbol: movement.symbol ?? null,
    ...(instrumentId ? { instrumentId } : {}),
    side: movement.side,
    units: movement.units,
    unitPrice: movement.unitPrice,
    fee: Number(movement.fee) || 0,
  }
}

/** Builds the command payload for one movement from its current state. */
export async function buildMovementCommandData(
  movement: Transaction,
  currency: string,
  resolver: MovementTemplateResolver = liveMovementTemplateResolver,
): Promise<Record<string, unknown> | null> {
  if (movement.remoteOperation) {
    return { declared: Boolean(movement.declared), description: movement.description }
  }
  const accountId = await resolver.resolveAccountId(movement.accountId)
  if (!accountId) return null
  const destinationAccountId = await resolveDestination(movement, resolver)
  if (destinationAccountId === undefined) return null
  // The movement already carries its category's own id (#607); resolveCategoryId
  // waits for a just-created category's own create to land in the queue first,
  // so the two commands reach the server in order. Unlike the other forms, a
  // movement never waits on its category here: the resolver's raw-id fallback
  // is the answer when no create is in flight.
  const categoryId = await resolver.resolveCategoryId(movement.categoryId)
  const operation = await nestedOperation(movement, resolver)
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

/** Builds the recurring-rule command payload from a rule template. */
export async function buildRecurringRuleCommandData(
  rule: RecurringRule,
  currency: string,
  resolver: MovementTemplateResolver = liveMovementTemplateResolver,
): Promise<Record<string, unknown> | null> {
  const accountId = await resolver.resolveAccountId(rule.accountId)
  if (!accountId) return null
  const destinationAccountId = await resolveDestination(rule, resolver)
  if (destinationAccountId === undefined) return null
  const categoryId = await resolver.resolveCategoryId(rule.categoryId)
  if (!categoryId) return null
  return {
    name: rule.description,
    type: rule.type,
    accountId,
    destinationAccountId,
    categoryId,
    amount: rule.amount,
    currency,
    frequency: rule.frequency,
    interval: rule.interval,
    startDate: rule.startDate,
    endDate: rule.endDate,
    lastExecutionDate: rule.lastExecutionDate,
    nextRunDate: rule.nextOccurrenceDate,
    ...operationFields(rule),
    status: rule.active ? 'active' : 'paused',
  }
}

/** Builds the pending-movement command payload from a pending template. */
export async function buildPendingMovementCommandData(
  pending: PendingMovement,
  currency: string,
  recurringRuleId: string,
  resolver: MovementTemplateResolver = liveMovementTemplateResolver,
): Promise<Record<string, unknown> | null> {
  const accountId = await resolver.resolveAccountId(pending.accountId)
  if (!accountId) return null
  const destinationAccountId = await resolveDestination(pending, resolver)
  if (destinationAccountId === undefined) return null
  const categoryId = await resolver.resolveCategoryId(pending.categoryId)
  if (!categoryId) return null
  const transactionId = pending.transactionId
    ? await resolver.resolveEntityId('transaction', pending.transactionId)
    : null
  if (pending.transactionId && !transactionId) return null
  return {
    recurringRuleId,
    accountId,
    destinationAccountId,
    categoryId,
    amount: pending.amount,
    currency,
    dueDate: pending.occurrenceDate,
    accountingMonth:
      pending.accountingMonth !== undefined
        ? (distinctAccountingMonth(pending.occurrenceDate, pending.accountingMonth) ?? null)
        : null,
    type: pending.type,
    description: pending.description,
    ...operationFields(pending),
    transactionId,
    status: pending.status,
  }
}

/**
 * The decision a pending confirmation was accepted with: the resolved
 * fields, the pending row and rule it belongs to, and the movement it
 * creates. The confirmation command is an update patch on the pending row;
 * the movement command itself goes through `buildMovementCommandData`.
 */
export interface PendingConfirmationTemplate {
  pendingId: string
  ruleId: string
  resolved: ResolvedPendingEdit
  transactionId: string
}

/**
 * Builds the pending-update patch that confirms a pending movement. Without
 * a confirmed (or at least queued) pending row there is nothing the update
 * can address yet, so the confirmation waits instead of inventing a link.
 */
export async function buildPendingConfirmationCommand(
  template: PendingConfirmationTemplate,
  currency: string,
  resolver: MovementTemplateResolver = liveMovementTemplateResolver,
): Promise<OutboxCommandInput | null> {
  const { resolved } = template
  const ref = await resolver.confirmedRef('pendingMovement', template.pendingId)
  if (!ref) return null
  const recurringRuleId = await resolver.resolveEntityId('recurringRule', template.ruleId)
  if (!recurringRuleId) return null
  const accountId = await resolver.resolveAccountId(resolved.accountId)
  if (!accountId) return null
  const destinationAccountId = await resolveDestination(resolved, resolver)
  if (destinationAccountId === undefined) return null
  const categoryId = await resolver.resolveCategoryId(resolved.categoryId)
  if (!categoryId) return null
  const transactionId = await resolver.resolveEntityId('transaction', template.transactionId)
  if (!transactionId) return null
  return {
    action: 'update',
    entityType: 'pendingMovement',
    entityId: ref.entityId,
    baseVersion: ref.version,
    patch: {
      recurringRuleId,
      accountId,
      destinationAccountId,
      categoryId,
      amount: resolved.amount,
      currency,
      dueDate: resolved.occurrenceDate,
      accountingMonth: resolved.accountingMonth ?? null,
      type: resolved.type,
      description: resolved.description,
      ...operationFields(resolved),
      transactionId,
      status: 'confirmed',
    },
  }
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
