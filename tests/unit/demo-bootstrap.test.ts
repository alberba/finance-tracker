import { describe, expect, it } from 'vitest'

import { buildDemoSeed } from '../../src/data/demo-seed'
import demoBootstrap from '../../src/data/demo-bootstrap.json'
import { demoBootstrapAt } from '../../src/lib/client/demo-bootstrap'
import { parseSyncBootstrap } from '../../src/lib/client/sync-read-model'
import { projectSyncState } from '../../src/lib/client/state-projection'
import { buildSavingGoals } from '../../src/domain/goals/view-model'
import { materializeDueSubscriptions } from '../../src/domain/subscriptions/schedule'
import type { State } from '../../src/domain/model'

/**
 * El bootstrap de ejemplo del demo debe proyectar los mismos datos visibles
 * que la semilla demo actual (#606); si diverge, la demo deja de mostrar lo
 * que mostraba sin que ningún otro test se entere.
 */
const DEMO_SEED_NOW = new Date(2026, 11, 31, 10)

/**
 * The sync `version` (and budget row ids) ride on the projected entities
 * since #624 but are not visible data: the seed has none to compare against,
 * so the visible reading drops them.
 */
function withoutSyncIdentity<T extends { version?: number }>(entity: T): Omit<T, 'version'> {
  const { version: _version, ...rest } = entity
  void _version
  return rest
}

function visibleState(state: State) {
  return {
    accounts: state.accounts.map(withoutSyncIdentity),
    categories: [...state.categories]
      .sort(
        (a, b) =>
          ['income', 'expense', 'saving', 'investment'].indexOf(a.kind) -
            ['income', 'expense', 'saving', 'investment'].indexOf(b.kind) ||
          a.sortOrder - b.sortOrder,
      )
      .map(withoutSyncIdentity),
    transactions: [...state.transactions]
      .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
      .map((transaction) => ({
        id: transaction.id,
        date: transaction.date,
        month: transaction.month,
        type: transaction.type,
        accountId: transaction.accountId,
        destinationAccountId: transaction.destinationAccountId ?? null,
        categoryId: transaction.categoryId,
        description: transaction.description,
        amount: transaction.amount,
        declared: transaction.declared ?? false,
        symbol: transaction.symbol ?? null,
        instrumentId: transaction.instrumentId ?? null,
        side: transaction.side ?? null,
        units: transaction.units ?? null,
        unitPrice: transaction.unitPrice ?? null,
      })),
    subscriptions: state.subscriptions.map(withoutSyncIdentity),
    wealthSnapshots: [...state.wealthSnapshots]
      .sort((a, b) => a.year - b.year || a.month - b.month)
      .map(withoutSyncIdentity),
    budgetCells: [...state.budgetCells]
      .sort(
        (a, b) => a.year - b.year || a.month - b.month || a.categoryId.localeCompare(b.categoryId),
      )
      .map((cell) => {
        const { id: _id, version: _version, ...visible } = cell
        void _id
        void _version
        return visible
      }),
    goals: state.goals.map(withoutSyncIdentity),
    contributions: [...state.contributions]
      .sort((a, b) => (a.portfolioDate || a.date).localeCompare(b.portfolioDate || b.date))
      .map((contribution) => ({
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
      type: instrument.type,
      symbol: instrument.symbol,
      market: instrument.market,
      currency: instrument.currency,
      provider: instrument.provider ?? null,
      active: instrument.active,
    })),
    quotes: Object.fromEntries(
      Object.entries(state.quotes).map(([id, quote]) => [
        id,
        { price: quote.price, currency: quote.currency, previousClose: quote.previousClose },
      ]),
    ),
    recurringRules: state.recurringRules.map(withoutSyncIdentity),
    pendingMovements: state.pendingMovements.map(withoutSyncIdentity),
    currency: state.currency,
    year: state.year,
  }
}

describe('bootstrap de ejemplo del demo', () => {
  const expected = buildDemoSeed(DEMO_SEED_NOW)
  const projected = projectSyncState(
    parseSyncBootstrap(demoBootstrapAt(demoBootstrap, DEMO_SEED_NOW)),
    expected.year,
  )

  it('proyecta los mismos datos visibles que la semilla demo', () => {
    expect(visibleState(projected)).toEqual(visibleState(expected))
  })

  it.each([
    ['2026-12-27', 60.88, 3600],
    ['2027-01-01', 0, 1800],
    ['2027-01-15', 25.98, 1950],
  ])(
    'el %s cada suscripción tiene un solo cargo por vencimiento y los objetivos su ahorro',
    (today, chargedThisMonth, saved) => {
      const now = new Date(`${today}T10:00:00`)
      const state = projectSyncState(
        parseSyncBootstrap(demoBootstrapAt(demoBootstrap, now)),
        now.getFullYear(),
      )
      const spent = state.transactions
        .filter((tx) => tx.categoryId === 'demo-category-expense-5')
        .filter((tx) => tx.date.startsWith(today.slice(0, 7)))
        .reduce((sum, tx) => sum + tx.amount, 0)

      expect(spent).toBeCloseTo(chargedThisMonth, 2)
      expect(buildSavingGoals(state).map((goal) => goal.saved)).toEqual([saved, saved])
      // Vuelve a pedir los vencimientos ya cobrados: ninguno se apunta dos veces.
      for (const subscription of state.subscriptions)
        subscription.nextChargeDate = subscription.startDate
      expect(materializeDueSubscriptions(state, today).generatedCount).toBe(0)
    },
  )
})
