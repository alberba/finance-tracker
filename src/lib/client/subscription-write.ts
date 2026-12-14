import type { Subscription } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import {
  publishEntityCreate,
  publishEntityRemove,
  publishEntityUpdate,
  settledId,
  type EntityWriteAdapter,
} from './entity-write'

/**
 * Subscription writes as domain intentions (#612, following the pattern #607
 * fixed for categories and #611 for movements): creating, editing, pausing
 * and deleting a subscription are addressed by the subscription's own id —
 * fixed when the user accepts the change — and each command is rebuilt from
 * the live state in the store, never from a before/after list diff. The
 * account and category travel by their own ids, settled through
 * `entity-write.ts`'s one rule: a reference that cannot be resolved yet
 * (its create has not landed in the queue) makes the write wait, except
 * the optional category, which then travels as `null`.
 *
 * Returns `false` when a required reference cannot be resolved or the queue
 * leaves the command unapplied, so the caller can show the failure instead
 * of reporting a save that never happened.
 */

const subscriptionAdapter: EntityWriteAdapter<Subscription> = {
  entityType: 'subscription',
  collection: (state) => state.subscriptions,
  buildData: async (subscription) => {
    const accountId = await settledId('account', subscription.accountId)
    if (!accountId) return null
    return {
      name: subscription.name,
      categoryId: await settledId('category', subscription.categoryId),
      accountId,
      amount: subscription.amount,
      currency: useFinancialStateStore().currency,
      startDate: subscription.startDate,
      nextChargeDate: subscription.nextChargeDate,
      frequency: subscription.frequency,
      isActive: subscription.active,
    }
  },
}

/** Publishes the creation of the subscription with this id, already in the live state. */
export async function publishSubscriptionCreate(id: string): Promise<boolean> {
  return publishEntityCreate(subscriptionAdapter, id)
}

/** Publishes the live state of the subscription with this id as an edit. */
export async function publishSubscriptionUpdate(id: string): Promise<boolean> {
  return publishEntityUpdate(subscriptionAdapter, id)
}

/** Publishes the removal of the subscription with this id. */
export async function publishSubscriptionRemove(id: string): Promise<boolean> {
  return publishEntityRemove('subscription', id)
}
