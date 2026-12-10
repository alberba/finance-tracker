import { describe, expect, it } from 'vitest'

import { buildDemoSeed } from '../../src/data/demo-seed'
import demoBootstrap from '../../src/data/demo-bootstrap.json'
import { projectSyncState } from '../../src/lib/client/state-projection'
import { normalizeState } from '../../src/scripts/state'
import type { State } from '../../src/scripts/types'

/**
 * El bootstrap de ejemplo del demo debe proyectar los mismos datos visibles
 * que la semilla demo actual (#606); si diverge, la demo deja de mostrar lo
 * que mostraba sin que ningún otro test se entere.
 */
const DEMO_SEED_NOW = new Date('2026-12-10T10:00:00.000Z')

function visibleState(state: State) {
  return {
    accounts: state.accounts,
    investmentAssets: state.investmentAssets,
    liabilities: state.liabilities,
    categories: [...state.categories].sort(
      (a, b) =>
        ['income', 'expense', 'saving', 'investment'].indexOf(a.kind) -
          ['income', 'expense', 'saving', 'investment'].indexOf(b.kind) ||
        a.sortOrder - b.sortOrder,
    ),
    transactions: state.transactions.map((transaction) => ({
      id: transaction.id,
      date: transaction.date,
      month: transaction.month,
      type: transaction.type,
      accountId: transaction.accountId,
      destinationAccountId: transaction.destinationAccountId ?? null,
      categoryId: transaction.categoryId,
      description: transaction.description,
      amount: transaction.amount,
      declared: transaction.declared,
      symbol: transaction.symbol ?? null,
      instrumentId: transaction.instrumentId ?? null,
      side: transaction.side ?? null,
      units: transaction.units ?? null,
      unitPrice: transaction.unitPrice ?? null,
    })),
    subscriptions: state.subscriptions,
    snapshots: state.snapshots,
    budget: state.budget,
    goals: state.goals,
    savingGoals: state.savingGoals,
    contributions: state.contributions.map((contribution) => ({
      id: contribution.id,
      date: contribution.date,
      amount: contribution.amount,
      portfolioDate: contribution.portfolioDate,
      portfolioValue: contribution.portfolioValue,
      flow: contribution.flow,
      flowAllocations: contribution.flowAllocations,
    })),
    instruments: state.instruments.map((instrument) => ({
      id: instrument.id,
      investmentAssetId: instrument.investmentAssetId,
      type: instrument.type,
      symbol: instrument.symbol,
      market: instrument.market,
      currency: instrument.currency,
      provider: instrument.provider,
      active: instrument.active,
      openingUnits: instrument.openingUnits,
    })),
    quotes: Object.fromEntries(
      Object.entries(state.quotes).map(([id, quote]) => [
        id,
        { price: quote.price, currency: quote.currency, previousClose: quote.previousClose },
      ]),
    ),
    recurringRules: state.recurringRules,
    pendingMovements: state.pendingMovements,
    currency: state.currency,
    year: state.year,
  }
}

describe('bootstrap de ejemplo del demo', () => {
  const expected = normalizeState(buildDemoSeed(DEMO_SEED_NOW))
  const projected = projectSyncState(JSON.parse(JSON.stringify(demoBootstrap)), expected.year)

  it('proyecta los mismos datos visibles que la semilla demo', () => {
    expect(visibleState(projected)).toEqual(visibleState(expected))
  })
})
