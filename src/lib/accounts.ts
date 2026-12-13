import type { Account, AccountKind } from '../scripts/types'

/**
 * Derived readings of the account collection (#608, following the pattern
 * #607 fixed for categories): the store keeps accounts by the server's id
 * with their `kind` on the account itself, and «the cash accounts», «the
 * investment accounts» and friends are computed from that one list — never
 * stored as parallel lists. An account is a place where money is (ADR
 * 0011): these readings never give it a symbol.
 */

/** The accounts of one kind, in their stored order. */
export function accountsOfKind(
  accounts: readonly Account[] | undefined,
  kind: AccountKind,
): Account[] {
  return (accounts ?? []).filter((account) => account.kind === kind)
}

/** The cash accounts: where movements are paid from and savings land. */
export function cashAccounts(accounts: readonly Account[] | undefined): Account[] {
  return accountsOfKind(accounts, 'cash')
}

/** The investment accounts: where instruments are held. */
export function investmentAccounts(accounts: readonly Account[] | undefined): Account[] {
  return accountsOfKind(accounts, 'investment')
}

/** The liability accounts: loans and debts. */
export function liabilityAccounts(accounts: readonly Account[] | undefined): Account[] {
  return accountsOfKind(accounts, 'liability')
}

export function accountById(
  accounts: readonly Account[] | undefined,
  id: string | null | undefined,
): Account | null {
  if (!id) return null
  return (accounts ?? []).find((account) => account.id === id) ?? null
}

/** The display name of an account reference; empty when there is none. */
export function accountNameOf(accounts: readonly Account[], id: string | null | undefined): string {
  return accountById(accounts, id)?.name ?? ''
}

export function accountIndex(accounts: readonly Account[]): Map<string, Account> {
  return new Map(accounts.map((account) => [account.id, account]))
}
