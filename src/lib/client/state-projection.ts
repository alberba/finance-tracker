import {
  deriveContributionFlow,
  deriveDefaultLiquidityAccountIds,
  sanitizeFlowAllocations,
} from '../../scripts/contribution-workflow'
import { getFirstUpcomingChargeDate } from '../../scripts/subscriptions'
import {
  isSubscriptionFrequency,
  type InvestmentSide,
  type Instrument,
  type InstrumentType,
  type PendingMovementStatus,
  type RecurringFrequency,
  type State,
} from '../../scripts/types'
import { DEFAULT_INVESTMENT_GROUPING } from '../investment-grouping'
import { asMonth, type Month } from '../month'
import {
  type DecodedAccount,
  type DecodedBudgetEntry,
  type DecodedStockeventsCashEntry,
  type DecodedCategory,
  type DecodedContribution,
  type DecodedGoal,
  type DecodedPendingMovement,
  type DecodedRecurringRule,
  type DecodedSettings,
  type DecodedStockeventsMapping,
  type DecodedSubscription,
  type DecodedTransaction,
  type DecodedTwrLiquidityAccount,
  type DecodedUserInstrument,
  type DecodedWealthSnapshot,
} from '../server/sync/command-schemas'
import type { DecodedCashMappingRow, DecodedCatalogInstrument } from './sync-read-model'
import { isValidISODate, monthFromISO, todayISO } from '../../scripts/utils'

export interface SyncBootstrap {
  revision: number
  settings: DecodedSettings | null
  accounts: DecodedAccount[]
  categories: DecodedCategory[]
  transactions: DecodedTransaction[]
  subscriptions: DecodedSubscription[]
  recurringRules: DecodedRecurringRule[]
  pendingMovements: DecodedPendingMovement[]
  budgetEntries: DecodedBudgetEntry[]
  goals: DecodedGoal[]
  wealthSnapshots: DecodedWealthSnapshot[]
  contributions: DecodedContribution[]
  userInstruments: DecodedUserInstrument[]
  stockeventsSymbolMappings: DecodedStockeventsMapping[]
  stockeventsCashSyncEntries: DecodedStockeventsCashEntry[]
  instruments?: DecodedCatalogInstrument[]
  twrLiquidityAccounts?: DecodedTwrLiquidityAccount[]
  stockeventsCashMappings?: DecodedCashMappingRow[]
}

/**
 * The destination account of a movement template, as the local id of that
 * account: the cash account of a saving or, when `investment` is allowed,
 * the investment account of an investment. Absent otherwise.
 */
function projectDestination(
  entity: { type: string; destinationAccountId: string | null },
  { investment = false }: { investment?: boolean } = {},
): { destinationAccountId?: string } {
  const carries = entity.type === 'saving' || (investment && entity.type === 'investment')
  return carries && entity.destinationAccountId
    ? { destinationAccountId: entity.destinationAccountId }
    : {}
}

function subscriptionStartDate(subscription: DecodedSubscription): string {
  const startDate = (subscription.startDate ?? '').slice(0, 10)
  // La única validación ISO del cliente vive en utils (CODING_STANDARDS):
  // una fecha imposible (30 de febrero) no vale como fecha.
  if (isValidISODate(startDate)) return startDate

  const createdDate = (subscription.createdAt ?? '').slice(0, 10)
  return isValidISODate(createdDate) ? createdDate : ''
}

/** Projects the decoded read model into the UI's `State` (#620: field shapes already decoded on entry). */
export function projectSyncState(bootstrap: SyncBootstrap, year = new Date().getFullYear()): State {
  const settings = bootstrap.settings
  const currency = (settings?.currency || 'EUR').toUpperCase().slice(0, 3)
  const projected: State = {
    year,
    currency,
    onboardingPresented: settings?.onboardingPresented ?? false,
    onboardingDismissed: settings?.onboardingDismissed ?? false,
    onboardingCompleted: settings?.onboardingCompleted ?? false,
    onboardingStep: settings?.onboardingStep ?? 0,
    tourDesktopSeen: settings?.tourDesktopSeen ?? false,
    tourMobileSeen: settings?.tourMobileSeen ?? false,
    theme: settings?.theme ?? null,
    dashboardLayout: settings?.dashboardLayout ?? null,
    investmentGrouping: settings?.investmentGrouping ?? DEFAULT_INVESTMENT_GROUPING,
    twrLiquidityAccountIds: [],
    accounts: [],
    categories: [],
    transactions: [],
    subscriptions: [],
    wealthSnapshots: [],
    budgetCells: [],
    goals: [],
    contributions: [],
    instruments: [],
    quotes: {},
    recurringRules: [],
    pendingMovements: [],
    stockEvents: {
      enabled: false,
      apiKey: '',
      tradesToCash: false,
      symbolMappings: [],
      cashMappings: [],
      cashSyncEntries: [],
    },
  }
  const categoryKinds = new Set(bootstrap.categories.map((category) => category.id))

  // Accounts keep the server's own id and kind (#608): one collection, and
  // the cash/investment/liability lists are derived readings of it.
  projected.accounts = bootstrap.accounts.map((account) => {
    const { version: _version, ...rest } = account
    void _version
    return rest
  })
  {
    const validAccountIds = new Set(projected.accounts.map((account) => account.id))
    const configured = [
      ...new Set(
        (bootstrap.twrLiquidityAccounts || [])
          .map((entry) => entry.accountId.trim())
          .filter((accountId) => validAccountIds.has(accountId)),
      ),
    ]
    projected.twrLiquidityAccountIds =
      configured.length > 0
        ? configured
        : deriveDefaultLiquidityAccountIds(
            projected.accounts.filter((account) => account.kind === 'cash'),
          ).filter((accountId) => validAccountIds.has(accountId))
  }

  // Categories keep the server's own id (#607): the lists by type and the
  // displayed names are derived readings (`src/lib/categories.ts`).
  projected.categories = [...bootstrap.categories]
    .sort((left, right) => left.sortOrder - right.sortOrder || left.id.localeCompare(right.id))
    .map((category) => {
      const { version: _version, ...rest } = category
      void _version
      return rest
    })
    .filter((category) => category.name)

  projected.transactions = bootstrap.transactions.map((transaction) => {
    const trade = transaction.tradeDetail
    const instrument = (bootstrap.instruments || []).find((item) => item.id === trade?.instrumentId)
    const tracking = bootstrap.userInstruments.find(
      (row) => row.instrumentId === trade?.instrumentId,
    )
    return {
      // Movements keep the server's own id (#611): the local id the client
      // minted at creation already is that primary key (ADR 0001).
      id: transaction.id,
      date: transaction.date ?? '',
      month: asMonth(transaction.accountingMonth) ?? monthFromISO(transaction.date ?? '') ?? 1,
      type: transaction.type,
      accountId: transaction.accountId ?? '',
      ...projectDestination(transaction, { investment: true }),
      categoryId: transaction.categoryId,
      description: transaction.description ?? '',
      amount: transaction.amount,
      ...(transaction.createdAt ? { createdAt: transaction.createdAt } : {}),
      ...(transaction.time ? { time: transaction.time } : {}),
      declared: transaction.declared ?? false,
      movementCurrency: transaction.currency || trade?.currency || projected.currency,
      ...(transaction.remoteOperation ? { remoteOperation: transaction.remoteOperation } : {}),
      ...(trade
        ? {
            side: trade.side as InvestmentSide,
            units: trade.quantity,
            unitPrice: trade.price,
            fee: trade.fee,
            // The stored ticker is what the user typed.
            ...(trade.symbol ? { symbol: trade.symbol } : {}),
            ...(instrument
              ? {
                  // A catalog instrument without private configuration is
                  // addressed by its own server id (#613), like every other
                  // instrument reference; a configured one by its tracking row.
                  instrumentId: tracking?.quoteConfig ? tracking.id : instrument.id,
                }
              : {}),
          }
        : {}),
    }
  })

  projected.subscriptions = bootstrap.subscriptions
    .map((subscription) => {
      const frequency = isSubscriptionFrequency(subscription.frequency)
        ? subscription.frequency
        : 'monthly'
      const startDate = subscriptionStartDate(subscription)
      const storedNextChargeDate = subscription.nextChargeDate ?? ''
      const nextChargeDate = isValidISODate(storedNextChargeDate)
        ? storedNextChargeDate
        : getFirstUpcomingChargeDate(
            { frequency, startDate, nextChargeDate: startDate },
            todayISO(),
          )

      return {
        // Subscriptions keep the server's own id (#612).
        id: subscription.id,
        name: subscription.name,
        amount: subscription.amount,
        accountId: subscription.accountId ?? '',
        categoryId: subscription.categoryId,
        frequency,
        startDate,
        nextChargeDate,
        active: subscription.active,
      }
    })
    .filter(
      (subscription) =>
        subscription.name &&
        subscription.amount > 0 &&
        isValidISODate(subscription.startDate) &&
        isValidISODate(subscription.nextChargeDate),
    )

  // Budget cells keep their own (categoryId, year, month) identity (#609):
  // every year's cells coexist in one collection, and a year's plan is a
  // derived reading of it. A cell whose category is gone has no home.
  projected.budgetCells = bootstrap.budgetEntries
    .flatMap((entry) => {
      if (!categoryKinds.has(entry.categoryId)) return []
      // `entry.month` is 1-12, like everywhere else (ADR 0008).
      return [
        {
          categoryId: entry.categoryId,
          year: entry.year,
          month: entry.month,
          amount: entry.amount,
        },
      ]
    })
    .sort(
      (a, b) => a.year - b.year || a.month - b.month || a.categoryId.localeCompare(b.categoryId),
    )

  // Goals keep the server's own id and key (#612): every stored row, wealth
  // slot or savings goal, in one collection; a slot with no row does not
  // exist. A goal tied to a saving category is an objetivo de ahorro.
  for (const goal of bootstrap.goals) {
    const categoryId = goal.categoryId
    const hasDeadline =
      goal.targetYear != null &&
      goal.targetMonth != null &&
      Number.isInteger(goal.targetYear) &&
      Number.isInteger(goal.targetMonth) &&
      goal.targetMonth >= 1 &&
      goal.targetMonth <= 12
    projected.goals.push({
      id: goal.id,
      key: goal.key || (categoryId ? `saving:${goal.id}` : ''),
      categoryId,
      name: goal.name,
      targetAmount: goal.targetAmount,
      ...(categoryId
        ? {
            // The savings plan travels only whole and valid: a deadline
            // needs both its year and its month.
            ...(hasDeadline && {
              targetYear: goal.targetYear as number,
              targetMonth: goal.targetMonth as number,
            }),
            ...(goal.monthlyAmount != null &&
              Number.isFinite(goal.monthlyAmount) &&
              goal.monthlyAmount >= 0 && { monthlyAmount: goal.monthlyAmount }),
          }
        : { targetYear: goal.targetYear || projected.year }),
    })
  }

  // Contributions keep the server's own id (#612), allocations by account id.
  // The flow and its provenance are derived readings (#612), recomputed here
  // from the stored amount and allocations — never carried as stored fields.
  projected.contributions = bootstrap.contributions.flatMap((contribution) => {
    const portfolioValue = contribution.portfolioValue ?? 0
    if (portfolioValue < 0) return []
    const flowAllocations = sanitizeFlowAllocations(
      contribution.allocations.map((allocation) => ({
        accountId: allocation.accountId ?? '',
        amount: allocation.amount,
      })),
    )
    const derived = deriveContributionFlow({
      flow: contribution.flow ?? 0,
      amount: contribution.amount,
      flowAllocations,
    })
    return [
      {
        id: contribution.id,
        date: contribution.date,
        amount: contribution.amount,
        portfolioDate: contribution.portfolioDate ?? contribution.date,
        portfolioValue,
        flow: derived.flow,
        flowAllocations: derived.allocations,
        flowSource: derived.flowSource,
        warnings: [] as string[],
      },
    ]
  })

  // Wealth snapshots keep the server's own id and year (#610): every year's
  // snapshots coexist in one collection, one balance per account, and «the
  // active year's» is a derived reading (`src/lib/wealth-snapshots.ts`). The
  // type of an account is read from its `kind` (#608), never from a bucket.
  projected.wealthSnapshots = bootstrap.wealthSnapshots
    .map((snapshot) => {
      const balances: Record<string, number> = {}
      for (const balance of snapshot.balances) {
        if (!balance.accountId) continue
        balances[balance.accountId] = balance.balance
      }
      return { id: snapshot.id, year: snapshot.year, month: snapshot.month, balances }
    })
    .sort((a, b) => a.year - b.year || a.month - b.month)

  // Recurring rules and their pendings keep the server's own ids (#613), and
  // a pending's occurrence key is built from its rule's server id — the same
  // key the domain generator builds from the rule it holds.
  projected.recurringRules = bootstrap.recurringRules.map(
    ({ version: _version, destinationAccountId, frequency, side, ...rule }) => {
      void _version
      return {
        ...rule,
        ...projectDestination({ type: rule.type, destinationAccountId }),
        frequency: frequency as RecurringFrequency,
        ...(side ? { side: side as InvestmentSide } : {}),
      }
    },
  )
  projected.pendingMovements = bootstrap.pendingMovements.map(
    ({ version: _version, destinationAccountId, accountingMonth, status, side, ...pending }) => {
      void _version
      return {
        ...pending,
        ...(side ? { side: side as InvestmentSide } : {}),
        ...projectDestination({ type: pending.type, destinationAccountId }),
        ...(accountingMonth != null && accountingMonth !== monthFromISO(pending.occurrenceDate)
          ? { accountingMonth: accountingMonth as Month }
          : {}),
        status: status as PendingMovementStatus,
      }
    },
  )

  const configured = bootstrap.userInstruments.filter((row) => row.quoteConfig)
  const trackingRows = new Map(bootstrap.userInstruments.map((row) => [row.id, row]))
  projected.instruments = configured.map(
    (row) =>
      ({
        ...(row.quoteConfig as NonNullable<typeof row.quoteConfig>),
        id: row.id,
        investmentAssetId: row.alias ?? '',
      }) satisfies Instrument,
  )
  projected.instruments.push(
    ...(bootstrap.instruments || [])
      .filter((instrument) => {
        const tracking = trackingRows.get(instrument.userInstrument.id)
        return tracking && !tracking.quoteConfig
      })
      .map((instrument) => ({
        // A catalog instrument with no private configuration is addressed by
        // its own server id (#613).
        id: instrument.id,
        investmentAssetId: instrument.userInstrument.alias ?? '',
        type: (instrument.assetClass || 'stock') as InstrumentType,
        symbol: instrument.symbol,
        // El catálogo real no lleva mercado ni unidades de apertura (viven en
        // la configuración privada); el bootstrap de ejemplo del demo sí los
        // trae en la fila, y se conservan cuando están (#606).
        market: instrument.market ?? '',
        currency: instrument.currency,
        provider: instrument.provider,
        active: true,
        ...(typeof instrument.openingUnits === 'number'
          ? { openingUnits: instrument.openingUnits }
          : {}),
      })),
  )
  projected.quotes = Object.fromEntries(
    (bootstrap.instruments || []).flatMap((instrument) => {
      const tracking = trackingRows.get(instrument.userInstrument.id)
      if (!tracking || tracking.quoteConfig) return []
      const latest = instrument.quotes
        .toSorted((left, right) => left.quotedAt.localeCompare(right.quotedAt))
        .at(-1)
      if (!latest || latest.price < 0) return []
      const instrumentId = instrument.id
      return [
        [
          instrumentId,
          {
            instrumentId,
            price: latest.price,
            currency: latest.currency,
            timestamp: latest.quotedAt,
            fetchedAt: latest.quotedAt,
            dataType: 'unknown',
            source: 'sync',
            status: 'fresh' as const,
            isStale: false,
            // Las filas reales de cotización no traen variación diaria; la del
            // ejemplo del demo sí, y se conserva cuando está (#606).
            previousClose: latest.previousClose ?? null,
            changePercent: latest.changePercent ?? null,
          },
        ],
      ]
    }),
  )
  projected.stockEvents.enabled = settings?.stockeventsEnabled ?? false
  projected.stockEvents.tradesToCash = settings?.stockeventsTradesToCash ?? false
  projected.stockEvents.symbolMappings = (bootstrap.stockeventsSymbolMappings || []).map(
    (mapping) => ({
      symbol: mapping.stockeventsSymbol.toUpperCase(),
      sync: mapping.sync,
      watchlistId: mapping.watchlistId ?? '',
      targetSymbol: mapping.stockeventsSymbol.toUpperCase(),
      hidden: mapping.hidden,
    }),
  )
  // Server rows (and queued `settingsUpdate` overlays) address accounts by
  // their server id, and so does the State now (#608).
  const cashSource = settings?.stockeventsCashMappings ?? bootstrap.stockeventsCashMappings ?? []
  projected.stockEvents.cashMappings = cashSource
    .filter((mapping) => mapping.watchlistId)
    .map((mapping) => ({
      accountId: mapping.accountId ?? '',
      watchlistId: mapping.watchlistId,
    }))
  projected.stockEvents.cashSyncEntries = (bootstrap.stockeventsCashSyncEntries || []).map(
    (entry) => ({
      contributionDate: entry.contributionDate.slice(0, 10),
      accountId: entry.accountId ?? '',
      watchlistId: entry.watchlistId,
      syncedAmount: entry.syncedAmount,
    }),
  )

  projected.transactions.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
  projected.contributions.sort(
    (a, b) =>
      (a.portfolioDate || a.date).localeCompare(String(b.portfolioDate || b.date)) ||
      a.id.localeCompare(b.id),
  )

  return projected
}
