import { remoteOperationSchema } from '../bitvavo-types'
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
  type State,
} from '../../scripts/types'
import { DEFAULT_INVESTMENT_GROUPING } from '../investment-grouping'
import { asMonth } from '../month'
import { isValidISODate, monthFromISO, todayISO } from '../../scripts/utils'
import type { CachedEntity } from './idb-cache'

export interface SyncBootstrap {
  revision: number
  settings: ({ currency?: string } & Record<string, unknown>) | null
  accounts: CachedEntity[]
  categories: CachedEntity[]
  transactions: CachedEntity[]
  subscriptions: CachedEntity[]
  recurringRules: CachedEntity[]
  pendingMovements: CachedEntity[]
  budgetEntries: CachedEntity[]
  goals: CachedEntity[]
  wealthSnapshots: Array<CachedEntity & { balances?: CachedEntity[] }>
  contributions: Array<CachedEntity & { allocations?: CachedEntity[] }>
  userInstruments: CachedEntity[]
  instruments?: Array<CachedEntity & { userInstrument: CachedEntity; quotes?: CachedEntity[] }>
  twrLiquidityAccounts?: CachedEntity[]
  stockeventsSymbolMappings?: CachedEntity[]
  stockeventsCashMappings?: CachedEntity[]
  stockeventsCashSyncEntries?: CachedEntity[]
}

/**
 * The destination account of a movement, as the local id of that account: the
 * cash account of a saving or, when `investment` is allowed, the investment
 * account of an investment. Absent otherwise.
 */
function projectDestination(
  entity: CachedEntity,
  { investment = false }: { investment?: boolean } = {},
): { destinationAccountId?: string } {
  const destination = String(entity.destinationAccountId || '')
  const carries = entity.type === 'saving' || (investment && entity.type === 'investment')
  return carries && destination ? { destinationAccountId: destination } : {}
}

/**
 * The operation of an investment movement template, as the domain types
 * want it: absent rather than zeroed when the template is not an
 * investment, so reopening an expense rule does not offer it a symbol.
 */
function projectOperation(entity: CachedEntity): Record<string, unknown> {
  return {
    ...(entity.symbol ? { symbol: String(entity.symbol) } : {}),
    ...(entity.side ? { side: String(entity.side) as InvestmentSide } : {}),
    ...(entity.units === null || entity.units === undefined ? {} : { units: Number(entity.units) }),
    ...(entity.unitPrice === null || entity.unitPrice === undefined
      ? {}
      : { unitPrice: Number(entity.unitPrice) }),
    ...(entity.fee === null || entity.fee === undefined ? {} : { fee: Number(entity.fee) }),
    ...(entity.time ? { time: String(entity.time) } : {}),
  }
}

function categoryKindsById(entities: CachedEntity[]): Map<string, string> {
  return new Map(entities.map((entity) => [String(entity.id), String(entity.kind || '')]))
}

function projectedCategoryId(entity: CachedEntity): string | null {
  const id = String(entity.categoryId || '').trim()
  return id || null
}

/** The account reference of a server row: the account's own id (#608). */
function accountIdOf(entity: CachedEntity, field = 'accountId'): string {
  return String(entity[field] || '')
}

function subscriptionStartDate(subscription: CachedEntity): string {
  const startDate = String(subscription.startDate || '').slice(0, 10)
  // La única validación ISO del cliente vive en utils (CODING_STANDARDS):
  // una fecha imposible (30 de febrero) no vale como fecha.
  if (isValidISODate(startDate)) return startDate

  const createdDate = String(subscription.createdAt || '').slice(0, 10)
  return isValidISODate(createdDate) ? createdDate : ''
}

/** Projects the relational sync read model into the UI's current State model. */
export function projectSyncState(bootstrap: SyncBootstrap, year = new Date().getFullYear()): State {
  // The projection reads a few of these fields while it fills the rest, and
  // returns the finished State in one pass: the rows it maps are already the
  // server's typed model, so nothing completes the state again afterwards.
  const projected: State = {
    year,
    currency: String(bootstrap.settings?.currency || 'EUR')
      .toUpperCase()
      .slice(0, 3),
    onboardingPresented: bootstrap.settings?.onboardingPresented === 1,
    onboardingDismissed: bootstrap.settings?.onboardingDismissed === 1,
    onboardingCompleted: bootstrap.settings?.onboardingCompleted === 1,
    onboardingStep:
      Number.isInteger(bootstrap.settings?.onboardingStep) &&
      (bootstrap.settings?.onboardingStep as number) >= 0
        ? (bootstrap.settings?.onboardingStep as number)
        : 0,
    tourDesktopSeen: bootstrap.settings?.tourDesktopSeen === 1,
    tourMobileSeen: bootstrap.settings?.tourMobileSeen === 1,
    theme: (bootstrap.settings?.theme ?? null) as State['theme'],
    dashboardLayout: (bootstrap.settings?.dashboardLayout ?? null) as State['dashboardLayout'],
    investmentGrouping: (bootstrap.settings?.investmentGrouping ??
      DEFAULT_INVESTMENT_GROUPING) as State['investmentGrouping'],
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
  const categoryKinds = categoryKindsById(bootstrap.categories)

  projected.currency = String(bootstrap.settings?.currency || projected.currency || 'EUR')
    .toUpperCase()
    .slice(0, 3)
  // Accounts keep the server's own id and kind (#608): one collection, and
  // the cash/investment/liability lists are derived readings of it.
  projected.accounts = bootstrap.accounts.map((account) => ({
    id: String(account.id),
    kind: String(account.kind) as State['accounts'][number]['kind'],
    name: String(account.name || ''),
    openingBalance: Number(account.openingBalance || 0),
    ...(account.isArchived ? { archived: true } : {}),
  }))
  {
    const validAccountIds = new Set(projected.accounts.map((account) => String(account.id)))
    const configured = [
      ...new Set(
        (bootstrap.twrLiquidityAccounts || [])
          .map((entry) => String(entry.accountId || '').trim())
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
    .sort(
      (left, right) =>
        Number(left.sortOrder || 0) - Number(right.sortOrder || 0) ||
        String(left.id).localeCompare(String(right.id)),
    )
    .map((category) => ({
      id: String(category.id),
      kind: String(category.kind) as State['categories'][number]['kind'],
      name: String(category.name || ''),
      sortOrder: Number(category.sortOrder || 0),
      ...(category.emoji ? { emoji: String(category.emoji) } : {}),
    }))
    .filter((category) => category.name)

  // The catalog by its own id (#622): an operation's `instrumentId` is
  // always this id, in the command, the row, the export and the State.
  const catalogById = new Map(
    (bootstrap.instruments || []).map((item) => [String(item.id), item] as const),
  )
  projected.transactions = bootstrap.transactions.map((transaction) => {
    const remote = remoteOperationSchema.safeParse(transaction.remoteOperation)
    const trade = transaction.tradeDetail as CachedEntity | null | undefined
    const instrument = trade?.instrumentId ? catalogById.get(String(trade.instrumentId)) : undefined
    const pendingLink = trade?.instrumentId
      ? bootstrap.userInstruments.find((row) => row.instrumentId === trade.instrumentId)
      : undefined
    return {
      // Movements keep the server's own id (#611): the local id the client
      // minted at creation already is that primary key (ADR 0001).
      id: String(transaction.id),
      date: String(transaction.date),
      month: asMonth(transaction.accountingMonth) ?? monthFromISO(String(transaction.date)) ?? 1,
      type: String(transaction.type) as State['transactions'][number]['type'],
      accountId: accountIdOf(transaction),
      ...projectDestination(transaction, { investment: true }),
      categoryId: projectedCategoryId(transaction),
      description: String(transaction.description || ''),
      amount: Number(transaction.amount || 0),
      ...(transaction.createdAt ? { createdAt: String(transaction.createdAt) } : {}),
      ...(transaction.time ? { time: String(transaction.time) } : {}),
      declared: Boolean(transaction.declared),
      movementCurrency: String(transaction.currency || trade?.currency || projected.currency),
      ...(remote.success ? { remoteOperation: remote.data } : {}),
      ...(trade
        ? {
            side: String(trade.side) as State['transactions'][number]['side'],
            units: Number(trade.quantity || 0),
            unitPrice: Number(trade.price || 0),
            fee: Number(trade.fee || 0),
            // The symbol is a derived reading of the instrument (#622);
            // an old row's typed symbol survives only until it is linked.
            ...((instrument?.symbol ?? pendingLink?.symbol ?? trade.symbol)
              ? { symbol: String(instrument?.symbol ?? pendingLink?.symbol ?? trade.symbol) }
              : {}),
            ...(trade.instrumentId ? { instrumentId: String(trade.instrumentId) } : {}),
          }
        : {}),
    }
  })

  projected.subscriptions = bootstrap.subscriptions
    .map((subscription) => {
      const frequencyCandidate = String(subscription.frequency)
      const frequency = isSubscriptionFrequency(frequencyCandidate) ? frequencyCandidate : 'monthly'
      const startDate = subscriptionStartDate(subscription)
      const storedNextChargeDate = String(subscription.nextChargeDate || '')
      const nextChargeDate = isValidISODate(storedNextChargeDate)
        ? storedNextChargeDate
        : getFirstUpcomingChargeDate(
            { frequency, startDate, nextChargeDate: startDate },
            todayISO(),
          )

      return {
        // Subscriptions keep the server's own id (#612).
        id: String(subscription.id),
        name: String(subscription.name || ''),
        amount: Number(subscription.amount || 0),
        accountId: accountIdOf(subscription),
        categoryId: projectedCategoryId(subscription),
        frequency,
        startDate,
        nextChargeDate,
        active: subscription.isActive !== false,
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
      const categoryId = String(entry.categoryId || '')
      if (!categoryId || !categoryKinds.has(categoryId)) return []
      // `entry.month` is 1-12, like everywhere else (ADR 0008).
      const month = asMonth(Number(entry.month))
      if (!month) return []
      const year = Number.isInteger(Number(entry.year)) ? Number(entry.year) : projected.year
      return [{ categoryId, year, month, amount: Number(entry.amount || 0) }]
    })
    .sort(
      (a, b) => a.year - b.year || a.month - b.month || a.categoryId.localeCompare(b.categoryId),
    )

  // Goals keep the server's own id and key (#612): every stored row, wealth
  // slot or savings goal, in one collection; a slot with no row does not
  // exist. A goal tied to a saving category is an objetivo de ahorro.
  for (const goal of bootstrap.goals) {
    const categoryId = projectedCategoryId(goal)
    const targetMonth = Number(goal.targetMonth)
    const hasDeadline =
      goal.targetYear != null &&
      goal.targetMonth != null &&
      Number.isInteger(Number(goal.targetYear)) &&
      Number.isInteger(targetMonth) &&
      targetMonth >= 1 &&
      targetMonth <= 12
    const monthlyAmount = Number(goal.monthlyAmount)
    projected.goals.push({
      id: String(goal.id),
      key: String(goal.key || (categoryId ? `saving:${goal.id}` : '')),
      categoryId,
      name: String(goal.name || ''),
      targetAmount: Number(goal.targetAmount || 0),
      ...(categoryId
        ? {
            // The savings plan travels only whole and valid: a deadline
            // needs both its year and its month.
            ...(hasDeadline && {
              targetYear: Number(goal.targetYear),
              targetMonth,
            }),
            ...(goal.monthlyAmount != null &&
              Number.isFinite(monthlyAmount) &&
              monthlyAmount >= 0 && { monthlyAmount }),
          }
        : { targetYear: Number(goal.targetYear || projected.year) }),
    })
  }

  // Contributions keep the server's own id (#612), allocations by account id.
  // The flow and its provenance are derived readings (#612), recomputed here
  // from the stored amount and allocations — never carried as stored fields.
  projected.contributions = bootstrap.contributions.flatMap((contribution) => {
    const portfolioValue = Number(contribution.portfolioValue || 0)
    if (portfolioValue < 0) return []
    const flowAllocations = sanitizeFlowAllocations(
      (contribution.allocations || []).map((allocation) => ({
        accountId: accountIdOf(allocation),
        amount: Number(allocation.amount || 0),
      })),
    )
    const derived = deriveContributionFlow({
      flow: Number(contribution.flow || 0),
      amount: Number(contribution.amount || 0),
      flowAllocations,
    })
    return [
      {
        id: String(contribution.id),
        date: String(contribution.date),
        amount: Number(contribution.amount || 0),
        portfolioDate: String(contribution.portfolioDate || contribution.date),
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
    .flatMap((snapshot) => {
      const year = Number(snapshot.year)
      const month = asMonth(Number(snapshot.month))
      if (!month || !Number.isInteger(year)) return []
      const balances: Record<string, number> = {}
      for (const balance of snapshot.balances || []) {
        const accountId = accountIdOf(balance)
        if (!accountId) continue
        balances[accountId] = Number(balance.balance || 0)
      }
      return [{ id: String(snapshot.id), year, month, balances }]
    })
    .sort((a, b) => a.year - b.year || a.month - b.month)

  // Recurring rules and their pendings keep the server's own ids (#613), and
  // a pending's occurrence key is built from its rule's server id — the same
  // key the domain generator builds from the rule it holds.
  projected.recurringRules = bootstrap.recurringRules.map((rule) => ({
    id: String(rule.id),
    type: String(rule.type) as State['recurringRules'][number]['type'],
    accountId: accountIdOf(rule),
    ...projectDestination(rule, { investment: true }),
    categoryId: projectedCategoryId(rule),
    description: String(rule.name || ''),
    amount: Number(rule.amount || 0),
    ...projectOperation(rule),
    frequency: String(rule.frequency) as State['recurringRules'][number]['frequency'],
    interval: Number(rule.interval || 1),
    startDate: String(rule.startDate || rule.nextRunDate || ''),
    endDate: rule.endDate ? String(rule.endDate) : null,
    active: rule.status === 'active',
    lastExecutionDate: rule.lastExecutionDate ? String(rule.lastExecutionDate) : null,
    nextOccurrenceDate: rule.nextRunDate ? String(rule.nextRunDate) : null,
  }))
  projected.pendingMovements = bootstrap.pendingMovements.map((pending) => ({
    id: String(pending.id),
    occurrenceKey: `${pending.recurringRuleId}:${pending.dueDate}`,
    ruleId: String(pending.recurringRuleId),
    occurrenceDate: String(pending.dueDate),
    ...(asMonth(pending.accountingMonth) &&
    asMonth(pending.accountingMonth) !== monthFromISO(String(pending.dueDate))
      ? {
          accountingMonth: asMonth(
            pending.accountingMonth,
          ) as State['pendingMovements'][number]['accountingMonth'],
        }
      : {}),
    type: String(pending.type || 'expense') as State['pendingMovements'][number]['type'],
    accountId: accountIdOf(pending),
    ...projectDestination(pending, { investment: true }),
    categoryId: projectedCategoryId(pending),
    description: String(pending.description || ''),
    amount: Number(pending.amount || 0),
    ...projectOperation(pending),
    status: String(pending.status) as State['pendingMovements'][number]['status'],
    createdAt: String(pending.createdAt || ''),
    updatedAt: String(pending.updatedAt || ''),
    transactionId: pending.transactionId ? String(pending.transactionId) : null,
  }))

  // One instrument per tracking link, defined once by the catalog row
  // (#622); a link whose create is still queued carries its definition on
  // the queued row until the server catalog row arrives.
  projected.instruments = bootstrap.userInstruments.flatMap((link) => {
    const catalogId = String(link.instrumentId || '')
    const catalog = catalogById.get(catalogId)
    if (catalog) {
      return [
        {
          id: catalogId,
          type: String(catalog.assetClass || 'stock') as State['instruments'][number]['type'],
          symbol: String(catalog.symbol),
          market: String(catalog.market || ''),
          currency: String(catalog.currency || projected.currency),
          ...(catalog.provider ? { provider: String(catalog.provider) } : {}),
          ...(catalog.quoteSymbol ? { quoteSymbol: String(catalog.quoteSymbol) } : {}),
          active: true,
        } satisfies Instrument,
      ]
    }
    if (typeof link.symbol === 'string' && link.symbol) {
      return [
        {
          id: catalogId || String(link.id),
          type: String(link.type || 'stock') as State['instruments'][number]['type'],
          symbol: String(link.symbol),
          market: String(link.market || ''),
          currency: String(link.currency || projected.currency),
          ...(typeof link.provider === 'string' && link.provider
            ? { provider: link.provider }
            : {}),
          ...(typeof link.quoteSymbol === 'string' && link.quoteSymbol
            ? { quoteSymbol: link.quoteSymbol }
            : {}),
          active: true,
        } satisfies Instrument,
      ]
    }
    return []
  })
  projected.instruments = [
    ...new Map(projected.instruments.map((item) => [item.id, item])).values(),
  ]
  projected.quotes = Object.fromEntries(
    (bootstrap.instruments || []).flatMap((instrument) => {
      if (!projected.instruments.some((item) => item.id === String(instrument.id))) return []
      const latest = (instrument.quotes ?? [])
        .toSorted((left, right) => String(left.quotedAt).localeCompare(String(right.quotedAt)))
        .at(-1)
      if (!latest || !Number.isFinite(Number(latest.price || 0)) || Number(latest.price || 0) < 0)
        return []
      const instrumentId = String(instrument.id)
      return [
        [
          instrumentId,
          {
            instrumentId,
            price: Number(latest.price || 0),
            currency: String(latest.currency),
            timestamp: String(latest.quotedAt),
            fetchedAt: String(latest.quotedAt),
            dataType: 'unknown',
            source: 'sync',
            status: 'fresh' as const,
            isStale: false,
            // Las filas reales de cotización no traen variación diaria; la del
            // ejemplo del demo sí, y se conserva cuando está (#606).
            previousClose:
              typeof latest.previousClose === 'number' ? Number(latest.previousClose) : null,
            changePercent:
              typeof latest.changePercent === 'number' ? Number(latest.changePercent) : null,
          },
        ],
      ]
    }),
  )
  const stockeventsEnabledRaw =
    bootstrap.settings?.stockeventsEnabled ?? bootstrap.settings?.stockevents_enabled
  projected.stockEvents.enabled = stockeventsEnabledRaw === true || stockeventsEnabledRaw === 1
  const tradesToCashRaw =
    bootstrap.settings?.stockeventsTradesToCash ?? bootstrap.settings?.stockevents_trades_to_cash
  projected.stockEvents.tradesToCash = tradesToCashRaw === true || tradesToCashRaw === 1
  projected.stockEvents.symbolMappings = (bootstrap.stockeventsSymbolMappings || []).map(
    (mapping) => ({
      symbol: String(mapping.stockeventsSymbol || '').toUpperCase(),
      sync: mapping.sync === true || mapping.sync === 1,
      watchlistId: String(mapping.watchlistId || ''),
      targetSymbol: String(mapping.stockeventsSymbol || '').toUpperCase(),
      hidden: mapping.hidden === true || mapping.hidden === 1,
    }),
  )
  // Server rows (and queued `settingsUpdate` overlays) address accounts by
  // their server id, and so does the State now (#608).
  const toLocalAccountId = (serverId: unknown): string => String(serverId || '')
  const queuedCashMappings = (bootstrap.settings as Record<string, unknown> | null)
    ?.stockeventsCashMappings
  const cashSource = Array.isArray(queuedCashMappings)
    ? (queuedCashMappings as CachedEntity[])
    : bootstrap.stockeventsCashMappings || []
  projected.stockEvents.cashMappings = cashSource
    .filter((mapping) => String(mapping.watchlistId || ''))
    .map((mapping) => ({
      accountId: toLocalAccountId(mapping.accountId),
      watchlistId: String(mapping.watchlistId),
    }))
  projected.stockEvents.cashSyncEntries = (bootstrap.stockeventsCashSyncEntries || []).map(
    (entry) => ({
      contributionDate: String(entry.contributionDate || '').slice(0, 10),
      accountId: toLocalAccountId(entry.accountId),
      watchlistId: String(entry.watchlistId || ''),
      syncedAmount: Number(entry.syncedAmount ?? 0),
    }),
  )

  projected.transactions.sort(
    (a, b) =>
      String(a.date).localeCompare(String(b.date)) || String(a.id).localeCompare(String(b.id)),
  )
  projected.contributions.sort(
    (a, b) =>
      String(a.portfolioDate || a.date).localeCompare(String(b.portfolioDate || b.date)) ||
      String(a.id).localeCompare(String(b.id)),
  )

  return projected
}
