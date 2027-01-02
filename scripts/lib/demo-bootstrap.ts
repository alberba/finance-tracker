/**
 * Convierte la semilla demo en el bootstrap de ejemplo versionado (#606).
 *
 * El resultado se escribe en `src/data/demo-bootstrap.json`: la plantilla de
 * dos años naturales completos que `demoBootstrapAt` lleva a la fecha de hoy
 * al cargar la demo. No hay que regenerarla cada año. El test `demo-bootstrap.test.ts` compara la proyección del
 * fichero con la semilla para que ambos no se separen.
 */
import { buildDemoSeed } from '../../src/data/demo-seed'
import { ALL_MONTHS, monthIndex } from '../../src/lib/month'
import { monthFromISO } from '../../src/lib/dates'
import { nestOperation, tradeDetailOf } from '../../src/domain/transactions/operation'
import type { BudgetType, State } from '../../src/domain/model'

/** El último día de la plantilla, para que traiga entero su último año. */
export const DEMO_BOOTSTRAP_DATE = '2026-12-31T10:00:00.000Z'

/** Las cotizaciones de cada mes del último año: la demo enseña la del mes en que se abre. */
function monthlyQuotes(): Array<State['quotes']> {
  const year = new Date(DEMO_BOOTSTRAP_DATE).getUTCFullYear()
  return ALL_MONTHS.map(
    (month) => buildDemoSeed(new Date(Date.UTC(year, monthIndex(month), 1, 10))).quotes,
  )
}

const CATEGORY_KIND_ORDER: BudgetType[] = ['income', 'expense', 'saving', 'investment']

export function buildDemoBootstrap(): Record<string, unknown> {
  const state = buildDemoSeed(new Date(DEMO_BOOTSTRAP_DATE))
  const quotesByMonth = monthlyQuotes()
  const currency = state.currency
  const accounts = state.accounts.map((account) => ({
    id: account.id,
    name: account.name,
    kind: account.kind,
    currency,
    openingBalance: account.openingBalance,
    openingYear: account.openingYear,
    isArchived: account.archived === true,
    version: 1,
  }))

  const knownCategoryIds = new Set(state.categories.map((category) => category.id))
  const categories = CATEGORY_KIND_ORDER.flatMap((kind) =>
    state.categories
      .filter((category) => category.kind === kind)
      .toSorted((a, b) => a.sortOrder - b.sortOrder)
      .map((category) => ({
        id: category.id,
        name: category.name,
        kind: category.kind,
        sortOrder: category.sortOrder,
        emoji: category.emoji ?? null,
        version: 1,
      })),
  )
  const categoryIdFor = (categoryId: string | null): string | null =>
    categoryId && knownCategoryIds.has(categoryId) ? categoryId : null

  const transactions = state.transactions.map((transaction) => {
    // The fila nests through the Operation module (#623); the demo seed's
    // zero defaults for a missing figure are the example's own, as before.
    const operation =
      transaction.type === 'investment' && transaction.side
        ? nestOperation({
            instrumentId: transaction.instrumentId ?? '',
            side: transaction.side,
            units: transaction.units ?? 0,
            unitPrice: transaction.unitPrice ?? 0,
            fee: transaction.fee ?? 0,
          })
        : undefined
    return {
      id: transaction.id,
      type: transaction.type,
      date: transaction.date,
      accountingMonth:
        transaction.month === monthFromISO(transaction.date) ? null : transaction.month,
      accountId: transaction.accountId,
      destinationAccountId: transaction.destinationAccountId ?? null,
      categoryId: categoryIdFor(transaction.categoryId),
      description: transaction.description,
      amount: transaction.amount,
      currency: transaction.movementCurrency ?? currency,
      declared: transaction.declared ?? false,
      time: transaction.time ?? null,
      subscriptionId: transaction.subscriptionId ?? null,
      subscriptionChargeDate: transaction.subscriptionChargeDate ?? null,
      tradeDetail: operation
        ? tradeDetailOf(operation, transaction.movementCurrency ?? currency)
        : null,
      version: 1,
    }
  })

  const subscriptions = state.subscriptions.map((subscription) => ({
    id: subscription.id,
    name: subscription.name,
    amount: subscription.amount,
    accountId: subscription.accountId,
    categoryId: categoryIdFor(subscription.categoryId),
    currency,
    frequency: subscription.frequency,
    startDate: subscription.startDate,
    nextChargeDate: subscription.nextChargeDate,
    isActive: subscription.active,
    version: 1,
  }))

  let budgetCounter = 0
  const budgetEntries = state.budgetCells.flatMap((cell) => {
    const categoryId = categoryIdFor(cell.categoryId)
    if (!categoryId) return []
    return [
      {
        id: `demo-budget-${(budgetCounter += 1)}`,
        categoryId,
        year: cell.year,
        month: cell.month,
        amount: cell.amount,
        currency,
        version: 1,
      },
    ]
  })

  const goals = state.goals.map((goal) => ({
    id: goal.id,
    key: goal.key,
    categoryId: categoryIdFor(goal.categoryId),
    name: goal.name,
    targetYear: goal.targetYear ?? null,
    targetMonth: goal.targetMonth ?? null,
    monthlyAmount: goal.monthlyAmount ?? null,
    targetAmount: goal.targetAmount,
    currency,
    version: 1,
  }))

  const wealthSnapshots = state.wealthSnapshots.map((snapshot) => ({
    id: snapshot.id,
    snapshotDate: `${snapshot.year}-${String(snapshot.month).padStart(2, '0')}-01`,
    year: snapshot.year,
    month: snapshot.month,
    balances: Object.entries(snapshot.balances).map(([accountId, balance]) => ({
      accountId,
      balance,
      currency,
    })),
    version: 1,
  }))

  const contributions = state.contributions.map((contribution) => ({
    id: contribution.id,
    date: contribution.date,
    amount: contribution.amount,
    portfolioDate: contribution.portfolioDate,
    portfolioValue: contribution.portfolioValue,
    flow: contribution.flow,
    currency,
    allocations: (contribution.flowAllocations ?? []).map((allocation) => ({
      accountId: allocation.accountId,
      amount: allocation.amount,
    })),
    version: 1,
  }))

  const recurringRules = state.recurringRules.map((rule) => ({
    id: rule.id,
    type: rule.type,
    accountId: rule.accountId,
    destinationAccountId: rule.destinationAccountId ?? null,
    categoryId: categoryIdFor(rule.categoryId),
    name: rule.description,
    amount: rule.amount,
    currency,
    instrumentId: rule.instrumentId ?? null,
    side: rule.side ?? null,
    units: rule.units ?? null,
    unitPrice: rule.unitPrice ?? null,
    fee: rule.fee ?? null,
    time: rule.time ?? null,
    frequency: rule.frequency,
    interval: rule.interval,
    startDate: rule.startDate,
    endDate: rule.endDate,
    status: rule.active ? 'active' : 'paused',
    lastExecutionDate: rule.lastExecutionDate,
    nextRunDate: rule.nextOccurrenceDate,
    version: 1,
  }))

  const userInstruments = state.instruments.map((instrument) => ({
    id: `user-${instrument.id}`,
    instrumentId: instrument.id,
    version: 1,
  }))
  const instruments = state.instruments.map((instrument) => {
    return {
      id: instrument.id,
      symbol: instrument.symbol,
      normalizedSymbol: instrument.symbol.toUpperCase(),
      assetClass: instrument.type,
      currency: instrument.currency,
      provider: instrument.provider ?? null,
      quoteSymbol: instrument.quoteSymbol ?? null,
      market: instrument.market,
      userInstrument: {
        id: `user-${instrument.id}`,
      },
      quotes: quotesByMonth.map(({ [instrument.id]: quote }) => ({
        price: quote.price,
        currency: quote.currency,
        quotedAt: quote.timestamp,
        previousClose: quote.previousClose,
        changePercent: quote.changePercent,
      })),
    }
  })

  const flag = (value: boolean): number => (value ? 1 : 0)

  return {
    revision: 0,
    settings: {
      version: 1,
      currency,
      onboardingPresented: flag(state.onboardingPresented),
      onboardingDismissed: flag(state.onboardingDismissed),
      onboardingCompleted: flag(state.onboardingCompleted),
      onboardingStep: state.onboardingStep,
      tourDesktopSeen: flag(state.tourDesktopSeen),
      tourMobileSeen: flag(state.tourMobileSeen),
      theme: state.theme,
      dashboardLayout: state.dashboardLayout,
      investmentGrouping: state.investmentGrouping,
      stockeventsEnabled: flag(state.stockEvents.enabled),
      stockeventsTradesToCash: flag(state.stockEvents.tradesToCash ?? false),
    },
    accounts,
    categories,
    transactions,
    subscriptions,
    recurringRules,
    pendingMovements: [],
    budgetEntries,
    goals,
    wealthSnapshots,
    contributions,
    userInstruments,
    instruments,
    twrLiquidityAccounts: state.twrLiquidityAccountIds.map((accountId) => ({ accountId })),
    stockeventsSymbolMappings: [],
    stockeventsCashMappings: [],
    stockeventsCashSyncEntries: [],
    integrationConnections: [],
    providerOperations: [],
    movementLinks: [],
  }
}
