import { INSTRUMENT_TYPE_LABEL, providerLabel } from '../../../domain/investment/instrument-labels'
import { ruleMonthlyEquivalent } from '../../../domain/investment/view-model'
import { frequencyText } from '../../../domain/recurring/occurrences'
import { isTrade, isTransfer, netSign } from '../../../domain/transactions/movement-types'
import type { AssetRowViewModel, StockEventsSyncSummary } from '../../../domain/settings/view-model'
import type { PriceSourceTarget } from '../../../composables/usePriceSourceRequest'
import type { NeonTheme } from '../../../lib/client/neon-theme'
import { activeEntities, accountsOfKind } from '../../../domain/accounts/accounts'
import { formatMoney, formatShortDate, formatSignedMoney } from '../../../lib/format'
import { parseMoneyInput, withoutCurrency } from '../../../lib/number'
import { categoryNameOf } from '../../../domain/categories/categories'
import { rulesThatGeneratePendings } from '../../../domain/recurring/rules-and-pendings'
import { PROVIDERS } from '../../providers'
import type {
  Account,
  Category,
  PendingMovement,
  RecurringRule,
  State,
  Transaction,
} from '../../../domain/model'

// Configuración (artboard «Configuración · 2560 px», #443):
// the figures, states and labels its tables show. The components only paint
// what these functions return.

/** The apartados of the index, in the order of the page. */
export const SETTINGS_PARTS = [
  {
    id: 'cuentas',
    label: 'Cuentas',
    icon: 'M4 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a1 1 0 0 1-1-1V7zM16 13h2',
  },
  { id: 'activos', label: 'Activos', icon: 'M3 17l6-6 4 4 8-8M15 7h6v6' },
  { id: 'pasivos', label: 'Pasivos', icon: 'M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h4' },
  {
    id: 'categorias',
    label: 'Categorías',
    icon: 'M3 12V4h8l10 10-8 8zM7.5 7.5h.01',
  },
  {
    id: 'recurrentes',
    label: 'Recurrentes',
    icon: 'M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4',
  },
  {
    id: 'preferencias',
    label: 'Preferencias',
    icon: 'M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1M15 4v4M9 10v4M17 16v4',
  },
  {
    id: 'seguridad',
    label: 'Acceso y seguridad',
    icon: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  },
  {
    id: 'conexiones',
    label: 'Conexiones',
    icon: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  },
] as const

/** A connection with a page of its own, under Conexiones and not in the index. */
export const STOCK_EVENTS_PAGE = {
  id: 'stock-events',
  label: 'Stock Events',
  parent: { id: 'conexiones', label: 'Conexiones' },
} as const

export type SettingsPageId = (typeof STOCK_EVENTS_PAGE)['id']

export type SettingsPartId = (typeof SETTINGS_PARTS)[number]['id']

/** The lists of Categorías, in the order of the page. */
export const CATEGORY_KINDS = [
  { kind: 'income', tagsKey: 'incomeCategories', label: 'Ingresos', noun: 'de ingresos' },
  { kind: 'expense', tagsKey: 'expenseCategories', label: 'Gastos', noun: 'de gastos' },
  { kind: 'saving', tagsKey: 'savingCategories', label: 'Ahorro', noun: 'de ahorro' },
  { kind: 'investment', tagsKey: 'investmentCategories', label: 'Inversión', noun: 'de inversión' },
] as const

/** An amount typed in a field, as euros; null when it is not a number. */
export function parseAmount(text: string): number | null {
  const value = parseMoneyInput(text)
  return Number.isFinite(value) ? value : null
}

/** The working year typed in Preferencias; null when outside what the app handles. */
export function parseYear(text: string): number | null {
  const value = Number(text.trim())
  return Number.isInteger(value) && value >= 2000 && value <= 2100 ? value : null
}

/** The currency typed in Preferencias: three letters, upper case; null otherwise. */
export function parseCurrency(text: string): string | null {
  const value = text.trim().toUpperCase()
  return /^[A-Z]{3}$/.test(value) ? value : null
}

/**
 * The starting balance typed for a new item, as the text the store takes:
 * empty is zero, a number is itself, anything else is null (not accepted).
 */
export function openingBalanceText(text: string): string | null {
  if (!withoutCurrency(text)) return '0'
  const value = parseAmount(text)
  return value === null ? null : String(value)
}

export interface AccountRow {
  id: string
  name: string
  openingBalance: number
  /** «En liquidez · Efectivo EUR» (its Stock Events list, if any) when its cash counts as liquidity; else empty. */
  liquidity: string
}

export interface AccountsTable {
  rows: AccountRow[]
  total: number
}

/** The accounts with their starting balance and what the portfolio does with their cash. */
export function accountsTable(
  accounts: ReadonlyArray<{
    id: string
    name: string
    openingBalance: number
    twrLiquidity: boolean
    cashWatchlistId: string
  }>,
  watchlistName: (id: string) => string,
): AccountsTable {
  const rows = accounts.map((account) => ({
    id: account.id,
    name: account.name,
    openingBalance: account.openingBalance,
    liquidity: account.twrLiquidity
      ? ['En liquidez', account.cashWatchlistId && watchlistName(account.cashWatchlistId)]
          .filter(Boolean)
          .join(' · ')
      : '',
  }))
  return {
    rows,
    total: accounts.reduce((sum, account) => sum + account.openingBalance, 0),
  }
}

export const movementCount = (count: number): string =>
  count === 1 ? '1 movimiento' : `${count} movimientos`

export interface AssetRow {
  id: string
  name: string
  openingBalance: number
  /** «ETF · En la lista»: what it is and that Stock Events has it. */
  detail: string
  /** The instrument whose quote the row sets; null when the asset holds none yet. */
  instrumentId: string | null
  /** The first symbol the asset trades under; empty without one. */
  symbol: string
  /** What the quote field is named after: the asset, or the instrument asked for among several. */
  quoted: string
  /** The provider ticker it is quoted by (`XDWH.DE`, an ISIN…); empty without a quote instrument. */
  ticker: string
  /** Where its price comes from; empty without a quote instrument. */
  provider: string
  /** What needs a look: movements to link or a symbol Stock Events cannot sync. */
  warning: string
  /** Movements to move onto one of its instruments; null when there is none. */
  link: { instrumentId: string; count: number } | null
}

export interface AssetsTable {
  rows: AssetRow[]
  total: number
  /** Assets that need a look, for the «1 aviso en Activos» of the header. */
  alerts: number
}

/** The investment assets with their quote, their links and how they sync. */
export function assetsTable(
  assets: ReadonlyArray<
    Pick<AssetRowViewModel, 'id' | 'name' | 'openingBalance' | 'instruments' | 'symbols'> & {
      sync: StockEventsSyncSummary
    }
  >,
  /** An instrument to give a price source to: its account's row sets the quote of that one. */
  target: PriceSourceTarget | null = null,
): AssetsTable {
  const rows = assets.map((asset) => {
    const wanted =
      target?.accountId === asset.id
        ? asset.instruments.find(({ id }) => id === target.instrumentId)
        : undefined
    const instrument = wanted ?? asset.instruments[0]
    // Two instruments with the same symbol claim each other's movements: the one with more
    // of its own keeps them.
    const keeper = asset.instruments
      .filter(({ pending }) => pending > 0)
      .toSorted((a, b) => b.linked - a.linked)[0]
    return {
      id: asset.id,
      name: asset.name,
      openingBalance: asset.openingBalance,
      detail: [
        instrument ? INSTRUMENT_TYPE_LABEL[instrument.type] : '',
        asset.sync.tone === 'gain' ? asset.sync.label : '',
      ]
        .filter(Boolean)
        .join(' · '),
      instrumentId: instrument?.id ?? null,
      symbol: wanted?.symbol ?? asset.symbols[0] ?? '',
      quoted: wanted?.symbol ?? asset.name,
      ticker: instrument?.provider ? instrument.quoteSymbol || instrument.symbol : '',
      provider: instrument ? providerLabel(instrument.provider) : '',
      warning: keeper
        ? `Revisar ${movementCount(keeper.pending)}`
        : asset.sync.tone === 'warn'
          ? asset.sync.label
          : '',
      link: keeper ? { instrumentId: keeper.id, count: keeper.pending } : null,
    }
  })
  return {
    rows,
    total: assets.reduce((sum, asset) => sum + asset.openingBalance, 0),
    alerts: rows.filter((row) => row.warning).length,
  }
}

/** «1 aviso en Activos», «3 avisos en Activos»; empty when there is none. */
export function alertsLabel(alerts: number): string {
  if (alerts === 0) return ''
  return alerts === 1 ? '1 aviso en Activos' : `${alerts} avisos en Activos`
}

export interface LiabilitiesTable {
  rows: Account[]
  total: number
}

export function liabilitiesTable(liabilities: readonly Account[]): LiabilitiesTable {
  return {
    rows: [...liabilities],
    total: liabilities.reduce((sum, liability) => sum + liability.openingBalance, 0),
  }
}

export interface RuleRow {
  id: string
  name: string
  /** «Ocio · Cuenta nómina». */
  detail: string
  frequency: string
  /** The next date, or why there is none. */
  next: string
  /** The amount with its sign; savings move money between accounts and carry none. */
  amount: string
  income: boolean
  active: boolean
}

export interface RulesTable {
  rows: RuleRow[]
  /** What the active rules add to the month, savings aside. */
  net: number
  netText: string
}

/** The income, expense and saving rules (investment ones live in Inversión) and their month. */
export function rulesTable(
  rules: readonly RecurringRule[],
  accounts: readonly Account[],
  categories: readonly Category[],
  currency: string,
): RulesTable {
  const own = rulesThatGeneratePendings(rules)
  const rows = own.map((rule) => ({
    id: rule.id,
    name: rule.description,
    detail: `${categoryNameOf(categories, rule.categoryId)} · ${accounts.find((account) => account.id === rule.accountId)?.name ?? ''}`,
    frequency: frequencyText(rule),
    next:
      rule.active && rule.nextOccurrenceDate
        ? formatShortDate(rule.nextOccurrenceDate)
        : rule.active
          ? 'Sin vencimientos'
          : 'En pausa',
    amount: isTransfer(rule.type)
      ? formatMoney(rule.amount, currency)
      : formatSignedMoney(netSign(rule.type) * rule.amount, currency),
    income: netSign(rule.type) > 0,
    active: rule.active,
  }))
  const net = own
    .filter((rule) => rule.active && !isTransfer(rule.type))
    .reduce((sum, rule) => sum + netSign(rule.type) * ruleMonthlyEquivalent(rule), 0)
  return { rows, net, netText: `≈ ${formatSignedMoney(net, currency)}` }
}

export interface InvestmentRuleRow {
  id: string
  name: string
  detail: string
  frequency: string
  next: string
  amount: string
  active: boolean
  /** Saved before a purchase needed its investment account: it does nothing until it has one. */
  incomplete: boolean
}

/** The recurring purchases, listed apart from the rules that generate pending movements. */
export function investmentRulesTable(
  rules: readonly RecurringRule[],
  accounts: readonly Account[],
  categories: readonly Category[],
  currency: string,
): InvestmentRuleRow[] {
  return rules
    .filter((rule) => isTrade(rule.type))
    .map((rule) => ({
      id: rule.id,
      name: rule.description,
      detail: `${categoryNameOf(categories, rule.categoryId)} · ${accounts.find((account) => account.id === rule.accountId)?.name ?? ''}`,
      frequency: frequencyText(rule),
      next:
        rule.active && rule.nextOccurrenceDate
          ? formatShortDate(rule.nextOccurrenceDate)
          : rule.active
            ? 'Sin vencimientos'
            : 'En pausa',
      amount: formatMoney(rule.amount, currency),
      active: rule.active,
      incomplete: !rule.destinationAccountId,
    }))
}

/** What the active purchases add up to in a month, and when the next one is. */
export function investmentRulesSummary(rules: readonly RecurringRule[], currency: string): string {
  const active = rules.filter((rule) => isTrade(rule.type) && rule.active)
  if (!active.length) return 'Ninguna activa'
  const month = active.reduce((sum, rule) => sum + ruleMonthlyEquivalent(rule), 0)
  const next = active.flatMap((rule) => rule.nextOccurrenceDate ?? []).sort()[0]
  return [`≈ ${formatMoney(month, currency)} al mes`, next && `próxima el ${formatShortDate(next)}`]
    .filter(Boolean)
    .join(' · ')
}

export interface OccurrenceHistoryRow {
  id: string
  dateLabel: string
  description: string
  plannedAmount: string
  status: string
  statusLabel: string
  fulfilled: boolean
  linked: boolean
  transactionId: string | null
  movementLabel: string | null
}

export interface RuleHistoryView {
  name: string
  frequency: string
  detail: string
  nextLabel: string
  occurrences: OccurrenceHistoryRow[]
}

const OCCURRENCE_STATUS: Record<string, string> = {
  pending: 'Pendiente',
  confirmed: 'Cumplida',
  skipped: 'Omitida',
  cancelled: 'Cancelada',
}

/** History of one rule: every occurrence with its state and linked Movement (#664). */
export function ruleHistoryView(
  rule: RecurringRule,
  pendingMovements: readonly PendingMovement[],
  transactions: readonly Transaction[],
  accounts: readonly Account[] = [],
  categories: readonly Category[] = [],
  currency = 'EUR',
): RuleHistoryView {
  const transactionsById = new Map(transactions.map((transaction) => [transaction.id, transaction]))
  const occurrences = pendingMovements
    .filter((item) => item.ruleId === rule.id)
    .slice()
    .sort((left, right) => right.occurrenceDate.localeCompare(left.occurrenceDate))
    .map((occurrence): OccurrenceHistoryRow => {
      const movement = occurrence.transactionId
        ? transactionsById.get(occurrence.transactionId)
        : undefined
      const linked = occurrence.status === 'confirmed' && Boolean(occurrence.transactionId)
      const statusLabel =
        occurrence.status === 'confirmed'
          ? linked
            ? 'Cumplida y enlazada'
            : 'Cumplida'
          : (OCCURRENCE_STATUS[occurrence.status] ?? occurrence.status)
      return {
        id: occurrence.id,
        dateLabel: formatShortDate(occurrence.occurrenceDate),
        description: occurrence.description,
        plannedAmount: formatMoney(occurrence.amount, currency),
        status: occurrence.status,
        statusLabel,
        fulfilled: occurrence.status === 'confirmed',
        linked,
        transactionId: occurrence.transactionId,
        movementLabel: movement
          ? `${movement.description || categoryNameOf(categories, movement.categoryId)} · ${formatShortDate(movement.date)} · ${formatMoney(Math.abs(Number(movement.amount) || 0), currency)}`
          : occurrence.transactionId
            ? 'Movimiento vinculado'
            : null,
      }
    })
  return {
    name: rule.description,
    frequency: frequencyText(rule),
    detail: `${categoryNameOf(categories, rule.categoryId)} · ${accounts.find((account) => account.id === rule.accountId)?.name ?? ''}`,
    nextLabel:
      rule.active && rule.nextOccurrenceDate
        ? `Próxima ocurrencia: ${formatShortDate(rule.nextOccurrenceDate)}`
        : rule.active
          ? 'Sin próximas ocurrencias'
          : 'Regla en pausa',
    occurrences,
  }
}

/** The counter beside each apartado of the index; null where it has none. */
export function partCounts(
  state: Pick<State, 'accounts' | 'categories' | 'recurringRules'>,
): Record<SettingsPartId, number | null> {
  return {
    cuentas: accountsOfKind(state.accounts, 'cash').length,
    activos: activeEntities(accountsOfKind(state.accounts, 'investment')).length,
    pasivos: accountsOfKind(state.accounts, 'liability').length,
    categorias: state.categories.length,
    recurrentes: state.recurringRules.length,
    preferencias: null,
    seguridad: null,
    conexiones: PROVIDERS.length,
  }
}

// ---- Mobile (artboard «Configuración · móvil · Pixel 10», #444) ----
// The mobile frame shows an index of the apartados, grouped, each with how much
// it holds; tapping one opens it on its own screen.

/** «Cuenta» has no place in the desktop index (it closes the page there), but it does in mobile. */
export const ACCOUNT_PART = {
  id: 'cuenta',
  label: 'Cuenta',
  icon: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
} as const

export type MobilePartId = SettingsPartId | typeof ACCOUNT_PART.id

export interface MobileIndexItem {
  id: MobilePartId
  label: string
  icon: string
  /** How much it holds, at the end of its row; empty when there is nothing to count. */
  meta: string
}

export interface MobileIndexGroup {
  title: string
  items: MobileIndexItem[]
}

/** The index of the mobile frame: «Datos maestros» and «App y cuenta». */
export function mobileIndex(input: {
  counts: Record<SettingsPartId, number | null>
  alerts: number
  year: number
  currency: string
  /** «Acceso y seguridad» exists (Better Auth sign-in). */
  security: boolean
  /** «Cuenta» exists (not in the demo). */
  account: boolean
}): MobileIndexGroup[] {
  const { counts } = input
  const alerts = input.alerts
    ? ` · ${input.alerts === 1 ? '1 aviso' : `${input.alerts} avisos`}`
    : ''
  const meta = (id: MobilePartId): string => {
    if (id === 'preferencias') return `${input.currency} · ${input.year}`
    if (id === 'cuenta') return ''
    return `${counts[id] ?? ''}${id === 'activos' ? alerts : ''}`
  }
  const parts = [...SETTINGS_PARTS, ACCOUNT_PART]
  const item = (id: MobilePartId): MobileIndexItem => {
    const part = parts.find((candidate) => candidate.id === id)!
    return { id, label: part.label, icon: part.icon, meta: meta(id) }
  }
  const app: MobilePartId[] = ['preferencias', 'seguridad', 'conexiones', 'cuenta']
  return [
    {
      title: 'Datos maestros',
      items: (['cuentas', 'activos', 'pasivos', 'categorias', 'recurrentes'] as const).map(item),
    },
    {
      title: 'App y cuenta',
      items: app
        .filter(
          (id) => (id !== 'seguridad' || input.security) && (id !== 'cuenta' || input.account),
        )
        .map(item),
    },
  ]
}

/** The line under an asset in the mobile list: its symbol and its source, or what to review. */
export function assetMeta(row: AssetRow): string {
  const parts = [row.symbol, row.warning || row.provider].filter(Boolean)
  return parts.length ? parts.join(' · ') : 'Sin cotización'
}

/** The line under a rule in the mobile list. */
export function ruleMeta(row: Pick<RuleRow, 'frequency' | 'next'>): string {
  return `${row.frequency} · ${row.next}`
}

/** The four themes of DESIGN.md (Temas), in the order Preferencias offers them. */
export const THEME_CHOICES: ReadonlyArray<{ value: NeonTheme; label: string }> = [
  { value: 'oscuro-suave', label: 'Oscuro suave' },
  { value: 'oscuro-fuerte', label: 'Oscuro fuerte' },
  { value: 'claro-hueso', label: 'Claro hueso' },
  { value: 'claro-melocoton', label: 'Claro melocotón' },
]
