import { describe, expect, it } from 'vitest'

import {
  buildWealthViewModel,
  monthToClose,
  parseSnapshotInput,
} from '../../src/domain/wealth/view-model'
import type { Month } from '../../src/lib/month'
import type { State, Transaction } from '../../src/scripts/types'
import { makeState } from '../helpers/state'

/** The slice of the state the wealth view reads. */
function state(): State {
  return {
    year: 2020,
    instruments: [],
    accounts: [
      { kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 1000 },
      { kind: 'cash', id: 'cash', name: 'Efectivo', openingBalance: 50 },
      { kind: 'investment', id: 'fund', name: 'Fondo', openingBalance: 2000 },
      { kind: 'liability', id: 'car', name: 'Coche', openingBalance: 500 },
    ],
    transactions: [],
    wealthSnapshots: [{ id: 'snap-2020-02', year: 2020, month: 2, balances: { bank: 1200 } }],
  } as unknown as State
}

describe('parseSnapshotInput', () => {
  it('reads Spanish decimals, with or without thousands dots', () => {
    expect(parseSnapshotInput('999,99')).toBe(999.99)
    expect(parseSnapshotInput('1.234,5')).toBe(1234.5)
    expect(parseSnapshotInput('8.611')).toBe(8611)
    expect(parseSnapshotInput('1300 €')).toBe(1300)
  })

  it('reads a pasted amount with the separators the other way round', () => {
    expect(parseSnapshotInput('8,611.86')).toBe(8611.86)
  })

  it.each<[string, number]>([
    ['1513,69 + 200 − 45,50', 1668.19],
    ['-154,42+200', 45.58],
    ['2+3×4', 14],
    ['10-2-3', 5],
    ['100/3', 33.33],
    ['6 × -2', -12],
    ['1.250 + 1 €', 1251],
    ['1513,69 + ', 1513.69],
    ['5 ÷ 0', NaN],
    ['12x', NaN],
  ])('works out «%s»', (text, value) => {
    expect(parseSnapshotInput(text)).toBe(value)
  })

  it.each(['', '€', 'US$', ' $ ', 'CHF'])('takes «%s», with no figure, as empty', (text) => {
    expect(parseSnapshotInput(text)).toBeNull()
  })

  it.each(['doce', 'MIL', '−', 'US$ x'])('does not take «%s» as empty', (text) => {
    expect(parseSnapshotInput(text)).toBeNaN()
  })
})

describe('buildWealthViewModel', () => {
  it('groups the snapshot rows into liquidity, investment and debt', () => {
    const vm = buildWealthViewModel(state(), 2)

    expect(vm.groups.map((group) => [group.kind, group.title, group.rows.length])).toEqual([
      ['cash', 'Liquidez', 2],
      ['investment', 'Inversión', 1],
      ['liability', 'Deuda', 1],
    ])
    expect(vm.groups[0].rows[0]).toMatchObject({
      id: 'bank',
      opening: 1000,
      // The calculated balance leaves the month's own snapshot out.
      calculated: 1000,
      snapshot: 1200,
    })
    expect(vm.groups[0].rows[1].snapshot).toBeNull()
  })

  it('builds the history matrix with group subtotals, items and a total', () => {
    const vm = buildWealthViewModel(state(), 2)
    const rows = vm.history.rows

    expect(rows.map((row) => [row.kind, row.label])).toEqual([
      ['group', 'Liquidez'],
      ['item', 'Banco'],
      ['item', 'Efectivo'],
      ['group', 'Inversión'],
      ['item', 'Fondo'],
      ['group', 'Deuda'],
      ['item', 'Coche'],
      ['total', 'Total'],
    ])
    const february = vm.history.months.indexOf(2)
    expect(rows[1].values[february]).toBe(1200)
    expect(rows[0].values[february]).toBe(1250)
    // Debt reads negative so the column adds up to the total.
    expect(rows[6].values[february]).toBe(-500)
    expect(rows[7].values[february]).toBe(1250 + 2000 - 500)
  })
})

describe('monthToClose', () => {
  const movement = (date: string, extra: Partial<Transaction> = {}): Transaction => ({
    id: date,
    date,
    month: Number(date.slice(5, 7)) as Month,
    type: 'income',
    accountId: 'bank',
    categoryId: null,
    description: '',
    amount: 100,
    ...extra,
  })
  const close = (year: number, month: Month, balances: Record<string, number> = { bank: 1 }) => ({
    id: `${year}-${month}`,
    year,
    month,
    balances,
  })
  const opening = movement('2027-01-01', { type: 'investment', side: 'opening' })

  it.each([
    [
      'en enero, el diciembre abierto',
      '2027-01-01',
      { transactions: [movement('2026-12-05')] },
      [2026, 12],
    ],
    [
      'a mitad de año, el mes anterior abierto',
      '2027-05-01',
      { transactions: [movement('2027-04-05')] },
      [2027, 4],
    ],
    [
      'un mes anterior sin movimientos, si había cierres',
      '2027-05-01',
      { wealthSnapshots: [close(2027, 2)] },
      [2027, 4],
    ],
    [
      'un cierre sin saldos no cierra el mes',
      '2027-05-01',
      { transactions: [movement('2027-04-05')], wealthSnapshots: [close(2027, 4, {})] },
      [2027, 4],
    ],
    [
      'el mes en curso, con el anterior cerrado',
      '2027-05-01',
      { transactions: [movement('2027-04-05')], wealthSnapshots: [close(2027, 4)] },
      [2027, 5],
    ],
    [
      'el mes en curso, para quien acaba de empezar',
      '2027-05-09',
      { transactions: [opening, movement('2027-05-05')] },
      [2027, 5],
    ],
    [
      'diciembre, en un año de trabajo pasado',
      '2028-01-05',
      { transactions: [movement('2027-04-05')] },
      [2027, 12],
    ],
  ] as const)('propone %s', (_, now, patch, [year, month]) => {
    const state = makeState({ year: 2027, ...(patch as unknown as Partial<State>) })
    expect(monthToClose(state, new Date(`${now}T12:00:00`))).toEqual({ year, month })
  })
})
