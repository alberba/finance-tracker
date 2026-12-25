import { describe, expect, it } from 'vitest'

import {
  accountingYear,
  buildMonthGroups,
  monthPosition,
  monthTotals,
  registryYears,
  steppedMonth,
  type RegistryFilters,
} from '../../src/domain/transactions/registry'
import type { Month } from '../../src/lib/month'
import type { Transaction, TransactionType } from '../../src/scripts/types'

function tx(
  id: string,
  date: string,
  type: TransactionType,
  amount: number,
  overrides: Partial<Transaction> = {},
): Transaction {
  return {
    id,
    date,
    month: Number(date.slice(5, 7)) as Month,
    type,
    accountId: 'bbva',
    categoryId: 'Varios',
    description: id,
    amount,
    ...overrides,
  }
}

describe('accountingYear', () => {
  it('moves to the next year when a late-December movement counts in January', () => {
    expect(accountingYear({ date: '2025-12-28', month: 1 })).toBe(2026)
  })

  it('moves to the previous year when an early-January movement counts in December', () => {
    expect(accountingYear({ date: '2026-01-02', month: 12 })).toBe(2025)
  })
})

describe('monthTotals', () => {
  it('adds each type and nets income minus expenses and investment, not saving', () => {
    const transactions = [
      tx('nomina', '2026-09-01', 'income', 2450),
      tx('alquiler', '2026-09-01', 'expense', 850),
      tx('luz', '2026-09-15', 'expense', 48.17),
      tx('vwce', '2026-09-25', 'investment', 300),
      tx('hucha', '2026-09-26', 'saving', 120, { destinationAccountId: 'ahorro' }),
      tx('agosto', '2026-08-30', 'expense', 71.9),
      tx('otro-ano', '2025-09-10', 'income', 999),
    ]

    expect(monthTotals(transactions, 2026, 9)).toEqual({
      income: 2450,
      expense: 898.17,
      saving: 120,
      investment: 300,
      net: 1251.83,
    })
  })
})

const NO_FILTERS: RegistryFilters = {
  search: '',
  types: [],
  accountIds: [],
}
const NEWEST_FIRST = { column: 'date', direction: 'desc' } as const

describe('buildMonthGroups', () => {
  const transactions = [
    tx('alquiler-ago', '2026-08-01', 'expense', 850),
    tx('nomina-sep', '2026-09-01', 'income', 2450),
    tx('mercadona', '2026-09-27', 'expense', 64.32, { categoryId: 'Supermercado' }),
    tx('nomina-ago', '2026-08-28', 'income', 2450),
    tx('vwce', '2026-09-25', 'investment', 300, { accountId: 'revolut' }),
    tx('otro-ano', '2025-09-10', 'income', 999),
  ]

  it('groups the year by month, newest month and newest movement first, with count and net', () => {
    const groups = buildMonthGroups(transactions, 2026, NO_FILTERS, NEWEST_FIRST)

    expect(groups.map((group) => [group.month, group.count, group.net])).toEqual([
      [9, 3, 2085.68],
      [8, 2, 1600],
    ])
    expect(groups[0].rows.map((row) => row.id)).toEqual(['mercadona', 'vwce', 'nomina-sep'])
  })

  it('keeps only the movements that match the search, type and account', () => {
    const byType = buildMonthGroups(
      transactions,
      2026,
      { ...NO_FILTERS, types: ['income'] },
      NEWEST_FIRST,
    )
    const bySearch = buildMonthGroups(
      transactions,
      2026,
      { ...NO_FILTERS, search: 'super' },
      NEWEST_FIRST,
      (tx) => tx.categoryId ?? '',
    )
    const byAccount = buildMonthGroups(
      transactions,
      2026,
      { ...NO_FILTERS, accountIds: ['revolut'] },
      NEWEST_FIRST,
    )

    expect(byType.flatMap((group) => group.rows.map((row) => row.id))).toEqual([
      'nomina-sep',
      'nomina-ago',
    ])
    expect(bySearch.flatMap((group) => group.rows.map((row) => row.id))).toEqual(['mercadona'])
    expect(byAccount.flatMap((group) => group.rows.map((row) => row.id))).toEqual(['vwce'])
  })
})

describe('steppedMonth', () => {
  const december = monthPosition(2026, 12)
  const january = monthPosition(2027, 1)
  const typo = monthPosition(2206, 2)
  const transactions = [
    tx('cena', '2026-10-05', 'expense', 30),
    tx('seguro', '2027-01-10', 'expense', 90),
    tx('viaje', '2206-02-10', 'expense', 50),
  ]
  const step = (shown: number, delta: -1 | 1) => steppedMonth(transactions, shown, december, delta)

  it('goes month by month up to the current one, with movements or not', () => {
    expect(step(december - 1, 1)).toBe(december)
    expect(step(december, -1)).toBe(december - 1)
  })

  it('jumps between the months with movements past the current one, both ways', () => {
    expect(step(december, 1)).toBe(january)
    expect(step(january, 1)).toBe(typo)
    expect(step(typo, 1)).toBeNull()
    expect(step(typo, -1)).toBe(january)
    expect(step(january, -1)).toBe(december)
  })
})

describe('registryYears', () => {
  it('lists every year with movements plus the current one, newest first', () => {
    const transactions = [
      tx('a', '2024-03-01', 'expense', 10),
      tx('b', '2025-12-28', 'income', 10, { month: 1 }),
      tx('c', '2024-05-01', 'expense', 10),
    ]

    expect(registryYears(transactions, 2027)).toEqual([2027, 2026, 2024])
  })
})
