import type { Subscription } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import { awaitQueuedCreate, syncCreate, syncRemove, syncUpdate } from './command-mapping'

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
 * of reporting a save that never happened.
 */

async function subscriptionData(
  subscription: Subscription,
): Promise<Record<string, unknown> | null> {
  const accountId = subscription.accountId
  if (!accountId) return null
  await awaitQueuedCreate('account', accountId)
  if (subscription.categoryId) await awaitQueuedCreate('category', subscription.categoryId)
  return {
    name: subscription.name,
    categoryId: subscription.categoryId,
    accountId,
    amount: subscription.amount,
    currency: useFinancialStateStore().currency,
    startDate: subscription.startDate,
    nextChargeDate: subscription.nextChargeDate,
    frequency: subscription.frequency,
    isActive: subscription.active,
  }
}

/** Publishes the creation of the subscription with this id, already in the live state. */
export async function publishSubscriptionCreate(id: string): Promise<boolean> {
  const subscription = liveSubscription(id)
  if (!subscription) return false
  const data = await subscriptionData(subscription)
  if (!data || !liveSubscription(id)) return false
  return (await syncCreate('subscription', id, data)) !== false
}

/** Publishes the live state of the subscription with this id as an edit. */
export async function publishSubscriptionUpdate(id: string): Promise<boolean> {
  const subscription = liveSubscription(id)
  if (!subscription) return false
  const version = subscription.version
  const data = await subscriptionData(subscription)
  if (!data || !liveSubscription(id)) return false
  return (await syncUpdate('subscription', id, data, version)) !== false
}

/**
 * Publishes the removal of the subscription with this id. `version` is the
 * one the caller saw before removing it from the State (#624).
 */
export async function publishSubscriptionRemove(id: string, version?: number): Promise<boolean> {
  return (await syncRemove('subscription', id, version)) !== false
}

function liveSubscription(id: string): Subscription | null {
  return (
    useFinancialStateStore().subscriptions.find((subscription) => subscription.id === id) ?? null
  )
}
