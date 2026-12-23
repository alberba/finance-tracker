import { describe, expect, it } from 'vitest'

import { transactionsToCsv } from '../../src/domain/data/view-model'
import type { Transaction } from '../../src/scripts/types'

const movement: Transaction = {
  id: 'cafe',
  date: '2026-09-03',
  month: 9,
  type: 'expense',
  accountId: 'bbva',
  categoryId: 'Bares',
  description: 'Café "con leche"',
  amount: 1.8,
}

describe('transactionsToCsv', () => {
  it('writes the header and one quoted row per movement, escaping quotes', () => {
    const [header, row] = transactionsToCsv(
      [movement],
      [{ id: 'Bares', kind: 'expense', name: 'Bares', sortOrder: 0 }],
    ).split('\n')

    expect(header).toBe(
      '"id","date","month","type","accountId","category","description","amount","time","symbol","side","unitPrice","units","fee","movementCurrency","declared","priceCurrency","exchangeRate"',
    )
    expect(row).toBe(
      '"cafe","2026-09-03","9","expense","bbva","Bares","Café ""con leche""","1.8","","","","","","","","false","",""',
    )
  })

  it('says which currency the price is in and the rate that gave the amount (#694)', () => {
    const [, row] = transactionsToCsv([
      {
        ...movement,
        type: 'investment',
        amount: 1873.6,
        side: 'buy',
        units: 10,
        unitPrice: 200,
        fee: 0,
        movementCurrency: 'EUR',
        exchange: { currency: 'USD', rate: 0.9368, shownIn: 'base' },
      },
    ]).split('\n')

    expect(row).toMatch(/"1873\.6",.*"EUR","false","USD","0\.9368"$/)
  })

  it('is just the header for no movements', () => {
    expect(transactionsToCsv([]).split('\n')).toHaveLength(1)
  })
})
