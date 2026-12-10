/**
 * Convierte la semilla demo en el bootstrap de ejemplo versionado (#606).
 *
 * Es una conversión de una sola vez: el resultado se escribe en
 * `src/data/demo-bootstrap.json` y el demo arranca de ahí sin convertir en
 * cada arranque. El test `demo-bootstrap.test.ts` compara la proyección del
 * fichero con la semilla para que ambos no se separen.
 */
import { monthFromISO } from '../../src/scripts/utils'
import type { BudgetType, State } from '../../src/scripts/types'

/** Fecha fija del ejemplo: la misma que compara el test del bootstrap. */
export const DEMO_BOOTSTRAP_DATE = '2026-12-10T10:00:00.000Z'

const CATEGORY_KIND_ORDER: BudgetType[] = ['income', 'expense', 'saving', 'investment']

export function buildDemoBootstrap(state: State): Record<string, unknown> {
  const currency = state.currency
  const accountKinds = [
    ...state.accounts.map((account) => ({ ...account, kind: 'cash' })),
    ...state.investmentAssets.map((account) => ({ ...account, kind: 'investment' })),
    ...state.liabilities.map((account) => ({ ...account, kind: 'liability' })),
  ]
  const accounts = accountKinds.map((account) => ({
    id: account.id,
    legacyId: account.id,
    name: account.name,
    kind: account.kind,
    currency,
    openingBalance: account.openingBalance,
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
        legacyId: null,
        name: category.name,
        kind: category.kind,
        sortOrder: category.sortOrder,
        emoji: category.emoji ?? null,
        version: 1,
      })),
  )
  const categoryIdFor = (categoryId: string | null): string | null =>
    categoryId && knownCategoryIds.has(categoryId) ? categoryId : null

  const transactions = state.transactions.map((transaction) => ({
    id: transaction.id,
    legacyId: transaction.id,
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
    tradeDetail:
      transaction.type === 'investment' && transaction.side
        ? {
            symbol: transaction.symbol ?? null,
            instrumentId: transaction.instrumentId ?? null,
            side: transaction.side,
            quantity: String(transaction.units ?? 0),
            price: transaction.unitPrice ?? 0,
            fee: transaction.fee ?? 0,
            currency: transaction.movementCurrency ?? currency,
          }
        : null,
    version: 1,
  }))

  const subscriptions = state.subscriptions.map((subscription) => ({
    id: subscription.id,
    legacyId: subscription.id,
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
  const budgetEntries = (
    Object.entries(state.budget) as Array<[BudgetType, State['budget'][BudgetType]]>
  ).flatMap(([, byCategory]) =>
    Object.entries(byCategory).flatMap(([categoryIdKey, amounts]) => {
      const categoryId = categoryIdFor(categoryIdKey)
      if (!categoryId) return []
      return amounts.map((amount, month) => ({
        id: `demo-budget-${(budgetCounter += 1)}`,
        legacyId: null,
        categoryId,
        year: state.year,
        month: month + 1,
        amount,
        currency,
        version: 1,
      }))
    }),
  )

  const goals = [
    ...Object.entries(state.goals).map(([key, goal]) => ({
      id: `demo-goal-${key}`,
      legacyId: null,
      key,
      name: goal.name,
      targetYear: goal.targetYear,
      targetAmount: goal.targetAmount,
      currency,
      version: 1,
    })),
    ...state.savingGoals.map((goal) => ({
      id: goal.id,
      legacyId: goal.id,
      categoryId: categoryIdFor(goal.categoryId),
      name: goal.name,
      targetYear: goal.targetYear ?? null,
      targetMonth: goal.targetMonth ?? null,
      monthlyAmount: goal.monthlyAmount ?? null,
      targetAmount: goal.targetAmount,
      currency,
      version: 1,
    })),
  ]

  const wealthSnapshots = Object.values(state.snapshots).map((snapshot) => ({
    id: `demo-snapshot-${snapshot.month}`,
    legacyId: null,
    snapshotDate: `${state.year}-${String(snapshot.month).padStart(2, '0')}-01`,
    year: state.year,
    month: snapshot.month,
    balances: [
      ...Object.entries(snapshot.accounts).map(([accountId, balance]) => ({
        accountId,
        balance,
        currency,
      })),
      ...Object.entries(snapshot.investments).map(([accountId, balance]) => ({
        accountId,
        balance,
        currency,
      })),
      ...Object.entries(snapshot.liabilities).map(([accountId, balance]) => ({
        accountId,
        balance,
        currency,
      })),
    ],
    version: 1,
  }))

  const contributions = state.contributions.map((contribution) => ({
    id: contribution.id,
    legacyId: contribution.id,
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
    legacyId: rule.id,
    type: rule.type,
    accountId: rule.accountId,
    destinationAccountId: rule.destinationAccountId ?? null,
    categoryId: categoryIdFor(rule.categoryId),
    name: rule.description,
    amount: rule.amount,
    currency,
    symbol: rule.symbol ?? null,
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
    id: instrument.id,
    instrumentId: instrument.id,
    alias: instrument.investmentAssetId,
    version: 1,
  }))
  const instruments = state.instruments.map((instrument) => {
    const quote = state.quotes[instrument.id]
    return {
      id: instrument.id,
      legacyId: instrument.id,
      symbol: instrument.symbol,
      assetClass: instrument.type,
      currency: instrument.currency,
      provider: instrument.provider,
      market: instrument.market,
      openingUnits: instrument.openingUnits ?? 0,
      userInstrument: {
        id: instrument.id,
        alias: instrument.investmentAssetId,
      },
      quotes: quote
        ? [
            {
              price: quote.price,
              currency: quote.currency,
              quotedAt: quote.timestamp,
              previousClose: quote.previousClose,
              changePercent: quote.changePercent,
            },
          ]
        : [],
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
  }
}
