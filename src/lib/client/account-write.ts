import type { Account } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import { resolveEntityId, syncSettingsUpdate } from './command-mapping'
import {
  publishCreatedEntity,
  publishEntityRemove,
  publishEntityUpdate,
  type EntityWriteAdapter,
} from './entity-write'

/**
 * Account writes as domain intentions (#608, following the pattern #607
 * fixed for categories). Each intention is addressed by the account's own
 * id — fixed when the user accepts the change — and its command is rebuilt
 * from the live state in the store, never from a stale before/after
 * snapshot or from the list the account happens to sit in: changing the
 * kind is one `update` of the same row, so everything referencing the id
 * keeps hanging off it. The shared publish mechanics (live read, outcome)
 * live in `entity-write.ts`; this module is the account adapter.
 */

const accountAdapter = (buildData: EntityWriteAdapter<Account>['buildData']) => ({
  entityType: 'account' as const,
  collection: (state: { accounts: readonly Account[] }) => state.accounts,
  buildData,
})

/** Publishes the creation of an account already in the live state, under its minted id. */
export async function publishAccountCreate(account: Account): Promise<boolean> {
  return publishCreatedEntity('account', account.id, {
    name: account.name,
    kind: account.kind,
    currency: useFinancialStateStore().currency,
    openingBalance: account.openingBalance,
    ...(account.archived ? { isArchived: true } : {}),
  })
}

/** Publishes the live name and opening balance of the account with this id. */
export async function publishAccountUpdate(id: string): Promise<boolean> {
  return publishEntityUpdate(
    accountAdapter(async (account) => ({
      name: account.name,
      openingBalance: account.openingBalance,
    })),
    id,
  )
}

/** Publishes the live kind of the account with this id: its type change (#608). */
export async function publishAccountKindChange(id: string): Promise<boolean> {
  return publishEntityUpdate(
    accountAdapter(async (account) => ({ kind: account.kind })),
    id,
  )
}

/** Publishes the removal of the account with this id. */
export async function publishAccountRemove(id: string): Promise<boolean> {
  return publishEntityRemove('account', id)
}

/**
 * Sends the whole TWR liquidity selection, resolved to server `account`
 * ids. An account whose create has not landed in the queue yet is left out;
 * the next toggle sends it once it has.
 */
export async function syncTwrLiquidityAccounts(accountIds: readonly string[]): Promise<void> {
  const twrLiquidityAccountIds: string[] = []
  for (const id of accountIds) {
    const accountId = await resolveEntityId('account', id)
    if (accountId) twrLiquidityAccountIds.push(accountId)
  }
  await syncSettingsUpdate({ twrLiquidityAccountIds })
}
