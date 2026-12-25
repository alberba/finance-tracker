import { Effect } from 'effect'

import type { Subscription } from '../../scripts/types'
import { changedFields } from '../changed-fields'
import { useFinancialStateStore } from '../../stores/financial-state'
import {
  awaitQueuedCreate,
  syncChanges,
  syncCreate,
  syncRemove,
  type IntentionError,
} from './command-mapping'
import type { ClientRuntimeServices } from './runtime'

/**
 * Subscription writes as domain intentions (#612, following the pattern #607
 * fixed for categories and #611 for movements): creating, editing, pausing
 * and deleting a subscription are addressed by the subscription's own id —
 * fixed when the user accepts the change — and each command is rebuilt from
 * the live state in the store, never from a before/after list diff. The
 * account and category travel by their own ids (#624); a referenced create
 * still landing in this tab's queue is awaited so FIFO keeps the order.
 *
 * Returns `false` when a required reference cannot be resolved or the queue
 * leaves the command unapplied, so the caller can show the failure instead
 * of reporting a save that never happened. A row deleted before its turn
 * leaves nothing to save: its own removal follows. A typed queueing failure fails
 * the effect instead (#625); the store action running it shows it and
 * reads the failure back as `false`.
 */

function subscriptionFields(subscription: Subscription): Record<string, unknown> {
  return {
    name: subscription.name,
    categoryId: subscription.categoryId,
    accountId: subscription.accountId,
    amount: subscription.amount,
    currency: useFinancialStateStore().currency,
    startDate: subscription.startDate,
    nextChargeDate: subscription.nextChargeDate,
    frequency: subscription.frequency,
    isActive: subscription.active,
  }
}

function subscriptionData(
  subscription: Subscription,
): Effect.Effect<Record<string, unknown> | null, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const accountId = subscription.accountId
    if (!accountId) return null
    yield* awaitQueuedCreate('account', accountId)
    if (subscription.categoryId) yield* awaitQueuedCreate('category', subscription.categoryId)
    return subscriptionFields(subscription)
  })
}

/** Publishes the creation of the subscription with this id, already in the live state. */
export function publishSubscriptionCreate(
  id: string,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const subscription = liveSubscription(id)
    if (!subscription) return true
    const data = yield* subscriptionData(subscription)
    if (!liveSubscription(id)) return true
    if (!data) return false
    return (yield* syncCreate('subscription', id, data)) !== false
  })
}

/** The next charge follows from the other two. */
const SCHEDULE = ['frequency', 'startDate', 'nextChargeDate']

/**
 * Publishes what changed in the subscription since `known`. The person's edit sends the schedule as
 * a whole. The app's own (`automatic`) only moves the dates on, and gives way to any other change:
 * once the other's has arrived they are worked out again
 * (`DroppedAdvance`), and for that the schedule it started from goes along.
 */
export function publishSubscriptionUpdate(
  known: Subscription,
  { automatic = false } = {},
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const { id } = known
    const subscription = liveSubscription(id)
    if (!subscription) return true
    const version = subscription.version
    const data = yield* subscriptionData(subscription)
    if (!liveSubscription(id)) return true
    if (!data) return false
    const before = subscriptionFields(known)
    const changes = changedFields(data, before, automatic ? [] : [SCHEDULE])
    return yield* syncChanges(
      'subscription',
      id,
      automatic ? { ...changes, seen: before, automatic } : changes,
      version,
    )
  })
}

/**
 * Publishes the removal of the subscription with this id. `version` is the
 * one the caller saw before removing it from the State (#624).
 */
export function publishSubscriptionRemove(
  id: string,
  version?: number,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    return (yield* syncRemove('subscription', id, version)) !== false
  })
}

function liveSubscription(id: string): Subscription | null {
  return (
    useFinancialStateStore().subscriptions.find((subscription) => subscription.id === id) ?? null
  )
}
