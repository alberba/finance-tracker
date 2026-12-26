import { Effect } from 'effect'

import type { Account } from '../../scripts/types'
import { changedFields } from '../changed-fields'
import { useFinancialStateStore } from '../../stores/financial-state'
import {
  awaitQueuedCreate,
  syncChanges,
  syncCreate,
  syncRemove,
  syncSettingsUpdate,
  syncUpdate,
  type IntentionError,
} from './command-mapping'
import type { ClientRuntimeServices } from './runtime'

/**
 * Account writes as domain intentions (#608, following the pattern #607
 * fixed for categories). Each intention is addressed by the account's own
 * id — fixed when the user accepts the change — and its command is rebuilt
 * from the live state in the store, never from a stale before/after
 * snapshot or from the list the account happens to sit in: changing the
 * kind is one `update` of the same row, so everything referencing the id
 * keeps hanging off it.
 *
 * Intentions return effects (#625); the store action that accepted the
 * change runs them and shows a typed failure. They succeed with false when the
 * change could not be queued.
 */

/** Publishes the creation of an account already in the live state, under its minted id. */
export function publishAccountCreate(
  account: Account,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    return yield* syncCreate('account', account.id, {
      name: account.name,
      kind: account.kind,
      currency: useFinancialStateStore().currency,
      openingBalance: account.openingBalance,
      openingYear: account.openingYear,
      ...(account.archived ? { isArchived: true } : {}),
      ...(account.manualClose ? { isManualClose: true } : {}),
    })
  })
}

/** Publishes what changed in the name and opening balance of the account `known`. */
export function publishAccountUpdate(
  known: Account,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const account = liveAccount(known.id)
    if (!account) return true
    const editable = ({ name, openingBalance }: Account) => ({ name, openingBalance })
    const changes = changedFields(editable(account), editable(known))
    return yield* syncChanges('account', known.id, changes, account.version)
  })
}

/** Publishes the live kind of the account with this id: its type change (#608). */
export function publishAccountKindChange(
  id: string,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const account = liveAccount(id)
    if (!account) return true
    return yield* syncUpdate('account', id, { kind: account.kind }, account.version)
  })
}

/** Publishes the live archived flag of the account with this id. */
export function publishAccountSetArchived(
  id: string,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const account = liveAccount(id)
    if (!account) return true
    return yield* syncUpdate(
      'account',
      id,
      { isArchived: Boolean(account.archived) },
      account.version,
    )
  })
}

/** Publishes whether the account with this id is kept by hand (#703). */
export function publishAccountManualClose(
  id: string,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const account = liveAccount(id)
    if (!account) return true
    return yield* syncUpdate(
      'account',
      id,
      { isManualClose: Boolean(account.manualClose) },
      account.version,
    )
  })
}

/**
 * Publishes the removal of the account with this id. `version` is the one
 * the caller saw before removing it from the State (#624).
 */
export function publishAccountRemove(
  id: string,
  version?: number,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    return yield* syncRemove('account', id, version)
  })
}

/**
 * Sends the whole TWR liquidity selection, by account id (#624), after the
 * creates of its accounts: the server rejects a selection that names an
 * account it does not have yet.
 */
export function syncTwrLiquidityAccounts(
  accountIds: readonly string[],
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    for (const id of accountIds) yield* awaitQueuedCreate('account', id)
    return yield* syncSettingsUpdate({ twrLiquidityAccountIds: [...accountIds] })
  })
}

function liveAccount(id: string): Account | null {
  return useFinancialStateStore().state.accounts.find((account) => account.id === id) ?? null
}
