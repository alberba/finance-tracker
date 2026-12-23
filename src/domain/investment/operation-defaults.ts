import type { Account, State, Transaction } from '../../scripts/types'
import { isTrade } from '../transactions/movement-types'
import { priceCurrencyOf } from './operation-exchange'

/** What a new operation of an investment account starts with, taken from its last one. */
export function operationDefaults(
  state: Pick<State, 'categories' | 'currency'>,
  account: Pick<Account, 'id' | 'name'>,
  last: Transaction | undefined,
) {
  return {
    categoryId:
      last?.categoryId ??
      state.categories.find((category) => isTrade(category.kind) && category.name === account.name)
        ?.id ??
      null,
    accountId: last?.accountId,
    destinationAccountId: account.id,
    currency: last && priceCurrencyOf(last, state.currency),
  }
}
