import Decimal from 'decimal.js'

import type { PendingMovement, Transaction } from '../../scripts/types'
import { isProviderGoverned } from '../transactions/provenance'
import { isoDayNumber } from './dates'
import { mayFulfilOccurrence } from './matcher'
import { DEFAULT_RECONCILIATION_POLICY, type ReconciliationPolicy } from './policy'
import { LINK_REASON, type RecurringOccurrenceCandidate } from './types'

/** What a recurring trade is about to be confirmed with; without units, only its plan is known. */
export interface TypedPurchase {
  units: number
  unitPrice: number
  fee: number
}

/**
 * Whether an imported Movement is still free to fulfil an occurrence: one the person set apart
 * from its occurrence, or linked to what they had written, is not.
 */
export function isUnclaimedImport(link: {
  reason?: string | null
  confidence?: string | null
}): boolean {
  return link.reason === LINK_REASON.imported && link.confidence !== 'explicit'
}

/**
 * The Movements a provider already brought for an open recurring trade, or null. The match is the
 * one of the sync (`mayFulfilOccurrence`), and the figures have to fit: here the person is asked,
 * and an extra purchase of that week is not worth a question. The trade may have been executed in
 * parts: of one instant, of one day or of the whole window, always complete.
 */
export function importedPurchase(
  movements: readonly Transaction[],
  pendings: readonly PendingMovement[],
  pending: PendingMovement,
  typed: TypedPurchase,
  currency: string,
  policy: ReconciliationPolicy = DEFAULT_RECONCILIATION_POLICY,
): Transaction[] | null {
  const due = isoDayNumber(pending.occurrenceDate)
  const distance = ({ date }: Transaction) => Math.abs(isoDayNumber(date) - due)
  const near = movements.filter(
    (movement) =>
      isProviderGoverned(movement) &&
      movement.provenance?.compatibility === 'compatible' &&
      !movement.provenance.recurring &&
      isUnclaimedImport(movement.provenance) &&
      distance(movement) <= policy.occurrenceWindowDays,
  )
  if (!near.length) return null
  const occurrences = occurrencesOfRule(movements, pendings, pending)
  const candidates = near
    .filter((movement) =>
      mayFulfilOccurrence(
        {
          accountId: movement.accountId,
          side: movement.side ?? null,
          instrumentId: movement.instrumentId ?? null,
          symbol: movement.symbol ?? null,
          date: movement.date,
        },
        pending.id,
        occurrences,
        policy,
      ),
    )
    .toSorted(
      (left, right) =>
        distance(left) - distance(right) ||
        left.date.localeCompare(right.date) ||
        (left.time ?? '').localeCompare(right.time ?? '') ||
        left.id.localeCompare(right.id),
    )
  const sets = [
    ...candidates.map((movement) => [movement]),
    ...Map.groupBy(candidates, ({ date, time }) => `${date} ${time ?? ''}`).values(),
    ...Map.groupBy(candidates, ({ date }) => date).values(),
    candidates,
  ]
  return sets.find((parts) => fits(parts, pending, typed, currency, policy)) ?? null
}

/** The calendar of the rule, as its neighbours bound the window of the occurrence. */
function occurrencesOfRule(
  movements: readonly Transaction[],
  pendings: readonly PendingMovement[],
  pending: PendingMovement,
): RecurringOccurrenceCandidate[] {
  const rule = pendings.filter(({ ruleId }) => ruleId === pending.ruleId)
  const ids = new Set(rule.map(({ transactionId }) => transactionId))
  const fulfilled = new Map(
    movements.filter(({ id }) => ids.has(id)).map((movement) => [movement.id, movement]),
  )
  return rule.map((row) => {
    // As the server: one confirmed by hand counts on the day it was paid.
    const movement = fulfilled.get(row.transactionId ?? '')
    return {
      id: row.id,
      ruleId: row.ruleId,
      dueDate: movement && !isProviderGoverned(movement) ? movement.date : row.occurrenceDate,
      accountId: row.accountId,
      type: row.type,
      instrumentId: row.instrumentId ?? null,
      symbol: null,
      side: row.side ?? null,
      status: row.status,
      transactionId: row.transactionId ?? null,
      description: row.description,
      amount: row.amount,
    }
  })
}

const total = (values: readonly number[]) =>
  values.reduce((sum, value) => sum.plus(value), new Decimal(0))

function fits(
  parts: readonly Transaction[],
  pending: PendingMovement,
  typed: TypedPurchase,
  currency: string,
  policy: ReconciliationPolicy,
): boolean {
  if (!parts.length) return false
  const units = total(parts.map((part) => part.units ?? 0))
  const close = (value: Decimal, target: Decimal.Value, tolerance: Decimal.Value) =>
    value.minus(target).abs().lte(tolerance)
  if (typed.units > 0 && close(units, typed.units, units.times(policy.typedUnitsTolerance)))
    return true
  if (parts.some((part) => (part.movementCurrency ?? currency) !== currency)) return false
  // Each part is rounded to the cent on its own.
  const tolerance = new Decimal(policy.manualAmountTolerance).times(parts.length)
  const paid = total(parts.map(({ amount }) => Math.abs(amount)))
  const fees = total(parts.map(({ fee }) => fee ?? 0))
  // A plan may say what leaves the account or what is invested, and who types may leave the fee out.
  const gross = pending.side === 'sell' ? paid.plus(fees) : paid.minus(fees)
  const spent = new Decimal(typed.units).times(typed.unitPrice)
  const targets = [
    Math.abs(pending.amount),
    ...(spent.gt(0)
      ? [spent, pending.side === 'sell' ? spent.minus(typed.fee) : spent.plus(typed.fee)]
      : []),
  ]
  return targets.some((target) => close(paid, target, tolerance) || close(gross, target, tolerance))
}
