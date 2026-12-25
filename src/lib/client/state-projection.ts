import {
  deriveContributionFlow,
  deriveDefaultLiquidityAccountIds,
  sanitizeFlowAllocations,
} from '../../scripts/contribution-workflow'
import { connectionsToAttend } from '../../domain/integrations/attention'
import { getFirstUpcomingChargeDate } from '../../scripts/subscriptions'
import { carriesDestination } from '../../domain/transactions/movement-types'
import {
  isInstrumentType,
  isSubscriptionFrequency,
  type Instrument,
  type PendingMovementStatus,
  type RecurringFrequency,
  type State,
} from '../../scripts/types'
import { DEFAULT_INVESTMENT_GROUPING } from '../investment-grouping'
import { asMonth, type Month } from '../month'
import type { CloseParts } from '../wealth-snapshots'
import {
  type DecodedCatalogInstrument,
  type DecodedReadOnlyEntity,
  type DecodedSettings,
  type DecodedSubscription,
  type DecodedSyncEntity,
  type DecodedTwrLiquidityAccount,
  type ReadOnlyEntityType,
  type SyncEntityType,
} from '../server/sync/command-schemas'
import type { DecodedCashMappingRow } from './sync-read-model'
import type { MovementProvenance } from '../integration-types'
import { isValidISODate, monthFromISO, todayISO } from '../../scripts/utils'

/**
 * The entity collections of the bootstrap/read model, derived from the
 * registry's entity→collection map (#619, #626 review): a new entity adds
 * its collection here by adding its registry entry, not by editing this
 * shape by hand.
 */
type SyncEntityCollections = {
  [
    E in SyncEntityType as (typeof import('../server/sync/command-schemas').SYNC_COLLECTIONS)[E]
  ]: DecodedSyncEntity<E>[]
}

type ReadOnlyEntityCollections = {
  [
    E in ReadOnlyEntityType as (typeof import('../server/sync/command-schemas').READ_ONLY_COLLECTIONS)[E]
  ]: DecodedReadOnlyEntity<E>[]
}

export interface SyncBootstrap extends SyncEntityCollections, ReadOnlyEntityCollections {
  revision: number
  settings: DecodedSettings | null
  instruments?: DecodedCatalogInstrument[]
  twrLiquidityAccounts?: DecodedTwrLiquidityAccount[]
  stockeventsCashMappings?: DecodedCashMappingRow[]
}

/**
 * The destination account of a movement template, as the local id of that
 * account: the cash account of a saving or the investment account of an
 * investment. Absent for a type that carries none.
 */
function projectDestination(entity: { type: string; destinationAccountId: string | null }): {
  destinationAccountId?: string
} {
  return carriesDestination(entity.type) && entity.destinationAccountId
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

/** Projects the link/operation of a movement into generic provider provenance (#659). */
function projectMovementProvenance(
  link:
    | {
        provider: string
        connectionId: string
        providerOperationId: string
        role: 'origin' | 'mirror'
        reason: string | null
        confidence: string | null
        linkedAt: string
      }
    | undefined,
  operation: { externalId: string; compatibility: string } | undefined,
  recurring: boolean,
): MovementProvenance | undefined {
  if (!link && !recurring) {
    return undefined
  }
  return {
    ...(link
      ? {
          provider: link.provider,
          connectionId: link.connectionId,
          providerOperationId: link.providerOperationId,
          ...(operation ? { externalId: operation.externalId } : {}),
          role: link.role,
          reason: link.reason,
          confidence: link.confidence,
          linkedAt: link.linkedAt,
          ...(operation
            ? { compatibility: operation.compatibility as MovementProvenance['compatibility'] }
            : {}),
        }
      : {}),
    recurring,
  }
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
    connectionAttention: connectionsToAttend(
      bootstrap.integrationConnections,
      bootstrap.providerOperations,
    ),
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
  // The decoded row travels whole, `version` included (#624): it is the
  // version this device saw, which edits and removals send back as their base.
  projected.accounts = bootstrap.accounts.map((account) => ({ ...account }))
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
    .map((category) => ({ ...category }))
    .filter((category) => category.name)

  // The catalog by its own id (#622): an operation's `instrumentId` is
  // always this id, in the command, the row, the export and the State.
  const catalogById = new Map((bootstrap.instruments || []).map((item) => [item.id, item] as const))
  // Generic provenance (#659): server-owned links/operations arrive read-only
  // in the bootstrap/read model; a movement shows its provider and whether a
  // confirmed recurring occurrence points at it, with no provider type here.
  const linkByTransactionId = new Map(
    bootstrap.movementLinks.map((link) => [link.transactionId, link] as const),
  )
  const operationById = new Map(
    bootstrap.providerOperations.map((operation) => [operation.id, operation] as const),
  )
  const occurrenceByTransactionId = new Map<string, string>()
  for (const pending of bootstrap.pendingMovements) {
    if (pending.status === 'confirmed' && typeof pending.transactionId === 'string') {
      occurrenceByTransactionId.set(pending.transactionId, pending.id)
    }
  }
  projected.transactions = bootstrap.transactions.map((transaction) => {
    // The decoded row already carries the flattened operation (#623); the
    // only operation reading left here is the derived symbol.
    const instrument = transaction.instrumentId
      ? catalogById.get(transaction.instrumentId)
      : undefined
    const pendingLink = transaction.instrumentId
      ? bootstrap.userInstruments.find((row) => row.instrumentId === transaction.instrumentId)
      : undefined
    const derivedSymbol = instrument?.symbol ?? pendingLink?.symbol ?? transaction.symbol
    const link = linkByTransactionId.get(transaction.id)
    const linkedOperation = link ? operationById.get(link.providerOperationId) : undefined
    const occurrenceId = occurrenceByTransactionId.get(transaction.id)
    const recurring = occurrenceId !== undefined
    const provenance = projectMovementProvenance(link, linkedOperation, recurring)
    return {
      // Movements keep the server's own id (#611): the local id the client
      // minted at creation already is that primary key (ADR 0001).
      id: transaction.id,
      date: transaction.date ?? '',
      month: asMonth(transaction.accountingMonth) ?? monthFromISO(transaction.date ?? '') ?? 1,
      type: transaction.type,
      accountId: transaction.accountId ?? '',
      ...projectDestination(transaction),
      categoryId: transaction.categoryId,
      description: transaction.description ?? '',
      amount: transaction.amount,
      ...(transaction.createdAt ? { createdAt: transaction.createdAt } : {}),
      ...(transaction.version !== undefined ? { version: transaction.version } : {}),
      ...(transaction.time ? { time: transaction.time } : {}),
      declared: transaction.declared ?? false,
      ...(transaction.subscriptionId
        ? {
            subscriptionId: transaction.subscriptionId,
            subscriptionChargeDate: transaction.subscriptionChargeDate,
          }
        : {}),
      movementCurrency: transaction.currency || projected.currency,
      ...(occurrenceId ? { occurrenceId } : {}),
      ...(provenance ? { provenance } : {}),
      ...(transaction.side
        ? {
            side: transaction.side,
            ...(transaction.units !== undefined ? { units: transaction.units } : {}),
            ...(transaction.unitPrice !== undefined ? { unitPrice: transaction.unitPrice } : {}),
            ...(transaction.fee !== undefined ? { fee: transaction.fee } : {}),
            ...(transaction.exchange ? { exchange: transaction.exchange } : {}),
            // The symbol is a derived reading of the instrument (#622);
            // an old row's typed symbol survives only until it is linked.
            ...(derivedSymbol ? { symbol: derivedSymbol } : {}),
            ...(transaction.instrumentId ? { instrumentId: transaction.instrumentId } : {}),
          }
        : {}),
    }
  })

  projected.connectionAttention = connectionsToAttend(
    bootstrap.integrationConnections,
    bootstrap.providerOperations,
    projected.transactions,
  )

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
        ...(subscription.version !== undefined ? { version: subscription.version } : {}),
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
          // The server row's identity and seen version ride along (#624) so
          // a cell edit addresses its row without a cache lookup.
          ...(entry.id ? { id: entry.id } : {}),
          ...(entry.version !== undefined ? { version: entry.version } : {}),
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
      ...(goal.version !== undefined ? { version: goal.version } : {}),
      key: goal.key || (categoryId ? `saving:${goal.id}` : ''),
      categoryId,
      name: goal.name,
      targetAmount: goal.targetAmount,
      ...(goal.createdAt ? { createdAt: goal.createdAt } : {}),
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
        ...(contribution.version !== undefined ? { version: contribution.version } : {}),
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
      const parts: Record<string, CloseParts> = {}
      for (const balance of snapshot.balances) {
        if (!balance.accountId) continue
        balances[balance.accountId] = balance.balance
        if (balance.parts) parts[balance.accountId] = balance.parts
      }
      return {
        id: snapshot.id,
        year: snapshot.year,
        month: snapshot.month,
        balances,
        ...(Object.keys(parts).length ? { parts } : {}),
        ...(snapshot.version !== undefined ? { version: snapshot.version } : {}),
      }
    })
    .sort((a, b) => a.year - b.year || a.month - b.month)

  // Recurring rules and their pendings keep the server's own ids (#613), and
  // a pending's occurrence key is built from its rule's server id — the same
  // key the domain generator builds from the rule it holds.
  projected.recurringRules = bootstrap.recurringRules.map(
    ({ destinationAccountId, frequency, side, ...rule }) => {
      return {
        ...rule,
        ...projectDestination({ type: rule.type, destinationAccountId }),
        frequency: frequency as RecurringFrequency,
        ...(side ? { side } : {}),
      }
    },
  )
  projected.pendingMovements = bootstrap.pendingMovements.map(
    ({ destinationAccountId, accountingMonth, status, side, ...pending }) => {
      return {
        ...pending,
        ...(side ? { side } : {}),
        ...projectDestination({ type: pending.type, destinationAccountId }),
        ...(accountingMonth != null && accountingMonth !== monthFromISO(pending.occurrenceDate)
          ? { accountingMonth: accountingMonth as Month }
          : {}),
        status: status as PendingMovementStatus,
      }
    },
  )

  // One instrument per tracking link, defined once by the catalog row
  // (#622); a link whose create is still queued carries its definition on
  // the queued row until the server catalog row arrives.
  projected.instruments = bootstrap.userInstruments.flatMap((link) => {
    const catalogId = link.instrumentId ?? ''
    const catalog = catalogById.get(catalogId)
    // The link row's own identity and seen version (#624), so editing or
    // removing the link needs no cache lookup.
    const linkFields = {
      trackingId: link.id,
      ...(link.version !== undefined ? { version: link.version } : {}),
    }
    if (catalog) {
      // The catalog row arrives decoded (#620): its fields travel as-is.
      return [
        {
          id: catalog.id,
          type: catalog.type,
          symbol: catalog.symbol,
          market: catalog.market,
          currency: catalog.currency,
          ...(catalog.provider ? { provider: catalog.provider } : {}),
          ...(catalog.quoteSymbol ? { quoteSymbol: catalog.quoteSymbol } : {}),
          active: true,
          ...linkFields,
        } satisfies Instrument,
      ]
    }
    if (typeof link.symbol === 'string' && link.symbol) {
      return [
        {
          id: catalogId || link.id,
          type: isInstrumentType(link.type) ? link.type : 'stock',
          symbol: link.symbol,
          market: link.market ?? '',
          currency: link.currency || projected.currency,
          ...(typeof link.provider === 'string' && link.provider
            ? { provider: link.provider }
            : {}),
          ...(typeof link.quoteSymbol === 'string' && link.quoteSymbol
            ? { quoteSymbol: link.quoteSymbol }
            : {}),
          active: true,
          ...linkFields,
        } satisfies Instrument,
      ]
    }
    if (catalogId) {
      // An acknowledged link whose catalog row has not reached the extras
      // yet (the pull that would bootstrap it is failing, #491): keep the
      // instrument present by its catalog id, tracking id and version
      // (#624) until the refresh brings its definition — dropping it would
      // lose the very reference a dependent link is waiting on.
      return [
        {
          id: catalogId,
          type: isInstrumentType(link.type) ? link.type : 'stock',
          symbol: '',
          market: link.market ?? '',
          currency: link.currency || projected.currency,
          active: true,
          ...linkFields,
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
      if (!projected.instruments.some((item) => item.id === instrument.id)) return []
      const latest = (instrument.quotes ?? [])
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
