import { describe, expect, it } from 'vitest'

import { buildDemoSeed } from '../../src/data/demo-seed'
import demoBootstrap from '../../src/data/demo-bootstrap.json'
import { demoBootstrapAt } from '../../src/lib/client/demo-bootstrap'
import { parseSyncBootstrap } from '../../src/lib/client/sync-read-model'
import { projectSyncState } from '../../src/lib/client/state-projection'
import type { State } from '../../src/scripts/types'
import { isValidISODate } from '../../src/scripts/utils'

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
})

/** La demo abierta ese día, al mediodía. */
function demoOn(today: string): State {
  const now = new Date(`${today}T12:00:00`)
  return projectSyncState(
    parseSyncBootstrap(demoBootstrapAt(demoBootstrap, now)),
    now.getFullYear(),
  )
}

const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000

describe.each([
  '2026-12-24',
  '2026-12-31',
  '2027-01-01',
  '2027-01-02',
  '2027-03-31',
  '2027-06-15',
  '2028-02-29',
])('la demo abierta el %s', (today) => {
  const state = demoOn(today)
  const month = today.slice(0, 7)
  const monthOf = (row: { year: number; month: number }) =>
    `${row.year}-${String(row.month).padStart(2, '0')}`

  it('llega hasta hoy, sin nada apuntado en el futuro', () => {
    const dates = state.transactions.map((transaction) => transaction.date).toSorted()
    expect(dates.filter((date) => !isValidISODate(date))).toEqual([])
    expect(dates.at(-1)! <= today).toBe(true)
    expect(daysBetween(dates.at(-1)!, today)).toBeLessThanOrEqual(7)
    expect(state.contributions.filter((row) => row.date > today)).toEqual([])
    expect(state.wealthSnapshots.map(monthOf).filter((closed) => closed >= month)).toEqual([])
    expect(new Set(Object.values(state.quotes).map((quote) => quote.timestamp))).toEqual(
      new Set([new Date(`${today}T12:00:00`).toISOString()]),
    )
  })

  it('tiene el plan del año entero y el año anterior completo para comparar', () => {
    const monthsOf = (rows: Array<{ year: number; month: number }>, year: number) =>
      new Set(rows.filter((row) => row.year === year).map((row) => row.month)).size
    const lastYear = state.year - 1

    expect(monthsOf(state.budgetCells, state.year)).toBe(12)
    expect(monthsOf(state.wealthSnapshots, lastYear)).toBe(12)
    expect(monthsOf(state.wealthSnapshots, state.year)).toBe(Number(today.slice(5, 7)) - 1)
    expect(
      new Set(
        state.transactions
          .filter((transaction) => transaction.date.startsWith(`${lastYear}-`))
          .map((transaction) => transaction.month),
      ).size,
    ).toBe(12)
    expect(Math.min(...state.goals.map((goal) => goal.targetYear!))).toBe(state.year)
  })

  it('no deja reglas ni suscripciones pendientes, y su última vez está apuntada', () => {
    for (const rule of state.recurringRules) {
      expect(rule.nextOccurrenceDate! > today).toBe(true)
      expect(daysBetween(today, rule.nextOccurrenceDate!)).toBeLessThanOrEqual(31)
      expect(
        state.transactions.some(
          (transaction) =>
            transaction.date === rule.lastExecutionDate &&
            transaction.description === rule.description,
        ),
      ).toBe(true)
    }
    for (const subscription of state.subscriptions) {
      expect(subscription.startDate < today).toBe(true)
      expect(subscription.nextChargeDate > today).toBe(true)
      expect(subscription.nextChargeDate.slice(8)).toBe(subscription.startDate.slice(8))
    }
  })
})
