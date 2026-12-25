import { describe, expect, it } from 'vitest'

import { buildWealthViewModel } from '../../src/domain/wealth/view-model'
import type { State } from '../../src/scripts/types'
import { mobileAccountGroups, monthHistory } from '../../src/neon/sections/wealth/mobile-view-model'

/**
 * A past year, so every month is available: January is closed in full,
 * February only stores the bank, March brings a 400 € income to the bank.
 *
 *          bank   cash   fund   car (debt)   net
 *   Jan    1000     50   2000   500          2550
 *   Feb    1200     50   2000   500          2750
 *   Mar+   1600     50   2000   500          3150
 */
function state(): State {
  return {
    year: 2020,
    instruments: [],
    accounts: [
      { kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 1000 },
      { kind: 'cash', id: 'cash', name: 'Efectivo en mano', openingBalance: 50 },
      { kind: 'investment', id: 'fund', name: 'Fondo', openingBalance: 2000 },
      { kind: 'liability', id: 'car', name: 'Coche', openingBalance: 500 },
    ],
    transactions: [
      {
        id: 'pay',
        date: '2020-03-05',
        month: 3,
        type: 'income',
        accountId: 'bank',
        categoryId: 'Nómina',
        description: 'Nómina',
        amount: 400,
      },
    ],
    wealthSnapshots: [
      {
        id: 'snap-2020-01',
        year: 2020,
        month: 1,
        balances: { bank: 1000, cash: 50, fund: 2000, car: 500 },
      },
      { id: 'snap-2020-02', year: 2020, month: 2, balances: { bank: 1200 } },
    ],
  } as unknown as State
}

describe('monthHistory', () => {
  it('writes the accounts and the months in the base currency', () => {
    const view = buildWealthViewModel({ ...state(), currency: 'USD' }, 3)

    expect(mobileAccountGroups(view, 3, 'all')[0].total).toBe('1.650\u00a0US$')
    expect(monthHistory(view).find((entry) => entry.month === 1)?.net).toBe('2.550,00\u00a0US$')
  })
})
