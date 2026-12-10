import { createRequire } from 'node:module'
import { expect, type APIRequestContext, type Page } from '@playwright/test'
import { normalizeState } from '../../src/scripts/state'
import type { State } from '../../src/scripts/types'
import { projectSyncState } from '../../src/lib/client/state-projection'
import { FinanceTrackerPage } from './pages/FinanceTrackerPage'
import { categoryEmojiKey } from '../../src/scripts/category-emoji'
import { monthFromISO } from '../../src/scripts/utils'

const require = createRequire(import.meta.url)
const seed = normalizeState(require('../../src/data/seed.json'))

function buildSeedExport(seed: State) {
  const currency = seed.currency
  const accountIds = new Set(
    [...seed.accounts, ...seed.investmentAssets, ...seed.liabilities].map((a) => a.id),
  )
  const accounts = [
    ...seed.accounts.map((account) => ({ ...account, kind: 'cash' })),
    ...seed.investmentAssets.map((account) => ({ ...account, kind: 'investment' })),
    ...seed.liabilities.map((account) => ({ ...account, kind: 'liability' })),
  ].map((account) => ({
    id: account.id,
    legacyId: account.id,
    name: account.name,
    kind: account.kind,
    currency,
    openingBalance: account.openingBalance,
    isArchived: false,
  }))

  const categories = [
    ...seed.incomeCategories.map((name, sortOrder) => ({ name, kind: 'income', sortOrder })),
    ...seed.expenseCategories.map((name, sortOrder) => ({ name, kind: 'expense', sortOrder })),
    ...seed.investmentCategories.map((name, sortOrder) => ({
      name,
      kind: 'investment',
      sortOrder,
    })),
  ].map((category, index) => ({
    ...category,
    id: `seed-category-${index}`,
    legacyId: null,
    emoji:
      seed.categoryEmojis[
        categoryEmojiKey(category.kind as 'income' | 'expense' | 'investment', category.name)
      ],
  }))
  const categoryIds = new Map(
    categories.map((category) => [`${category.kind}:${category.name}`, category.id]),
  )

  // La normalización sintetiza las celdas de la categoría de ahorro por
  // defecto (#604), pero el export de la semilla no la lleva como categoría:
  // esas celdas no tienen destino en la importación y se omiten aquí.
  const budgetEntries = Object.entries(seed.budget).flatMap(([kind, byCategory]) =>
    Object.entries(byCategory).flatMap(([name, amounts]) => {
      const categoryId = categoryIds.get(`${kind}:${name}`)
      if (!categoryId) return []
      return amounts.map((amount, month) => ({
        legacyId: null,
        categoryId,
        year: seed.year,
        month: month + 1,
        amount,
        currency,
      }))
    }),
  )

  const wealthSnapshots = Object.values(seed.snapshots).map((snapshot) => ({
    id: `seed-snapshot-${snapshot.month}`,
    legacyId: null,
    snapshotDate: `${seed.year}-${String(snapshot.month).padStart(2, '0')}-01`,
    year: seed.year,
    month: snapshot.month,
    balances: Object.entries({
      ...snapshot.accounts,
      ...snapshot.investments,
      ...snapshot.liabilities,
    })
      .filter(([id]) => accountIds.has(id))
      .map(([accountId, balance]) => ({
        accountId,
        balance,
        currency,
      })),
  }))

  return {
    format: 'finance-tracker/export',
    exportedAt: '2026-01-01T00:00:00.000Z',
    userId: 'e2e-seed',
    settings: {
      currency,
      dashboardLayout: seed.dashboardLayout,
      investmentGrouping: seed.investmentGrouping,
      stockeventsEnabled: seed.stockEvents.enabled,
      stockeventsTradesToCash: seed.stockEvents.tradesToCash,
    },
    accounts,
    categories,
    twrLiquidityAccounts: seed.twrLiquidityAccountIds
      .filter((id) => accountIds.has(id))
      .map((accountId) => ({ accountId })),
    transactions: seed.transactions
      .filter((t) => accountIds.has(t.accountId))
      .map((transaction) => ({
        id: transaction.id,
        legacyId: transaction.id,
        accountId: transaction.accountId,
        categoryId: categoryIds.get(`${transaction.type}:${transaction.category}`) ?? null,
        type: transaction.type,
        date: transaction.date,
        description: transaction.description,
        amount: transaction.amount,
        currency,
        declared: transaction.declared,
        time: transaction.time,
        accountingMonth:
          monthFromISO(transaction.date) === transaction.month ? null : transaction.month,
        remoteOperation: transaction.remoteOperation,
        operation: transaction.side
          ? {
              side: transaction.side,
              symbol: transaction.symbol,
              units: transaction.units,
              unitPrice: transaction.unitPrice,
              fee: transaction.fee,
            }
          : null,
      })),
    subscriptions: seed.subscriptions.map((s) => ({
      ...s,
      legacyId: s.id,
      categoryId: categoryIds.get(`expense:${s.category}`),
      isActive: s.active,
      currency,
    })),
    recurringRules: seed.recurringRules.map((r) => ({
      ...r,
      legacyId: r.id,
      name: r.description,
      categoryId: categoryIds.get(`${r.type}:${r.category}`),
      nextRunDate: r.nextOccurrenceDate,
      status: r.active ? 'active' : 'paused',
      currency,
    })),
    pendingMovements: seed.pendingMovements.map((p) => ({
      ...p,
      legacyId: p.id,
      recurringRuleId: p.ruleId,
      categoryId: categoryIds.get(`${p.type}:${p.category}`),
      dueDate: p.occurrenceDate,
      currency,
    })),
    budgetEntries,
    goals: Object.entries(seed.goals).map(([key, goal]) => ({
      legacyId: null,
      key,
      ...goal,
      currency,
    })),
    wealthSnapshots,
    contributions: seed.contributions.map((contribution) => ({
      ...contribution,
      legacyId: contribution.id,
      currency,
      allocations: (contribution.flowAllocations ?? [])
        .filter((a) => accountIds.has(a.accountId))
        .map((allocation) => ({
          accountId: allocation.accountId,
          amount: allocation.amount,
          currency,
        })),
    })),
    userInstruments: seed.instruments.map((i) => ({
      instrumentId: i.id,
      alias: i.investmentAssetId,
      quoteConfig: {
        type: i.type,
        symbol: i.symbol,
        market: i.market,
        currency: i.currency,
        provider: i.provider,
        active: i.active,
      },
    })),
    stockeventsSymbolMappings: seed.stockEvents.symbolMappings.map((m) => ({
      ...m,
      legacyId: m.symbol,
      stockeventsSymbol: m.targetSymbol || m.symbol,
    })),
    stockeventsCashMappings: seed.stockEvents.cashMappings,
    stockeventsCashSyncEntries: seed.stockEvents.cashSyncEntries,
  }
}

const seedExport = buildSeedExport(seed)

/** Headers for direct test API writes, matching the client's authenticated sync request. */
export async function syncTestHeaders(
  request: APIRequestContext,
  email: string,
): Promise<Record<string, string>> {
  const response = await request.get('/api/session', {
    headers: { 'X-Test-User-Email': email },
  })
  expect(response.ok(), await response.text()).toBe(true)
  const { user } = (await response.json()) as { user: { id: string } }
  return {
    'X-Test-User-Email': email,
    'X-Finance-User-Id': user.id,
  }
}

/** Restores the app's existing finance scenario through the supported backup import API. */
export async function seedSyncUser(request: APIRequestContext, email: string): Promise<void> {
  const response = await request.post('/api/data/import?mode=replace', {
    headers: { 'X-Test-User-Email': email },
    data: seedExport,
  })
  expect(response.ok(), await response.text()).toBe(true)
  expect((await response.json()).skipped).toEqual({})
}

/** Reads the same bootstrap contract the authenticated application consumes. */
export async function readScenarioState(page: Page): Promise<State> {
  await new FinanceTrackerPage(page).waitForSync()
  const response = await page.request.get('/api/bootstrap')
  expect(response.ok()).toBe(true)
  return projectSyncState(await response.json())
}

/** Installs scenario edits through the existing backup contract, then reloads the app. */
export async function editScenarioState(page: Page, edit: (state: State) => void): Promise<void> {
  const state = await readScenarioState(page)
  edit(state)
  const response = await page.request.post('/api/data/import?mode=replace', {
    data: buildSeedExport(state),
  })
  expect(response.ok(), await response.text()).toBe(true)
  expect((await response.json()).skipped).toEqual({})
  await new FinanceTrackerPage(page).reload()
}

/**
 * Gives Fondos Indexados a position: VWCE, 10 titles bought in January at 100 € and 5 more in
 * February at 110 €. Opens the app on the cover of Inversión afterwards.
 */
export async function holdVwceInFondos(page: Page): Promise<void> {
  await editScenarioState(page, (state) => {
    state.instruments = [
      {
        id: 'e2e-vwce',
        investmentAssetId: 'fondos-indexados',
        type: 'etf',
        symbol: 'VWCE',
        market: 'XETRA',
        currency: 'EUR',
        provider: 'yahoo',
        active: true,
      },
    ]
    state.transactions.push(
      ...(
        [
          ['e2e-buy-1', '2026-01-12', 1, 10, 100],
          ['e2e-buy-2', '2026-02-12', 2, 5, 110],
        ] as const
      ).map(([id, date, month, units, unitPrice]) => ({
        id,
        date,
        month,
        type: 'investment' as const,
        accountId: state.accounts[0].id,
        category: 'Fondos Indexados',
        description: `Compra ${units} VWCE`,
        amount: units * unitPrice,
        side: 'buy' as const,
        units,
        unitPrice,
        symbol: 'VWCE',
        instrumentId: 'e2e-vwce',
      })),
    )
  })
}
