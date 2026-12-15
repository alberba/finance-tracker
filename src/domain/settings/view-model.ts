import type { StatusTone } from '../investment/quote-status'
import { isUnlinkedMovementForInstrument, normalizeSymbol } from '../investment/symbol-matching'
import { isTrade } from '../transactions/movement-types'
import { categoriesOfKind } from '../../lib/categories'
import { activeEntities } from '../../lib/finance-core'
import { getCategoryEmoji } from '../../scripts/category-emoji'
import { accountsOfKind } from '../../lib/accounts'
import type { Account, BudgetType, Instrument, State } from '../../scripts/types'

export interface CategoryTagViewModel {
  id: string
  name: string
  emoji: string
  /** Whether `emoji` comes from a user-chosen override rather than the default map. */
  isCustomEmoji: boolean
}

export interface SettingsViewModel {
  year: number
  currency: string
  cashAccounts: Account[]
  investmentAccounts: Account[]
  liabilityAccounts: Account[]
  incomeCategories: CategoryTagViewModel[]
  expenseCategories: CategoryTagViewModel[]
  savingCategories: CategoryTagViewModel[]
  investmentCategories: CategoryTagViewModel[]
}

function buildCategoryTags(state: State, kind: BudgetType): CategoryTagViewModel[] {
  return categoriesOfKind(state.categories, kind).map((category) => ({
    id: category.id,
    name: category.name,
    emoji: getCategoryEmoji(kind, category.name, category.emoji),
    isCustomEmoji: Boolean(category.emoji),
  }))
}

export function buildSettingsViewModel(state: State): SettingsViewModel {
  return {
    year: state.year,
    currency: state.currency || 'EUR',
    cashAccounts: accountsOfKind(state.accounts, 'cash'),
    investmentAccounts: accountsOfKind(state.accounts, 'investment'),
    liabilityAccounts: accountsOfKind(state.accounts, 'liability'),
    incomeCategories: buildCategoryTags(state, 'income'),
    expenseCategories: buildCategoryTags(state, 'expense'),
    savingCategories: buildCategoryTags(state, 'saving'),
    investmentCategories: buildCategoryTags(state, 'investment'),
  }
}

export interface AccountRowViewModel {
  id: string
  name: string
  openingBalance: number
  /** Its cash counts as portfolio liquidity for TWR. */
  twrLiquidity: boolean
  /** Stock Events list for the cash of its contributions; only liquidity accounts have one. */
  cashWatchlistId: string
}

/** Each account with everything set about it: liquidity mark and Stock Events cash list. */
export function buildAccountRows(state: State): AccountRowViewModel[] {
  const liquidity = new Set((state.twrLiquidityAccountIds || []).map((id) => String(id)))
  const cash = new Map(
    (state.stockEvents?.cashMappings || []).map((mapping) => [
      mapping.accountId,
      mapping.watchlistId,
    ]),
  )
  return accountsOfKind(state.accounts, 'cash').map((account) => {
    const twrLiquidity = liquidity.has(account.id)
    return {
      id: account.id,
      name: account.name,
      openingBalance: account.openingBalance,
      twrLiquidity,
      cashWatchlistId: twrLiquidity ? (cash.get(account.id) ?? '') : '',
    }
  })
}

export interface InstrumentRowViewModel {
  id: string
  symbol: string
  quoteSymbol?: string
  type: Instrument['type']
  market: string
  currency: string
  provider: string
  /** Movements already linked to the instrument. */
  linked: number
  /** Movements that match it but are not linked yet. */
  pending: number
}

export interface AssetRowViewModel {
  id: string
  name: string
  openingBalance: number
  instruments: InstrumentRowViewModel[]
  linked: number
  pending: number
  /** Stock Events symbols of the asset: its instruments' and its movements', sorted. */
  symbols: string[]
}

export interface AssetsViewModel {
  assets: AssetRowViewModel[]
  /** Symbols in movements that belong to no asset. */
  orphanSymbols: string[]
}

/**
 * Each investment asset with all that hangs from it (#622): the instruments
 * held in it — derived from its movements' destination accounts, since an
 * instrument no longer belongs to one account — the movements linked to
 * them or waiting to be, and the symbols Stock Events syncs for it.
 */
export function buildAssetsViewModel(state: State): AssetsViewModel {
  const investments = state.transactions.filter((tx) => isTrade(tx.type))
  const instrumentById = new Map(state.instruments.map((instrument) => [instrument.id, instrument]))
  const investmentAccounts = accountsOfKind(state.accounts, 'investment')
  const assetIds = new Set(investmentAccounts.map((asset) => asset.id))
  const symbolsByAsset = new Map<string, Set<string>>()
  const orphans = new Set<string>()
  function claim(assetId: string | undefined, symbol: string): boolean {
    if (!assetId || !assetIds.has(assetId) || !symbol) return false
    const symbols = symbolsByAsset.get(assetId) ?? new Set<string>()
    symbols.add(symbol)
    symbolsByAsset.set(assetId, symbols)
    return true
  }

  // Instruments held in an account: the ones its movements point at, there.
  const heldByAsset = new Map<string, Map<string, number>>()
  for (const tx of investments) {
    const instrument = tx.instrumentId ? instrumentById.get(tx.instrumentId) : undefined
    const symbol = normalizeSymbol(instrument?.symbol ?? tx.symbol)
    if (!claim(tx.destinationAccountId, symbol) && symbol) orphans.add(symbol)
    if (instrument && tx.destinationAccountId && assetIds.has(tx.destinationAccountId)) {
      const held = heldByAsset.get(tx.destinationAccountId) ?? new Map<string, number>()
      held.set(instrument.id, (held.get(instrument.id) ?? 0) + 1)
      heldByAsset.set(tx.destinationAccountId, held)
    }
  }
  // An instrument with no movement in any account belongs to no asset yet.
  const heldInstrumentIds = new Set([...heldByAsset.values()].flatMap((held) => [...held.keys()]))
  for (const instrument of state.instruments) {
    const symbol = normalizeSymbol(instrument.symbol)
    if (symbol && !heldInstrumentIds.has(instrument.id)) orphans.add(symbol)
  }
  symbolsByAsset.forEach((symbols) => symbols.forEach((symbol) => orphans.delete(symbol)))

  const assets = activeEntities(investmentAccounts).map((asset) => {
    const instruments = [...(heldByAsset.get(asset.id)?.entries() ?? [])]
      .flatMap(([instrumentId, linkedHere]) => {
        const instrument = instrumentById.get(instrumentId)
        if (!instrument) return []
        return [
          {
            id: instrument.id,
            symbol: instrument.symbol,
            ...(instrument.quoteSymbol ? { quoteSymbol: instrument.quoteSymbol } : {}),
            type: instrument.type,
            market: instrument.market,
            currency: instrument.currency,
            provider: instrument.provider ?? '',
            linked: linkedHere,
            pending: investments.filter((tx) => isUnlinkedMovementForInstrument(tx, instrument))
              .length,
          },
        ]
      })
      .toSorted((a, b) => a.symbol.localeCompare(b.symbol))
    return {
      id: asset.id,
      name: asset.name,
      openingBalance: asset.openingBalance,
      instruments,
      linked: instruments.reduce((sum, instrument) => sum + instrument.linked, 0),
      pending: instruments.reduce((sum, instrument) => sum + instrument.pending, 0),
      symbols: [...(symbolsByAsset.get(asset.id) ?? [])].sort((a, b) => a.localeCompare(b)),
    }
  })

  return { assets, orphanSymbols: [...orphans].sort((a, b) => a.localeCompare(b)) }
}

export interface StockEventsSyncSummary {
  label: string
  /** null: nothing to flag, the label alone says it. */
  tone: StatusTone | null
}

/** The one place a Stock Events symbol check becomes words and a tone. */
export function describeSymbolCheck(result: {
  status: string
  message?: string
}): StockEventsSyncSummary & { tone: StatusTone } {
  if (result.status === 'in-watchlist') return { label: 'En la lista', tone: 'gain' }
  if (result.status === 'detected') return { label: 'Detectado', tone: 'gain' }
  if (result.status === 'not-detected') return { label: 'No detectado', tone: 'warn' }
  return { label: result.message || 'Error', tone: 'loss' }
}

/** How an asset's symbols reach Stock Events, in one line. */
export function summarizeStockEventsSync(
  rows: ReadonlyArray<{
    sync: boolean
    watchlistId: string
    checkResult: { status: string; message?: string } | null
  }>,
): StockEventsSyncSummary {
  if (!rows.length) return { label: 'Sin símbolo', tone: null }
  const synced = rows.filter((row) => row.sync)
  if (!synced.length) return { label: 'No se sincroniza', tone: null }
  if (synced.some((row) => !row.watchlistId)) return { label: 'Falta la lista', tone: 'warn' }
  const checks = synced.map((row) =>
    row.checkResult ? describeSymbolCheck(row.checkResult) : null,
  )
  // The worst check speaks for the asset; unchecked symbols only "sync".
  const problem = checks.find((check) => check && check.tone !== 'gain')
  if (problem) return { ...problem, tone: 'warn' }
  if (checks.some((check) => !check)) return { label: 'Sincroniza', tone: 'gain' }
  return checks.every((check) => check!.label === 'En la lista')
    ? { label: 'En la lista', tone: 'gain' }
    : { label: 'Detectado', tone: 'gain' }
}
