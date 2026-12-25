import { describe, expect, it } from 'vitest'

import type { Month } from '../../src/lib/month'
import type { State } from '../../src/scripts/types'
import { wealthTimeline } from '../../src/neon/sections/wealth/evolution-range'

describe('wealthTimeline con años anteriores', () => {
  const current = [{ month: 1 as Month, value: 700, open: false, monthChange: null, yearChange: 0 }]
  const tx = (id: string, date: string, type: 'income' | 'expense', amount: number) => ({
    id,
    date,
    month: Number(date.slice(5, 7)) as Month,
    type,
    accountId: 'a',
    categoryId: '',
    description: '',
    amount,
  })
  const base = {
    accounts: [{ kind: 'cash', id: 'a', name: 'Cuenta', openingBalance: 0 }],
  }

  it('empieza en el primer mes con saldo y sigue con los meses del año actual', () => {
    const state = {
      ...base,
      transactions: [tx('t1', '2025-03-10', 'income', 100), tx('t2', '2025-05-02', 'expense', 40)],
      wealthSnapshots: [],
    } as unknown as State
    const points = wealthTimeline(state, current, 2026)
    expect(points[0]).toEqual({ year: 2025, month: 3, value: 100, open: false })
    expect(points.slice(0, 4).map((p) => p.value)).toEqual([100, 100, 60, 60])
    expect(points.filter((p) => p.year === 2025)).toHaveLength(10)
    expect(points.at(-1)).toEqual({ year: 2026, month: 1, value: 700, open: false })
  })
})
