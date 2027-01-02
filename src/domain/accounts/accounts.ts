import type { Account, AccountKind, Transaction } from '../model'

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

/** The accounts still offered for new movements: the archived ones stay out. */
export function activeEntities<T extends Pick<Account, 'archived'>>(entities: readonly T[]): T[] {
  return entities.filter((entity) => !entity.archived)
}

/**
 * Whether an investment movement belongs to an investment account. The
 * account is the movement's own destination (#622, ADR 0012): mandatory on
 * every operation, and the only rule — the instrument's former fixed
 * account and the category (ADR 0011's order) no longer attribute anything.
 */
export function movementBelongsToInvestmentAsset(
  tx: Pick<Transaction, 'destinationAccountId'>,
  asset: Pick<Account, 'id'>,
): boolean {
  return Boolean(tx.destinationAccountId) && tx.destinationAccountId === asset.id
}
