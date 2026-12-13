import type { Account } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import {
  resolveEntityId,
  syncCreate,
  syncRemove,
  syncSettingsUpdate,
  syncUpdate,
} from './command-mapping'

/**
 * Account writes as domain intentions (#608, following the pattern #607
 * fixed for categories). Each intention is addressed by the account's own
 * id — fixed when the user accepts the change — and its command is rebuilt
 * from the live state in the store, never from a stale before/after
 * snapshot or from the list the account happens to sit in: changing the
 * kind is one `update` of the same row, so everything referencing the id
 * keeps hanging off it.
 */

/** Publishes the creation of an account already in the live state, under its minted id. */
export async function publishAccountCreate(account: Account): Promise<void> {
  await syncCreate('account', account.id, {
    name: account.name,
    kind: account.kind,
    currency: useFinancialStateStore().currency,
    openingBalance: account.openingBalance,
    ...(account.archived ? { isArchived: true } : {}),
  })
}

/**
 * The id to reference an account by, waiting for its still-queued create to
 * land in the outbox first: a movement, snapshot or instrument that
 * references a just-created account must not overtake its create in the
 * queue (the server would reject the reference). Null when the account is
 * not known yet — no cached row and no queued create — so durable writes
 * stay pending until their reference appears, exactly as they did when the
 * id still had to be resolved from the local list.
 */
export async function settledAccountId(id: string | null): Promise<string | null> {
  if (!id) return null
  return resolveEntityId('account', id)
}

/** Publishes the live name and opening balance of the account with this id. */
export async function publishAccountUpdate(id: string): Promise<void> {
  const account = liveAccount(id)
  if (!account) return
  await syncUpdate('account', id, {
    name: account.name,
    openingBalance: account.openingBalance,
  })
}

/** Publishes the live kind of the account with this id: its type change (#608). */
export async function publishAccountKindChange(id: string): Promise<void> {
  const account = liveAccount(id)
  if (!account) return
  await syncUpdate('account', id, { kind: account.kind })
}

/** Publishes the live archived flag of the account with this id. */
export async function publishAccountSetArchived(id: string): Promise<void> {
  const account = liveAccount(id)
  if (!account) return
  await syncUpdate('account', id, { isArchived: Boolean(account.archived) })
}

/** Publishes the removal of the account with this id. */
export async function publishAccountRemove(id: string): Promise<void> {
  await syncRemove('account', id)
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

function liveAccount(id: string): Account | null {
  return useFinancialStateStore().state.accounts.find((account) => account.id === id) ?? null
}
