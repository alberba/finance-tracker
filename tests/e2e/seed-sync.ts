import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { expect, type APIRequestContext, type Page } from '@playwright/test'
import { DEFAULT_INVESTMENT_GROUPING } from '../../src/domain/investment/grouping-preference'
import type { State } from '../../src/domain/model'
import { parseSyncBootstrap } from '../../src/lib/client/sync-read-model'
import { projectSyncState } from '../../src/lib/client/state-projection'
import { FinanceTrackerPage } from './pages/FinanceTrackerPage'
import { monthFromISO } from '../../src/lib/dates'

const require = createRequire(import.meta.url)
const seedJson = require('../fixtures/seed.json') as Partial<State> & {
  transactions: Array<State['transactions'][number]>
  contributions: Array<State['contributions'][number]>
}

/**
 * The Excel seed is a partial State: the collections it doesn't carry are
 * empty, and each movement and contribution takes the defaults the export
 * builder below reads (declared, flow source). There is no completion pass
 * after this — the seed is test input, written whole here.
 */
const seed: State = {
  dashboardLayout: seedJson.dashboardLayout ?? null,
  investmentGrouping: seedJson.investmentGrouping ?? DEFAULT_INVESTMENT_GROUPING,
  onboardingPresented: false,
  onboardingDismissed: false,
  onboardingCompleted: false,
  onboardingStep: 0,
  tourDesktopSeen: false,
  tourMobileSeen: false,
  theme: null,
  year: seedJson.year ?? new Date().getFullYear(),
  currency: seedJson.currency ?? 'EUR',
  twrLiquidityAccountIds: seedJson.twrLiquidityAccountIds ?? [],
  accounts: seedJson.accounts ?? [],
  categories: seedJson.categories ?? [],
  transactions: (seedJson.transactions ?? []).map((transaction) => ({
    declared: false,
    ...transaction,
  })),
  subscriptions: seedJson.subscriptions ?? [],
  wealthSnapshots: seedJson.wealthSnapshots ?? [],
  budgetCells: seedJson.budgetCells ?? [],
  goals: seedJson.goals ?? [],
  contributions: (seedJson.contributions ?? []).map((contribution) => ({
    flowSource: 'allocations' as const,
    warnings: [] as string[],
    ...contribution,
  })),
  instruments: seedJson.instruments ?? [],
  quotes: seedJson.quotes ?? {},
  recurringRules: seedJson.recurringRules ?? [],
  pendingMovements: seedJson.pendingMovements ?? [],
  connectionAttention: [],
  stockEvents: seedJson.stockEvents ?? {
    enabled: false,
    apiKey: '',
    tradesToCash: false,
    symbolMappings: [],
    cashMappings: [],
    cashSyncEntries: [],
  },
}

function buildSeedExport(seed: State) {
  const currency = seed.currency
  const accountIds = new Set(seed.accounts.map((a) => a.id))
  const accounts = seed.accounts.map((account) => ({
    id: account.id,
    name: account.name,
    kind: account.kind,
    currency,
    openingBalance: account.openingBalance,
    openingYear: account.openingYear,
    isArchived: false,
  }))

  const categories = seed.categories.map((category) => ({
    id: category.id,
    name: category.name,
    kind: category.kind,
    sortOrder: category.sortOrder,
    emoji: category.emoji ?? undefined,
  }))
  const knownCategoryIds = new Set(categories.map((category) => category.id))
  const categoryIdFor = (categoryId: string | null): string | null =>
    categoryId && knownCategoryIds.has(categoryId) ? categoryId : null

  // Las celdas cuya categoría no forma parte del export se omiten: no
  // tienen destino en la importación.
  const budgetEntries = seed.budgetCells.flatMap((cell) => {
    const categoryId = categoryIdFor(cell.categoryId)
    if (!categoryId) return []
    return [
      {
        categoryId,
        year: cell.year,
        month: cell.month,
        amount: cell.amount,
        currency,
      },
    ]
  })

  const wealthSnapshots = seed.wealthSnapshots.map((snapshot) => ({
    id: snapshot.id,
    snapshotDate: `${snapshot.year}-${String(snapshot.month).padStart(2, '0')}-01`,
    year: snapshot.year,
    month: snapshot.month,
    balances: Object.entries(snapshot.balances)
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
        accountId: transaction.accountId,
        categoryId: categoryIdFor(transaction.categoryId),
        type: transaction.type,
        date: transaction.date,
        description: transaction.description,
        amount: transaction.amount,
        currency,
        declared: transaction.declared,
        time: transaction.time,
        accountingMonth:
          monthFromISO(transaction.date) === transaction.month ? null : transaction.month,
        destinationAccountId:
          transaction.destinationAccountId && accountIds.has(transaction.destinationAccountId)
            ? transaction.destinationAccountId
            : null,
        operation: transaction.side
          ? {
              side: transaction.side,
              instrumentId: transaction.instrumentId,
              units: transaction.units,
              unitPrice: transaction.unitPrice,
              fee: transaction.fee,
            }
          : null,
      })),
    subscriptions: seed.subscriptions.map((s) => ({
      ...s,
      categoryId: categoryIdFor(s.categoryId),
      isActive: s.active,
      currency,
    })),
    recurringRules: seed.recurringRules.map((r) => ({
      ...r,
      name: r.description,
      categoryId: categoryIdFor(r.categoryId),
      nextRunDate: r.nextOccurrenceDate,
      status: r.active ? 'active' : 'paused',
      currency,
    })),
    pendingMovements: seed.pendingMovements.map((p) => ({
      ...p,
      recurringRuleId: p.ruleId,
      categoryId: categoryIdFor(p.categoryId),
      dueDate: p.occurrenceDate,
      currency,
    })),
    budgetEntries,
    goals: seed.goals.map((goal) => ({
      id: goal.id,
      key: goal.key,
      categoryId: goal.categoryId,
      name: goal.name,
      targetYear: goal.targetYear ?? null,
      targetMonth: goal.targetMonth ?? null,
      monthlyAmount: goal.monthlyAmount ?? null,
      targetAmount: goal.targetAmount,
      currency,
    })),
    wealthSnapshots,
    contributions: seed.contributions.map((contribution) => ({
      ...contribution,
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
    })),
    instruments: seed.instruments.map((i) => ({
      id: i.id,
      symbol: i.symbol,
      normalizedSymbol: i.symbol.toUpperCase(),
      market: i.market,
      provider: i.provider ?? null,
      quoteSymbol: i.quoteSymbol ?? null,
      assetClass: i.type,
      currency: i.currency,
    })),
    stockeventsSymbolMappings: seed.stockEvents.symbolMappings.map((m) => ({
      ...m,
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

/**
 * Turns Stock Events on, sending VWCE to a list as VWCE.XETRA. Never the real service: the page is told there is
 * a key, and there is none.
 */
export async function connectStockEvents(page: Page, email: string): Promise<void> {
  await page.route('**/api/integrations/stockevents', (route) =>
    route.fulfill({ json: { configured: true } }),
  )
  const seeded = await page.request.post('/api/sync', {
    headers: await syncTestHeaders(page.request, email),
    data: {
      commands: [
        {
          commandId: randomUUID(),
          action: 'settingsUpdate',
          patch: { stockeventsEnabled: true, stockeventsTradesToCash: true },
        },
        {
          commandId: randomUUID(),
          action: 'create',
          entityType: 'stockeventsMapping',
          data: {
            id: randomUUID(),
            stockeventsSymbol: 'VWCE.XETRA',
            sync: true,
            watchlistId: 'lista',
            hidden: false,
          },
        },
      ],
    },
  })
  expect((await seeded.json()).results).toMatchObject([
    { status: 'applied' },
    { status: 'applied' },
  ])
}

/** Empties the user's data through the API, with the setup wizard and the tour already behind. */
export async function resetUser(request: APIRequestContext, email: string): Promise<void> {
  const headers = await syncTestHeaders(request, email)
  const bootstrap = await request.get('/api/bootstrap', { headers })
  expect(bootstrap.ok(), await bootstrap.text()).toBe(true)
  const { revision } = (await bootstrap.json()) as { revision: number }
  const reset = await request.post('/api/state/reset', { headers, data: { revision } })
  expect(reset.ok(), await reset.text()).toBe(true)
  const completed = await request.post('/api/sync', {
    headers,
    data: {
      commands: [
        {
          commandId: randomUUID(),
          action: 'settingsUpdate',
          patch: {
            onboardingPresented: true,
            onboardingCompleted: true,
            tourDesktopSeen: true,
            tourMobileSeen: true,
          },
        },
      ],
    },
  })
  expect(completed.ok(), await completed.text()).toBe(true)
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

/**
 * Reads the same bootstrap contract the authenticated application consumes. The working year is not
 * in it: it is the one of the page's clock, which a spec may have fixed, not of this process's.
 */
export async function readScenarioState(page: Page): Promise<State> {
  await new FinanceTrackerPage(page).waitForSync()
  const response = await page.request.get('/api/bootstrap')
  expect(response.ok()).toBe(true)
  const year = await page.evaluate(() => new Date().getFullYear())
  return projectSyncState(parseSyncBootstrap(await response.json()), year)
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
        type: 'etf',
        symbol: 'VWCE',
        // Mercado propio: la semilla ya trae un VWCE de Xetra con sus compras.
        market: 'E2E',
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
        categoryId:
          state.categories.find(
            (category) => category.kind === 'investment' && category.name === 'Fondos Indexados',
          )?.id ?? null,
        description: `Compra ${units} VWCE`,
        destinationAccountId: state.accounts.find((a) => a.name === 'Fondos Indexados')!.id,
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

/** Adds March purchases, or sales with a negative amount, each in its category and account. */
export async function addTrades(
  page: Page,
  trades: ReadonlyArray<{ id: string; category: string; amount: number }>,
): Promise<void> {
  await page.goto('/movimientos')
  await editScenarioState(page, (state) => {
    const idOf = (items: ReadonlyArray<{ id: string; name: string; kind: string }>, name: string) =>
      items.find((item) => item.kind === 'investment' && item.name === name)!.id
    state.transactions.push(
      ...trades.map(({ id, category, amount }) => ({
        id,
        date: '2026-03-10',
        month: 3 as const,
        type: 'investment' as const,
        accountId: state.accounts[0].id,
        categoryId: idOf(state.categories, category),
        destinationAccountId: idOf(state.accounts, category),
        description: id,
        amount,
        side: amount < 0 ? ('sell' as const) : ('buy' as const),
        units: 1,
        unitPrice: Math.abs(amount),
        instrumentId: state.instruments[0].id,
      })),
    )
  })
}

/**
 * Three investment accounts to close March with, bought in January: «Bróker» holds 10 titles
 * of a share in euros, «Dólares» 10 of one in dollars and «Plan» a plan with no quote.
 */
export async function holdQuotedAndUnquoted(page: Page): Promise<void> {
  await editScenarioState(page, (state) => {
    const holdings = [
      { account: 'Bróker', symbol: 'AAA', currency: 'EUR', provider: 'yahoo' },
      { account: 'Dólares', symbol: 'BBB', currency: 'USD', provider: 'yahoo' },
      { account: 'Plan', symbol: 'PLAN', currency: 'EUR', provider: undefined },
    ]
    const investment = new Set(
      state.accounts.filter((account) => account.kind === 'investment').map(({ id }) => id),
    )
    state.accounts = state.accounts.filter(({ id }) => !investment.has(id))
    state.wealthSnapshots = state.wealthSnapshots.map((snapshot) => ({
      ...snapshot,
      balances: Object.fromEntries(
        Object.entries(snapshot.balances).filter(([id]) => !investment.has(id)),
      ),
    }))
    state.transactions = state.transactions.filter(
      ({ destinationAccountId }) => !investment.has(destinationAccountId ?? ''),
    )
    state.instruments = []
    for (const { account, symbol, currency, provider } of holdings) {
      const id = `e2e-${symbol.toLowerCase()}`
      state.accounts.push({
        kind: 'investment',
        id: `${id}-account`,
        name: account,
        openingBalance: 0,
      })
      state.instruments.push({
        id,
        type: 'stock',
        symbol,
        market: 'E2E',
        currency,
        ...(provider ? { provider } : {}),
        active: true,
      })
      state.transactions.push({
        id: `${id}-buy`,
        date: '2026-01-12',
        month: 1,
        type: 'investment',
        accountId: state.accounts[0].id,
        categoryId: null,
        description: `Compra ${symbol}`,
        destinationAccountId: `${id}-account`,
        amount: 1000,
        side: 'buy',
        units: 10,
        unitPrice: 100,
        symbol,
        instrumentId: id,
      })
    }
  })
}

/**
 * Over `holdQuotedAndUnquoted`, «Bróker» began the year with 400 € and no opening, and has two
 * purchases saved without titles besides the one with 10.
 */
export async function leaveTitlesOut(page: Page): Promise<void> {
  await editScenarioState(page, (state) => {
    state.accounts.find(({ name }) => name === 'Bróker')!.openingBalance = 400
    const bought = state.transactions.find(({ description }) => description === 'Compra AAA')!
    for (const [month, date] of [
      [1, '2026-01-20'],
      [2, '2026-02-20'],
    ] as const) {
      state.transactions.push({
        ...bought,
        id: `e2e-aaa-unitless-${month}`,
        date,
        month,
        description: `Aportación ${month}`,
        amount: 100,
        units: 0,
        unitPrice: 0,
      })
    }
  })
}

/** Answers the monthly closes of `holdQuotedAndUnquoted`: March at 120 € and at 130 $ × 0,9. */
export async function serveMarchCloses(page: Page): Promise<string[]> {
  const asked: string[] = []
  await page.route('**/api/market/closes?**', async (route) => {
    const symbol = new URL(route.request().url()).searchParams.get('symbol')!
    asked.push(symbol)
    await route.fulfill({
      json:
        symbol === 'AAA'
          ? { closes: [100, 100, 110, 120, 200], currency: 'EUR', splits: [] }
          : {
              closes: [100, 100, 110, 130, 200],
              currency: 'USD',
              rates: [1, 1, 1, 0.9, 0.5],
              lateRates: [],
              splits: [],
            },
    })
  })
  return asked
}

/** Moves one purchase of the seed's fund to a second instrument with the same symbol. */
export async function splitFundInstrument(page: Page): Promise<void> {
  await editScenarioState(page, (state) => {
    const fund = state.instruments.find(({ symbol }) => symbol === 'FNDX')!
    state.instruments.push({ ...fund, id: 'e2e-fndx-2', market: 'E2E', quoteSymbol: 'FNDX.E2E' })
    state.transactions.find((tx) => tx.instrumentId === fund.id)!.instrumentId = 'e2e-fndx-2'
  })
}
