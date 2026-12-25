import { describe, expect, it } from 'vitest'

import { buildWealthViewModel } from '../../src/domain/wealth/view-model'
import type { SnapshotField } from '../../src/composables/useSnapshotEdit'
import type { Month } from '../../src/lib/month'
import type { State } from '../../src/scripts/types'
import {
  closeAction,
  closingEdits,
  evolution,
  monthTotals,
} from '../../src/neon/sections/wealth/view-model'

/**
 * A past year, so every month is available. January is closed in full,
 * February only stores the bank, and March brings a 400 € income to the bank.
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

const vm = (month: Month = 3, from: State = state()) => buildWealthViewModel(from, month)

describe('monthTotals', () => {
  it('adds each group at the month and subtracts the debt from the net', () => {
    expect(monthTotals(vm(), 2)).toEqual({
      cash: 1250,
      investment: 2000,
      liability: 500,
      net: 2750,
    })
    expect(monthTotals(vm(), 3).net).toBe(3150)
  })
})

describe('evolution', () => {
  it('keeps the monthly balances, marking months that are still open', () => {
    const points = evolution(vm())
    expect(points.map((point) => point.month)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect(points.slice(0, 3)).toEqual([
      { month: 1, value: 2550, open: false, monthChange: null, yearChange: 0 },
      { month: 2, value: 2750, open: false, monthChange: 200, yearChange: 200 },
      { month: 3, value: 3150, open: true, monthChange: 400, yearChange: 600 },
    ])
  })
})

describe('closeAction', () => {
  it('closes an open month, with or without edits, once its prices have arrived', () => {
    expect(closeAction({ month: 3, closed: false, changes: 0, invalid: false })).toEqual({
      label: 'Cerrar marzo',
      text: 'Se cierra con los saldos que ves',
      locked: false,
    })
    expect(closeAction({ month: 3, closed: false, changes: 2, invalid: false }).text).toBe(
      '2 saldos editados, sin cerrar',
    )
    expect(
      closeAction({ month: 3, closed: false, changes: 0, invalid: false, loading: true }).locked,
    ).toBe(true)
  })
})

describe('closingEdits', () => {
  const field = (text: string, parsed: number | null, effective: number): SnapshotField => ({
    text,
    parsed,
    invalid: parsed !== null && Number.isNaN(parsed),
    edited: text !== '',
    typed: text !== '',
    effective,
  })

  it('stores what was typed and, marked as filled in, the calculated balance of every field left empty', () => {
    const fields: Record<string, SnapshotField> = {
      'cash:bank': field('1500', 1500, 1500),
      'cash:cash': field('', null, 50),
      'investment:fund': field('', null, 2000),
      'liability:car': field('', null, 500),
    }
    const edits = closingEdits(vm(3).groups, (kind, id) => fields[`${kind}:${id}`])

    expect(edits).toEqual([
      { id: 'bank', value: 1500 },
      { id: 'cash', value: 50, filled: true },
      { id: 'fund', value: 2000, filled: true },
      { id: 'car', value: 500, filled: true },
    ])
  })
})
