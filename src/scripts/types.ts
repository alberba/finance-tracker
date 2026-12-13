import type { DashboardLayoutPreference } from '../lib/dashboard-layout'
import type { InvestmentGrouping } from '../lib/investment-grouping'
import type { Month } from '../lib/month'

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
 */
export interface Category {
  id: string
  kind: BudgetType
  name: string
  sortOrder: number
  /** User-chosen emoji override; absent falls back to the built-in map. */
  emoji?: string | null
}

/**
 * One budget cell: the planned amount for a category in a year and month
 * (GLOSSARY). Its identity is those three together — there is no row id of
 * its own in the client model (#609).
 */
export interface BudgetCell {
  categoryId: string
  year: number
  /** 1-12, like everywhere else (ADR 0008). */
  month: Month
  amount: number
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
 */
export interface Goal {
  id: string
  key: string
  /** Id of the saving category a savings goal sums; null on a wealth goal. */
  categoryId: string | null
  name: string
  targetAmount: number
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
 */
export interface Account {
  id: string
  kind: AccountKind
  name: string
  openingBalance: number
  /**
   * Retired (e.g. an ETF account merged into an instrument). It stays in
   * the state so its history still resolves, but is not offered for new movements.
   */
  archived?: boolean
}

/** An account, under its old name in code that only needs identity and balance. */
export type Entity = Account

/**
 * A movement as the server stores it (#611): its own id — the primary key
 * minted at creation — and the nested operation flattened into the fields
 * below (see the decision in `docs/architecture/sync.md`). References to
 * accounts, categories and instruments are ids, never names.
 */
export interface Transaction {
  remoteOperation?: import('../lib/bitvavo-types').RemoteOperation
  id: string
  date: string
  month: Month
  type: TransactionType
  accountId: string
  /**
   * A saving's cash destination, or an investment's investment account —
   * mandatory on every investment operation (#622, ADR 0012): it, alone,
   * says which account the position is in.
   */
  destinationAccountId?: string
  categoryId: string | null
  description: string
  amount: number
  time?: string
  /**
   * The visible symbol of its instrument (ADR 0012): a derived reading for
   * display, projected from the instrument — never stored or synced on the
   * movement. Templates (rules/pendings) still carry their typed symbol
   * until #623.
   */
  symbol?: string
  /** Catalog instrument id (ADR 0012); every investment movement has one. */
  instrumentId?: string
  side?: InvestmentSide
  unitPrice?: number
  units?: number
  fee?: number
  movementCurrency?: string
  declared?: boolean
  subscriptionId?: string
  subscriptionChargeDate?: string
  createdAt?: string
}

export interface Subscription {
  id: string
  name: string
  amount: number
  accountId: string
  categoryId: string | null
  frequency: SubscriptionFrequency
  startDate: string
  nextChargeDate: string
  active: boolean
}

/**
 * An instrument as the shared catalog defines it (#622, ADR 0012): identity
 * is its visible `symbol` + `market` (crypto uses the `cripto` market);
 * provider and ticker are only its price source, kept once in the catalog.
 * The per-user `user_instruments` row is just the tracking link between a
 * person and a catalog id — it carries no copy of these fields, no fixed
 * account and no opening/manual units: the position comes only from
 * movements (the opening one included).
 */
export interface Instrument {
  /** Catalog id (`market_instruments.id`): the only meaning of an instrument reference. */
  id: string
  type: InstrumentType
  symbol: string
  /** Provider ticker; absent means the visible symbol is used for lookup. */
  quoteSymbol?: string | null
  market: string
  currency: string
  /** Price source; absent/null means the instrument has none and is valued at its last operation's price. */
  provider?: string | null
  active: boolean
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
  previousClose: number | null
  changePercent: number | null
}

/**
 * A recurring rule as the server stores it (#613): its own id — the primary
 * key minted at creation — and a movement template plus a calendar. The
 * State keeps one collection of these; its pendings hang off the rule by
 * this id, never by a local correlation id.
 */
export interface RecurringRule {
  id: string
  type: TransactionType
  accountId: string
  destinationAccountId?: string
  categoryId: string | null
  description: string
  amount: number
  symbol?: string
  side?: InvestmentSide
  units?: number
  unitPrice?: number
  fee?: number
  time?: string
  frequency: RecurringFrequency
  interval: number
  startDate: string
  endDate: string | null
  active: boolean
  lastExecutionDate: string | null
  nextOccurrenceDate: string | null
}

/**
 * A pending movement as the server stores it (#613): its own id, the id of
 * the rule that generated it, and the movement template it will record when
 * confirmed. «The open pendings» are a derived reading of this one
 * collection (`src/lib/recurring.ts`), never a parallel list.
 */
export interface PendingMovement {
  id: string
  occurrenceKey: string
  ruleId: string
  occurrenceDate: string
  /** Mes en el que cuenta al confirmarse, si difiere del de `occurrenceDate` (#573). */
  accountingMonth?: Month
  type: TransactionType
  accountId: string
  destinationAccountId?: string
  categoryId: string | null
  description: string
  amount: number
  symbol?: string
  side?: InvestmentSide
  units?: number
  unitPrice?: number
  fee?: number
  time?: string
  status: PendingMovementStatus
  createdAt: string
  updatedAt: string
  transactionId: string | null
}

/**
 * A wealth snapshot as the server stores it (#610): its own id, its year and
 * month, and one balance per account, keyed by account id. The State keeps
 * every snapshot of every year in this one collection; «the snapshots of the
 * active year» and «the balances of the cash accounts» are derived readings
 * of it (`src/lib/wealth-snapshots.ts`), never stored apart — an account's
 * type is the `kind` it carries (#608), not a bucket of the snapshot.
 */
export interface WealthSnapshot {
  id: string
  year: number
  /** 1-12, like everywhere else (ADR 0008). */
  month: Month
  /** Balance of each account in this snapshot, by the account's own id. */
  balances: Record<string, number>
}

export interface Contribution {
  id: string
  date: string
  amount: number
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

export interface StockEventsSymbolMapping {
  symbol: string
  sync: boolean
  watchlistId: string
  /** Ticker tal y como lo conoce Stock Events (p. ej. AGED.MI); vacío = usar `symbol`. */
  targetSymbol: string
  hidden: boolean
}

export interface StockEventsCashMapping {
  accountId: string
  watchlistId: string
}

export interface StockEventsCashSyncEntry {
  contributionDate: string
  accountId: string
  watchlistId: string
  syncedAmount: number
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
