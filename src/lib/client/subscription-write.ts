import type { Subscription } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import { settledAccountId } from './account-write'
import { settledCategoryId } from './category-write'
import { syncCreate, syncRemove, syncUpdate } from './command-mapping'

/**
 * Subscription writes as domain intentions (#612, following the pattern #607
 * fixed for categories and #611 for movements): creating, editing, pausing
 * and deleting a subscription are addressed by the subscription's own id —
 * fixed when the user accepts the change — and each command is rebuilt from
 * the live state in the store, never from a before/after list diff. The
 * account and category travel by their own ids (`settledAccountId` /
 * `settledCategoryId`), waiting for a still-queued create to land first.
 *
 * Returns `false` when a required reference cannot be resolved or the queue
 * leaves the command unapplied, so the caller can show the failure instead
 * of reporting a save that never happened.
 */

async function subscriptionData(
  subscription: Subscription,
): Promise<Record<string, unknown> | null> {
  const accountId = await settledAccountId(subscription.accountId)
  if (!accountId) return null
  return {
    name: subscription.name,
    categoryId: await settledCategoryId(subscription.categoryId),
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
  const data = await subscriptionData(subscription)
  if (!data || !liveSubscription(id)) return false
  return (await syncUpdate('subscription', id, data)) !== false
}

/** Publishes the removal of the subscription with this id. */
export async function publishSubscriptionRemove(id: string): Promise<boolean> {
  return (await syncRemove('subscription', id)) !== false
}

function liveSubscription(id: string): Subscription | null {
  return (
    useFinancialStateStore().subscriptions.find((subscription) => subscription.id === id) ?? null
  )
}
