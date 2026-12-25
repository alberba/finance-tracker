import { describe, expect, it } from 'vitest'

import { buildGoalsViewModel, previewGoalEdit } from '../../src/domain/goals/view-model'
import type { Goal, GoalKey, State } from '../../src/scripts/types'

/** 3 October 2026: the deadlines are the end of each target year. */
const NOW = new Date(2026, 9, 3)

const GOALS: Goal[] = [
  {
    id: 'goal-short',
    key: 'short',
    categoryId: null,
    name: 'Fondo de emergencia',
    targetYear: 2026,
    targetAmount: 12000,
  },
  {
    id: 'goal-medium',
    key: 'medium',
    categoryId: null,
    name: 'Entrada piso',
    targetYear: 2029,
    targetAmount: 40000,
  },
  {
    id: 'goal-long',
    key: 'long',
    categoryId: null,
    name: 'Libertad financiera',
    targetYear: 2036,
    targetAmount: 150000,
  },
  {
    id: 'goal-investmentTotal',
    key: 'investmentTotal',
    categoryId: null,
    name: 'Cartera total',
    targetYear: 2028,
    targetAmount: 25000,
  },
  {
    id: 'goal-investmentFunds',
    key: 'investmentFunds',
    categoryId: null,
    name: 'Fondos indexados',
    targetYear: 2028,
    targetAmount: 20000,
  },
  {
    id: 'goal-investmentCrypto',
    key: 'investmentCrypto',
    categoryId: null,
    name: 'Criptomonedas',
    targetYear: 2028,
    targetAmount: 4000,
  },
]

/** Net worth 31.480 €: 12.840 € in the bank plus a 18.640 € portfolio. */
function state(overrides: Partial<Record<GoalKey, Partial<Goal>>> = {}): State {
  return {
    year: 2026,
    accounts: [
      { kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 12840 },
      { kind: 'investment', id: 'funds', name: 'Fondos indexados', openingBalance: 11420 },
      { kind: 'investment', id: 'crypto', name: 'Crypto', openingBalance: 1640 },
      { kind: 'investment', id: 'gold', name: 'Oro', openingBalance: 5580 },
    ],
    transactions: [],
    wealthSnapshots: [],
    goals: GOALS.map((goal) => {
      const override = overrides[goal.key as GoalKey]
      return override ? { ...goal, ...override } : goal
    }),
  } as unknown as State
}

const SEPTEMBER = 8

describe('buildGoalsViewModel', () => {
  it('measures the three term goals against net worth and the rest against the portfolio', () => {
    const vm = buildGoalsViewModel(state(), SEPTEMBER, NOW)

    expect(vm.net.rows.map((row) => [row.key, row.current])).toEqual([
      ['short', 31480],
      ['medium', 31480],
      ['long', 31480],
    ])
    expect(vm.investment.rows.map((row) => [row.key, row.current, row.child])).toEqual([
      ['investmentTotal', 18640, false],
      ['investmentFunds', 11420, true],
      ['investmentCrypto', 1640, true],
    ])
  })

  it('works out what is left and the monthly amount until December of the target year', () => {
    const [short, medium] = buildGoalsViewModel(state(), SEPTEMBER, NOW).net.rows

    expect(medium).toMatchObject({
      target: 40000,
      remaining: 8520,
      monthsLeft: 38,
      monthlyNeeded: 224.21,
      met: false,
    })
    expect(medium.progress).toBeCloseTo(78.7, 2)
    expect(short).toMatchObject({ met: true, remaining: -19480, monthlyNeeded: 0, progress: 100 })
  })

  it('takes the highest monthly amount as the pace that meets every term goal', () => {
    const { pace } = buildGoalsViewModel(state(), SEPTEMBER, NOW)

    expect(pace.net).toEqual({ rate: 971.48, by: ['long'] })
  })

  it('sets the portfolio pace by its parts when funds and crypto need more than the total', () => {
    const { pace } = buildGoalsViewModel(state(), SEPTEMBER, NOW)

    expect(pace.investment).toEqual({
      rate: 420.77,
      by: ['investmentFunds', 'investmentCrypto'],
    })
  })

  it('counts the goals met and finds the next pending deadline', () => {
    const vm = buildGoalsViewModel(state(), SEPTEMBER, NOW)

    expect(vm.met).toEqual({ count: 1, total: 6 })
    expect(vm.next).toEqual({ targetYear: 2028 })
  })

  it('splits the portfolio goal between funds, crypto and the rest', () => {
    const { allocation } = buildGoalsViewModel(state(), SEPTEMBER, NOW).investment

    expect(allocation).toEqual({ funds: 20000, crypto: 4000, total: 25000, rest: 1000 })
  })
})

describe('previewGoalEdit', () => {
  it('measures the draft and the pace of its group before and after', () => {
    const preview = previewGoalEdit(
      state(),
      SEPTEMBER,
      'long',
      { name: 'Libertad', targetYear: 2040, targetAmount: 150000 },
      NOW,
    )

    expect(preview.row).toMatchObject({ name: 'Libertad', monthsLeft: 170, monthlyNeeded: 697.18 })
    expect(preview.group).toBe('net')
    expect(preview.before).toEqual({ rate: 971.48, by: ['long'] })
    expect(preview.after).toEqual({ rate: 697.18, by: ['long'] })
    expect(preview.names.long).toBe('Libertad')
  })
})
