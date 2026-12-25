import type { Account, State, Transaction } from '../../scripts/types'
import { categoryNamed } from '../../lib/categories'
import { priceCurrencyOf } from './operation-exchange'

/** What a new operation of an investment account starts with, taken from its last one. */
export function operationDefaults(
  state: Pick<State, 'categories' | 'currency'>,
  account: Pick<Account, 'id' | 'name'>,
  last: Transaction | undefined,
) {
  return {
    categoryId:
      last?.categoryId ?? categoryNamed(state.categories, 'investment', account.name)?.id ?? null,
    accountId: last?.accountId,
    destinationAccountId: account.id,
    currency: last && priceCurrencyOf(last, state.currency),
  }
}
