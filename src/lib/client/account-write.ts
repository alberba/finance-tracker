import type { Account } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import { syncCreate, syncRemove, syncSettingsUpdate, syncUpdate } from './command-mapping'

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

/** Publishes the live name and opening balance of the account with this id. */
export async function publishAccountUpdate(id: string): Promise<void> {
  const account = liveAccount(id)
  if (!account) return
  await syncUpdate(
    'account',
    id,
    {
      name: account.name,
      openingBalance: account.openingBalance,
    },
    account.version,
  )
}

/** Publishes the live kind of the account with this id: its type change (#608). */
export async function publishAccountKindChange(id: string): Promise<void> {
  const account = liveAccount(id)
  if (!account) return
  await syncUpdate('account', id, { kind: account.kind }, account.version)
}

/** Publishes the live archived flag of the account with this id. */
export async function publishAccountSetArchived(id: string): Promise<void> {
  const account = liveAccount(id)
  if (!account) return
  await syncUpdate('account', id, { isArchived: Boolean(account.archived) }, account.version)
}

/**
 * Publishes the removal of the account with this id. `version` is the one
 * the caller saw before removing it from the State (#624).
 */
export async function publishAccountRemove(id: string, version?: number): Promise<void> {
  await syncRemove('account', id, version)
}

/** Sends the whole TWR liquidity selection, by account id (#624). */
export async function syncTwrLiquidityAccounts(accountIds: readonly string[]): Promise<void> {
  await syncSettingsUpdate({ twrLiquidityAccountIds: [...accountIds] })
}

function liveAccount(id: string): Account | null {
  return useFinancialStateStore().state.accounts.find((account) => account.id === id) ?? null
}
