import type { DashboardLayoutPreference } from '../lib/dashboard-layout'
import type { MovementProvenance } from '../lib/integration-types'
import type { InvestmentGrouping } from '../lib/investment-grouping'
import type { Month } from '../lib/month'
import type { CloseParts } from '../lib/wealth-snapshots'
import type {
  DecodedAccount,
  DecodedBudgetEntry,
  DecodedCatalogInstrument,
  DecodedCategory,
  DecodedContribution,
  DecodedGoal,
  DecodedPendingMovement,
  DecodedRecurringRule,
  DecodedSettings,
  DecodedStockeventsCashEntry,
  DecodedStockeventsMapping,
  DecodedSubscription,
  DecodedTransaction,
  DecodedWealthSnapshot,
} from '../lib/server/sync/command-schemas'

/**
 * Schema types are readonly; the `State` is the mutable working copy the
 * stores edit in place, so derivations drop the readonly modifier (#620).
 */
type Writable<T> = { -readonly [K in keyof T]: T[K] }

export const TRANSACTION_TYPES = ['income', 'expense', 'saving', 'investment'] as const
export type TransactionType = (typeof TRANSACTION_TYPES)[number]
export const SUBSCRIPTION_FREQUENCIES = ['weekly', 'monthly', 'quarterly', 'yearly'] as const
export type SubscriptionFrequency = (typeof SUBSCRIPTION_FREQUENCIES)[number]
export const INVESTMENT_SIDES = ['buy', 'sell', 'opening'] as const
export type InvestmentSide = (typeof INVESTMENT_SIDES)[number]
export type BudgetType = TransactionType
export type TxSortColumn = 'date' | 'amount' | 'account' | 'type' | 'category' | 'description'
export type SortDirection = 'asc' | 'desc'
export type TransactionsSubTab = 'registry' | 'subscriptions'
export const ACCOUNT_KINDS = ['cash', 'investment', 'liability'] as const
export type AccountKind = (typeof ACCOUNT_KINDS)[number]
export const INSTRUMENT_TYPES = ['stock', 'etf', 'fund', 'crypto'] as const
export type InstrumentType = (typeof INSTRUMENT_TYPES)[number]
export type QuoteStatus = 'fresh' | 'stale' | 'unavailable'

/** Quote providers an instrument can point at. */
export type QuoteProvider = 'yahoo' | 'coingecko'

/**
 * What the price represents: `delayed` when the provider says so
 * (e.g. Yahoo `exchangeDataDelayedBy`), `unknown` when the plan or feed
 * doesn't document it. Never claim `live` without proof.
 */
export type QuoteDataType = 'live' | 'delayed' | 'eod' | 'unknown'
export type RecurringFrequency = 'daily' | 'weekly' | 'monthly' | 'monthEnd' | 'yearly'
export type PendingMovementStatus = 'pending' | 'confirmed' | 'skipped' | 'cancelled'
/**
 * A category as the server stores it (#607): its own id, kind, name, order
 * and emoji override. The lists "by type" the UI shows are derived readings
 * of this one collection (`src/lib/categories.ts`), never stored apart.
 * Derived from the entity's row schema (#620): the decoded row, `version`
 * included — the version this device saw, which an edit or removal sends
 * as its base (#624). Absent while its create has not been acknowledged.
 */
export type Category = Writable<DecodedCategory>

/**
 * One budget cell: the planned amount for a category in a year and month
 * (GLOSSARY). Its identity is those three together — there is no row id of
 * its own in the client model (#609). Derived from the budget entry schema;
 * its server `id` and seen `version` ride along (#624) so an edit can
 * address the row and its version without another lookup.
 */
export type BudgetCell = Writable<
  Pick<DecodedBudgetEntry, 'categoryId' | 'year' | 'month' | 'amount'>
> & {
  id?: string
  version?: number
}
/**
 * The slot keys a wealth goal (objetivo de patrimonio) is stored under: its
 * `key` on the server. They are a domain catalogue (#612) — the titles,
 * group and order live in `src/domain/goals/view-model.ts` — not a set of
 * goals the client invents: a slot with no stored row does not exist.
 */
export type GoalKey =
  'short' | 'medium' | 'long' | 'investmentTotal' | 'investmentFunds' | 'investmentCrypto'

/**
 * A goal as the server stores it (#612): its own id and its `key` — a slot
 * key on a wealth goal, `saving:<id>` on a savings goal (objetivo de
 * ahorro), whose progress is the sum of the savings of its category. One
 * collection; «the savings goals» and «the wealth goal of a slot» are
 * derived readings of it (`src/lib/goals.ts`), never parallel lists.
 * Derived from the goal schema (#620); the deadline fields are optional in
 * the `State` because only a savings goal carries the whole plan.
 */
export type Goal = Writable<Omit<DecodedGoal, 'targetYear' | 'targetMonth' | 'monthlyAmount'>> & {
  /** A wealth goal's target year; a savings goal's deadline year (with `targetMonth`). */
  targetYear?: number
  /** A savings goal's deadline month (1-12, ADR 0008); absent means no deadline. */
  targetMonth?: number
  /** What the user plans to put into a savings goal each month; absent when never planned. */
  monthlyAmount?: number
}

/**
 * An account as the server stores it (#608): its own id and its `kind` —
 * cash, investment or liability. The State keeps one collection of these;
 * «the cash accounts», «the investment accounts» and friends are derived
 * readings of it (`src/lib/accounts.ts`), never parallel lists. An account
 * is a place where money is (ADR 0011): it has no symbol.
 * Derived from the account schema (#620): the decoded row, `version`
 * included (#624).
 */
export type Account = Writable<DecodedAccount>

/** An account, under its old name in code that only needs identity and balance. */
export type Entity = Account

/**
 * A movement as the server stores it (#611): its own id — the primary key
 * minted at creation — and the nested operation flattened into the fields
 * below (see the decision in `docs/architecture/sync.md`). References to
 * accounts, categories and instruments are ids, never names.
 * Derived from the transaction schema (#620): the decoded row already
 * carries the flattened operation (#623); month and currency are the
 * projection's to derive from it.
 */
export type Transaction = Writable<
  Omit<
    DecodedTransaction,
    | 'accountingMonth'
    | 'currency'
    | 'destinationAccountId'
    | 'description'
    | 'declared'
    | 'time'
    | 'symbol'
  >
> & {
  /** 1-12, like everywhere else (ADR 0008): the persisted accounting month, else the date's. */
  month: Month
  /**
   * A saving's cash destination, or an investment's investment account —
   * mandatory on every investment operation (#622, ADR 0012): it, alone,
   * says which account the position is in.
   */
  destinationAccountId?: string
  description: string
  time?: string
  declared?: boolean
  movementCurrency?: string
  /**
   * The visible symbol of its instrument (ADR 0012): a derived reading for
   * display, projected from the instrument — never stored or synced on the
   * movement or on a template. Templates carry the instrument's catalog id.
   */
  symbol?: string
  /** What identifies a subscription charge: its subscription and the date it fell due. */
  subscriptionId?: string
  subscriptionChargeDate?: string
  /** Generic provenance (provider link and/or confirmed recurring occurrence), derived by the projection (#659). */
  provenance?: MovementProvenance
  /** The fulfilment occurrence linked to this movement, derived by the projection (#656). */
  occurrenceId?: string
}

/**
 * A subscription, derived from its row schema (#620): `active` is the
 * decoded `isActive` flag; the dates stay strings the projection completes
 * (a stored start may be unusable, see `state-projection.ts`).
 */
export type Subscription = Writable<
  Omit<DecodedSubscription, 'createdAt' | 'frequency' | 'startDate' | 'nextChargeDate'>
> & {
  frequency: SubscriptionFrequency
  startDate: string
  nextChargeDate: string
}

/**
 * An instrument as the shared catalog defines it (#622, ADR 0012): identity
 * is its visible `symbol` + `market` (crypto uses the `cripto` market);
 * provider and ticker are only its price source, kept once in the catalog.
 * The per-user `user_instruments` row is just the tracking link between a
 * person and a catalog id — it carries no copy of these fields, no fixed
 * account and no opening/manual units: the position comes only from
 * movements (the opening one included). Derived from the catalog schema
 * (#620): the decoded catalog row, plus what the tracking link adds.
 */
export type Instrument = Writable<
  Omit<DecodedCatalogInstrument, 'normalizedSymbol' | 'userInstrument' | 'quotes'>
> & {
  active: boolean
  /**
   * Id of this person's tracking link (`user_instruments.id`), as projected
   * from the link row (#624): the catalog id above is what references carry,
   * but editing or removing the link addresses the link row by this id.
   */
  trackingId?: string
  /** The tracking link's version as seen (#624); absent while its create is queued. */
  version?: number
}

/** What a market lookup (quote, closes, history) needs to find an instrument. */
export type InstrumentQuoteSource = Pick<Instrument, 'symbol' | 'quoteSymbol' | 'type' | 'currency'>

export interface Quote {
  instrumentId: string
  price: number
  currency: string
  timestamp: string
  /** When this quote was retrieved, even if the provider sent no market time. */
  fetchedAt: string
  /** What `timestamp` holds: provider market time, or the retrieval fallback. */
  dataType: QuoteDataType
  source: string
  status: QuoteStatus
  isStale: boolean
  /** The source failed: it is the last price it gave, served in its place. */
  isFallback?: true
  previousClose: number | null
  changePercent: number | null
}

/**
 * A recurring rule as the server stores it (#613): its own id — the primary
 * key minted at creation — and a movement template plus a calendar. The
 * State keeps one collection of these; its pendings hang off the rule by
 * this id, never by a local correlation id. Derived from the rule schema
 * (#620): decoded `status` is `active`, `name` is `description`, and the
 * destination only travels on the types that carry one. An investment rule
 * carries its catalog `instrumentId` (#654).
 */
export type RecurringRule = Writable<
  Omit<DecodedRecurringRule, 'destinationAccountId' | 'frequency'>
> & {
  destinationAccountId?: string
  frequency: RecurringFrequency
}

/**
 * A pending movement as the server stores it (#613): its own id, the id of
 * the rule that generated it, and the movement template it will record when
 * confirmed. «The open pendings» are a derived reading of this one
 * collection (`src/lib/recurring.ts`), never a parallel list. Derived from
 * the pending schema (#620): `occurrenceKey` is built by the schema from
 * `ruleId` and `occurrenceDate`. An investment occurrence carries its
 * catalog `instrumentId` (#654).
 */
export type PendingMovement = Writable<
  Omit<DecodedPendingMovement, 'destinationAccountId' | 'accountingMonth' | 'status'>
> & {
  destinationAccountId?: string
  /** Mes en el que cuenta al confirmarse, si difiere del de `occurrenceDate` (#573). */
  accountingMonth?: Month
  status: PendingMovementStatus
}

/**
 * A wealth snapshot as the server stores it (#610): its own id, its year and
 * month, and one balance per account, keyed by account id. The State keeps
 * every snapshot of every year in this one collection; «the snapshots of the
 * active year» and «the balances of the cash accounts» are derived readings
 * of it (`src/lib/wealth-snapshots.ts`), never stored apart — an account's
 * type is the `kind` it carries (#608), not a bucket of the snapshot.
 * Derived from the snapshot schema (#620); balances arrive as rows and the
 * projection keys them by account.
 */
export type WealthSnapshot = Writable<Omit<DecodedWealthSnapshot, 'balances'>> & {
  /** Balance of each account in this snapshot, by the account's own id. */
  balances: Record<string, number>
  /** What each account held when it was closed, by the account's own id. */
  parts?: Record<string, CloseParts>
}

/**
 * A contribution, derived from its schema (#620) plus the readings the
 * projection derives from the stored amount and allocations: `flow`,
 * `flowSource` and `warnings` never come from the server.
 */
export type Contribution = Writable<
  Omit<DecodedContribution, 'portfolioDate' | 'portfolioValue' | 'flow' | 'allocations'>
> & {
  portfolioDate: string
  portfolioValue: number
  flow: number
  flowAllocations?: Array<{
    accountId: string
    amount: number
  }>
  /**
   * Where `flow` comes from (#612): the sum of its per-account allocations
   * (`allocations`), or the flow stored directly on the contribution
   * (`direct`). Derived at read time, never stored on the server.
   */
  flowSource?: 'allocations' | 'direct'
  warnings?: string[]
}

/**
 * A Stock Events symbol mapping in the `State`, derived from its row schema
 * (#620): `symbol`/`targetSymbol` are the stored `stockeventsSymbol` as the
 * UI shows it (uppercased by the projection).
 */
export type StockEventsSymbolMapping = Writable<
  Omit<
    DecodedStockeventsMapping,
    'id' | 'version' | 'categoryId' | 'stockeventsSymbol' | 'watchlistId'
  >
> & {
  symbol: string
  watchlistId: string
  /** Ticker tal y como lo conoce Stock Events (p. ej. AGED.MI); vacío = usar `symbol`. */
  targetSymbol: string
}

/** A Stock Events cash mapping, derived from the settings schema (#620). */
export type StockEventsCashMapping = Writable<
  Omit<NonNullable<DecodedSettings['stockeventsCashMappings']>[number], 'accountId'>
> & {
  accountId: string
}

export type StockEventsCashSyncEntry = Writable<
  Omit<DecodedStockeventsCashEntry, 'id' | 'version' | 'accountId'>
> & {
  accountId: string
}

export interface StockEventsSettings {
  enabled: boolean
  apiKey: string
  /** Buys/sells synced to Stock Events move the watchlist cash (`toCash`). */
  tradesToCash?: boolean
  symbolMappings: StockEventsSymbolMapping[]
  cashMappings?: StockEventsCashMapping[]
  cashSyncEntries?: StockEventsCashSyncEntry[]
}

export interface State {
  dashboardLayout: DashboardLayoutPreference | null
  /** How the cover of Inversión groups its positions (#562). */
  investmentGrouping: InvestmentGrouping
  onboardingPresented: boolean
  onboardingDismissed: boolean
  onboardingCompleted: boolean
  /** The setup wizard's step to resume at (0 «Cómo empiezas» … 6 «Listo»). */
  onboardingStep: number
  /** The guided tour (#527), seen or skipped, on the desktop and on the mobile frame. */
  tourDesktopSeen: boolean
  tourMobileSeen: boolean
  /** The theme chosen by the user, shared by their devices; `null` lets each device decide. */
  theme: string | null

  year: number
  currency: string
  twrLiquidityAccountIds: string[]
  /** Every account, by the server's id and with its kind (#608). */
  accounts: Account[]
  /** The user's categories, by the server's own id (#607). */
  categories: Category[]
  transactions: Transaction[]
  subscriptions: Subscription[]
  /** Every wealth snapshot, of every year, by the server's id (#610). */
  wealthSnapshots: WealthSnapshot[]
  /**
   * Every budget cell, of every year, as the server stores them (#609).
   * One year's 12-month plan per category is a derived reading
   * (`src/lib/budget-cells.ts`), never a stored array.
   */
  budgetCells: BudgetCell[]
  /** Every goal, by the server's id and key (#612): wealth and savings goals together. */
  goals: Goal[]
  contributions: Contribution[]
  instruments: Instrument[]
  quotes: Record<string, Quote>
  recurringRules: RecurringRule[]
  pendingMovements: PendingMovement[]
  stockEvents: StockEventsSettings
}

export interface ContributionMetricRow {
  id: string
  date: string
  amount: number
  portfolioValue: number
  flow: number
  nav: number
  unitsBefore: number
  unitsAfter: number
  periodReturn: number | null
  cumulativeReturn: number | null
}

export const MONTHS = [
  'ENERO',
  'FEBRERO',
  'MARZO',
  'ABRIL',
  'MAYO',
  'JUNIO',
  'JULIO',
  'AGOSTO',
  'SEPTIEMBRE',
  'OCTUBRE',
  'NOVIEMBRE',
  'DICIEMBRE',
] as const

export const SECTION_ROUTE_MAP = {
  dashboard: '/dashboard',
  transactions: '/movimientos',
  budget: '/presupuesto',
  wealth: '/patrimonio',
  investment: '/inversion',
  goals: '/objetivos',
  settings: '/configuracion',
  data: '/datos',
} as const

export type SectionId = keyof typeof SECTION_ROUTE_MAP

export const ROUTE_SECTION_MAP: Record<string, SectionId> = Object.fromEntries(
  Object.entries(SECTION_ROUTE_MAP).map(([sectionId, routePath]) => [routePath, sectionId]),
) as Record<string, SectionId>

const GOAL_KEYS = [
  'short',
  'medium',
  'long',
  'investmentTotal',
  'investmentFunds',
  'investmentCrypto',
] as const
const ENTITY_KEYS = ACCOUNT_KINDS

export function isSectionId(value: string): value is SectionId {
  return Object.prototype.hasOwnProperty.call(SECTION_ROUTE_MAP, value)
}

export function isAccountKind(value: string): value is AccountKind {
  return (ENTITY_KEYS as readonly string[]).includes(value)
}

export function isBudgetType(value: string): value is BudgetType {
  return (TRANSACTION_TYPES as readonly string[]).includes(value)
}

export function isTransactionType(value: string): value is TransactionType {
  return (TRANSACTION_TYPES as readonly string[]).includes(value)
}

export function isSubscriptionFrequency(value: string): value is SubscriptionFrequency {
  return (SUBSCRIPTION_FREQUENCIES as readonly string[]).includes(value)
}

export function isInstrumentType(value: unknown): value is InstrumentType {
  return (INSTRUMENT_TYPES as readonly unknown[]).includes(value)
}

export function isInvestmentSide(value: string): value is InvestmentSide {
  return (INVESTMENT_SIDES as readonly string[]).includes(value)
}

export function isGoalKey(value: string): value is GoalKey {
  return (GOAL_KEYS as readonly string[]).includes(value)
}
