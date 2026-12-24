import { describe, expect, it } from 'vitest'

import { computeContributionMetrics, type ContributionEntry } from '../../src/lib/finance-core'
import {
  getContributionEntriesFromSnapshots,
  twrSeries,
} from '../../src/domain/investment/contributions'
import type { Month } from '../../src/lib/month'
import { dropRows, maxDrawdown } from '../../src/neon/sections/investment/view-model'
import type { Contribution, State, Transaction } from '../../src/scripts/types'
import { makeState } from '../helpers/state'

describe('TWR desde snapshots guardados', () => {
  it('no cuenta dos veces el flujo cuando el mercado no se mueve', () => {
    // January: 100 € go into the cash account; the stored portfolio value is the one before the
    // flow and the snapshot already includes it. February: nothing moves.
    const contribution = (date: string, portfolioValue: number, flow: number) => ({
      id: `contrib-${date}`,
      date,
      amount: flow,
      portfolioDate: date,
      portfolioValue,
      flow,
      flowAllocations: flow > 0 ? [{ accountId: 'cash', amount: flow }] : [],
      flowSource: 'allocations' as const,
      warnings: [],
    })
    const state = makeState({
      year: 2026,
      accounts: [
        { kind: 'cash', id: 'cash', name: 'MyInvestor', openingBalance: 1200 },
        { kind: 'investment', id: 'fund', name: 'Fund', openingBalance: 1000 },
      ],
      twrLiquidityAccountIds: ['cash'],
      transactions: [],
      contributions: [contribution('2026-01-31', 2200, 100), contribution('2026-02-28', 2300, 0)],
      wealthSnapshots: [
        { id: 'snap-2026-01', year: 2026, month: 1, balances: { cash: 1300, fund: 1000 } },
        { id: 'snap-2026-02', year: 2026, month: 2, balances: { cash: 1300, fund: 1000 } },
      ],
    })

    const rows = computeContributionMetrics(
      getContributionEntriesFromSnapshots(state) as ContributionEntry[],
    )
    expect(rows).toHaveLength(2)
    expect(rows[1].periodReturn).toBeCloseTo(0, 6)
    expect(rows[1].cumulativeReturn).toBeCloseTo(0, 6)
  })
})

describe('TWR sin aportaciones guardadas: el flujo sale de los movimientos', () => {
  /** Money into (positive) or out of the fund, paid from or to the bank unless told otherwise. */
  const trade = (date: string, amount: number, extra: Partial<Transaction> = {}): Transaction => ({
    id: `${date}-${amount}`,
    date,
    month: Number(date.slice(5, 7)) as Month,
    type: 'investment',
    accountId: 'bank',
    destinationAccountId: 'fund',
    categoryId: null,
    description: '',
    amount,
    side: amount < 0 ? 'sell' : 'buy',
    units: Math.abs(amount) / 100,
    unitPrice: 100,
    ...extra,
  })
  /** A close, «2026-03», with what each account is worth. */
  const close = (at: string, balances: Record<string, number>) => ({
    id: at,
    year: Number(at.slice(0, 4)),
    month: Number(at.slice(5)) as Month,
    balances,
  })
  const stateOf = (patch: Partial<State>) =>
    makeState({
      year: 2026,
      accounts: [
        { kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 9000 },
        { kind: 'investment', id: 'fund', name: 'Fondo', openingBalance: 0 },
      ],
      ...patch,
    })
  const expectTwr = (state: State, month: Month, expected: number[]) => {
    const series = twrSeries(state, month)
    expect(series).toHaveLength(expected.length)
    expected.forEach((pct, index) => expect(series[index]).toBeCloseTo(pct, 6))
    return series
  }

  it('tres compras de 1.000 € a precio plano dan 0 %', () => {
    const state = stateOf({
      transactions: ['01', '02', '03'].map((month) => trade(`2026-${month}-10`, 1000)),
      wealthSnapshots: [
        close('2026-01', { fund: 1000 }),
        close('2026-02', { fund: 2000 }),
        close('2026-03', { fund: 3000 }),
      ],
    })
    expectTwr(state, 3, [0, 0, 0, 0])
  })

  it('vender la mitad a precio plano no es una caída', () => {
    const state = stateOf({
      transactions: [trade('2026-01-10', 3000), trade('2026-02-10', -1500)],
      wealthSnapshots: [close('2026-01', { fund: 3000 }), close('2026-02', { fund: 1500 })],
    })
    expect(dropRows(maxDrawdown(expectTwr(state, 2, [0, 0, 0])), [0, 3000, 1500])).toEqual([])
  })

  it('lo que gana y pierde el mercado sí cuenta, sin lo que entró', () => {
    // February: 2.200 € less the 1.000 € put in is 1.200 € on 1.000 €, +20 %.
    // March: 1.980 € on 2.200 €, −10 %. Together 1,2 × 0,9 = 1,08.
    const state = stateOf({
      transactions: [trade('2026-01-10', 1000), trade('2026-02-10', 1000)],
      wealthSnapshots: [
        close('2026-01', { fund: 1000 }),
        close('2026-02', { fund: 2200 }),
        close('2026-03', { fund: 1980 }),
      ],
    })
    expectTwr(state, 3, [0, 0, 20, 8])
  })

  it('el año parte del último cierre del anterior, no de lo ganado hasta entonces', () => {
    // 2025 ends +50 %; January goes from 1.500 to 1.650 € and February stays flat.
    const state = stateOf({
      transactions: [trade('2025-11-10', 1000)],
      wealthSnapshots: [
        close('2025-11', { fund: 1000 }),
        close('2025-12', { fund: 1500 }),
        close('2026-01', { fund: 1650 }),
        close('2026-02', { fund: 1650 }),
      ],
    })
    expectTwr(state, 2, [0, 10, 10])
  })

  it('vender todo y volver a comprar conserva lo ganado y sigue desde ahí', () => {
    // Sold for 1.300 € what was worth 1.001 €: 1300/1001. 2.000 € go back in and are worth
    // 2.100 € (+5 %), which counts at the first close they start from: 1365/1001.
    const out = (1300 / 1001 - 1) * 100
    const state = stateOf({
      transactions: [
        trade('2026-01-10', 1001),
        trade('2026-02-10', -1300),
        trade('2026-03-10', 2000),
      ],
      wealthSnapshots: [
        close('2026-01', { fund: 1001 }),
        close('2026-02', { fund: 0 }),
        close('2026-03', { fund: 2100 }),
        close('2026-04', { fund: 2100 }),
      ],
    })
    expectTwr(state, 4, [0, 0, out, out, (1365 / 1001 - 1) * 100])
  })

  it('comprar con la liquidez de la cartera no es un aporte, y lo que entra en ella sí', () => {
    // 500 € come from the bank to the broker; the 1.000 € purchase moves inside the portfolio.
    // 3.800 € less those 500 € is 3.300 € on 3.000 €.
    const state = stateOf({
      accounts: [
        { kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 9000 },
        { kind: 'cash', id: 'broker', name: 'Broker', openingBalance: 3000 },
        { kind: 'investment', id: 'fund', name: 'Fondo', openingBalance: 0 },
      ],
      twrLiquidityAccountIds: ['broker'],
      transactions: [
        trade('2026-02-10', 1000, { accountId: 'broker' }),
        trade('2026-02-05', 500, {
          type: 'saving',
          destinationAccountId: 'broker',
          side: undefined,
        }),
      ],
      wealthSnapshots: [
        close('2026-01', { broker: 3000, fund: 0 }),
        close('2026-02', { broker: 2500, fund: 1300 }),
      ],
    })
    expectTwr(state, 2, [0, 0, 10])
  })

  it('una cuenta que llega con una apertura no hace ganar lo que ya valía', () => {
    const state = stateOf({
      accounts: [
        { kind: 'investment', id: 'fund', name: 'Fondo', openingBalance: 0 },
        { kind: 'investment', id: 'old', name: 'Otra', openingBalance: 0 },
      ],
      transactions: [
        trade('2026-01-10', 1000),
        trade('2026-02-10', 0, {
          side: 'opening',
          units: 50,
          unitPrice: 80,
          destinationAccountId: 'old',
        }),
      ],
      wealthSnapshots: [
        close('2026-01', { fund: 1000 }),
        close('2026-02', { fund: 1000, old: 5000 }),
        close('2026-03', { fund: 1000, old: 5600 }),
      ],
    })
    // Only March moves the index: 6.600 € on 6.000 €.
    expectTwr(state, 3, [0, 0, 0, 10])
  })

  it('una compra que ya recoge una aportación guardada no se descuenta otra vez', () => {
    const saved: Contribution = {
      id: 'c1',
      date: '2026-02-03',
      amount: 300,
      portfolioDate: '2026-02-03',
      portfolioValue: 1000,
      flow: 300,
      flowAllocations: [],
      flowSource: 'direct',
      warnings: [],
    }
    // February: 300 € of the saved contribution and 50 € more; 1.350 € is flat.
    const state = stateOf({
      transactions: [trade('2026-01-10', 1000), trade('2026-02-03', 300), trade('2026-02-15', 50)],
      contributions: [saved],
      wealthSnapshots: [close('2026-01', { fund: 1000 }), close('2026-02', { fund: 1350 })],
    })
    expectTwr(state, 2, [0, 0, 0])
  })
})
