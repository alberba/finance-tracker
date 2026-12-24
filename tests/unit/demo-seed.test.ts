import { describe, expect, it } from 'vitest'

import { buildDemoSeed } from '../../src/data/demo-seed'
import { buildInvestmentDashboardViewModel } from '../../src/domain/investment/view-model'
import { buildAccountPositions } from '../../src/domain/investment/positions'
import { twrSeries } from '../../src/domain/investment/contributions'

describe('demo seed', () => {
  const now = new Date('2026-07-17T10:00:00.000Z')
  const seed = buildDemoSeed(now)

  it('is deterministic for a given date', () => {
    expect(buildDemoSeed(now)).toEqual(buildDemoSeed(now))
  })

  it('no trae configuración de Stock Events activada', () => {
    expect(seed.stockEvents).toEqual({
      enabled: false,
      apiKey: '',
      symbolMappings: [],
      cashMappings: [],
      cashSyncEntries: [],
    })
  })

  it('never emits movements dated after "today"', () => {
    const today = '2026-07-17'
    for (const tx of seed.transactions) {
      expect(tx.date <= today).toBe(true)
    }
    for (const contribution of seed.contributions) {
      expect(contribution.date <= today).toBe(true)
    }
  })

  it('keeps subscriptions with future charge dates so hydration stays quiet', () => {
    const today = '2026-07-17'
    for (const subscription of seed.subscriptions) {
      expect(subscription.nextChargeDate > today).toBe(true)
    }
  })

  it('references only declared accounts and instruments', () => {
    const accountIds = new Set(seed.accounts.map((account) => account.id))
    const instrumentIds = new Set(seed.instruments.map((item) => item.id))
    for (const tx of seed.transactions) {
      expect(accountIds.has(tx.accountId)).toBe(true)
      if (tx.instrumentId) {
        expect(instrumentIds.has(tx.instrumentId)).toBe(true)
      }
    }
  })

  // The month-end snapshots and the contributions of the 3rd must measure the
  // same portfolio, or the TWR swings ±70 % every month and the portfolio is
  // worth a different amount under each method.
  it('keeps the TWR on one portfolio: same value under both methods, no monthly swings', () => {
    expect(buildInvestmentDashboardViewModel(seed, 7, 'twr').portfolioValue).toBe(
      buildInvestmentDashboardViewModel(seed, 7, 'simple').portfolioValue,
    )
    const series = twrSeries(seed, 7)
    for (let index = 1; index < series.length; index += 1) {
      expect(Math.abs(series[index] - series[index - 1])).toBeLessThan(10)
    }
  })

  // The opening is 111 × 82,40 € = 9.146,40 € and 19 purchases of 300 € follow it: 14.846,40 €.
  it('what went into each position is its units at their average price', () => {
    const positions = buildAccountPositions(seed, 7, { quotes: true })
    expect(positions.find(({ symbol }) => symbol === 'SWDA')?.invested).toBe(14846.4)
    for (const { units, averagePrice, invested } of positions) {
      expect(units * averagePrice!).toBeCloseTo(invested, 1)
    }
  })

  it('has an account with several instruments, so the demo shows the account → positions model', () => {
    const crypto = buildAccountPositions(seed, 7, { quotes: true }).filter(
      (position) => position.accountId === 'criptomonedas',
    )
    expect(crypto.map((position) => position.symbol).sort()).toEqual(['BTC', 'ETH'])
    expect(crypto.every((position) => position.priced && position.units > 0)).toBe(true)
  })
})
