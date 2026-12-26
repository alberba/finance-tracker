import { computed } from 'vue'

import { useToday } from '../../../composables/useToday'
import { accountLedgers } from '../../../domain/investment/account-ledger'
import { observeReportOutcome } from '../../../lib/client/report-observations'
import {
  inferInstrumentType,
  isUnlinkedMovementForInstrument,
} from '../../../domain/investment/symbol-matching'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useMarketStore } from '../../../stores/market'
import type { AccountKind, Instrument } from '../../../scripts/types'
import { useSettingsStore } from '../../../stores/settings'
import { blockedDeletion, type PendingDeletion } from './deletion'
import { movementCount, openingBalanceText, parseAmount, type AssetRow } from './view-model'

// What Cuentas, Activos and Pasivos do with one of their rows, the same from
// the desktop table (edited in place) as from the mobile sheet.

/** The kind of account a settings block edits: read from the account itself (#608). */
export type EntityKind = AccountKind

const SUBVIEW: Record<EntityKind, 'accounts' | 'assets' | 'liabilities'> = {
  cash: 'accounts',
  investment: 'assets',
  liability: 'liabilities',
}

interface EntityRef {
  id: string
  name: string
  openingBalance: number
}

/** The words of each kind, for titles, labels and messages. */
export const ENTITY_WORDS: Record<
  EntityKind,
  { one: string; fresh: string; edit: string; balance: string; amount: string }
> = {
  cash: {
    one: 'cuenta',
    fresh: 'Nueva cuenta',
    edit: 'Editar cuenta',
    balance: 'Saldo inicial',
    amount: 'Saldo',
  },
  investment: {
    one: 'activo',
    fresh: 'Nuevo activo',
    edit: 'Editar activo',
    balance: 'Valor inicial',
    amount: 'Valor',
  },
  liability: {
    one: 'pasivo',
    fresh: 'Nuevo pasivo',
    edit: 'Editar pasivo',
    balance: 'Importe inicial',
    amount: 'Importe',
  },
}

export function useEntityActions(kind: EntityKind) {
  const settingsStore = useSettingsStore()
  const financialStateStore = useFinancialStateStore()
  const marketStore = useMarketStore()
  const words = ENTITY_WORDS[kind]
  const today = useToday()
  // The year an account begins has nothing to do with its movements.
  const ledgers = computed(() => accountLedgers({ ...financialStateStore.state, transactions: [] }))

  /** «a 1 de enero de 2026»: when the starting balance of an account, or of a new one, is from. */
  function balanceDate(id?: string): string {
    const year = (id && ledgers.value.get(id)?.firstYear) || today.value.getFullYear()
    return `a 1 de enero de ${year}`
  }

  /** The date most rows share, for the head of their column: only the others say theirs. */
  function commonBalanceDate(rows: ReadonlyArray<{ id: string }>): string {
    const counts = new Map<string, number>()
    for (const { id } of rows) counts.set(balanceDate(id), (counts.get(balanceDate(id)) ?? 0) + 1)
    return [...counts].toSorted((a, b) => b[1] - a[1])[0]?.[0] ?? balanceDate()
  }

  /** Notes that a value was refused, for the reports, and passes on why. */
  function refused(problem: string | null): string | null {
    if (problem) observeReportOutcome('settings', 'settings-rejected', SUBVIEW[kind])
    return problem
  }

  /** What is wrong with a name, or null; `id` is the item that already carries it. */
  function nameProblem(name: string, id?: string): string | null {
    return refused(settingsStore.entityNameProblem(kind, name, id))
  }

  /** What is wrong with a typed balance, or null. */
  function balanceProblem(text: string): string | null {
    return refused(
      parseAmount(text) === null ? `El ${words.balance.toLowerCase()} no es un número.` : null,
    )
  }

  /** Saves the name and the typed balance; false when they were not saved. */
  async function save(row: EntityRef, name: string, balanceText: string): Promise<boolean> {
    const value = parseAmount(balanceText)
    if (value === null) return false
    return settingsStore.saveEntity(row.id, name, value)
  }

  /**
   * Creates one; an asset with a symbol also gets the quote that prices it.
   * False when nothing was created.
   */
  async function add(name: string, balanceText: string, symbol = ''): Promise<boolean> {
    const opening = openingBalanceText(balanceText)
    if (opening === null) return false
    if (!(await settingsStore.addEntity(kind, name, opening))) return false
    if (kind === 'investment' && symbol.trim()) {
      // #622: un instrumento ya no pertenece a una cuenta; se crea suelto y
      // las operaciones lo irán ligando a sus cuentas destino. Si solo falla
      // él, el activo ya está creado: el aviso basta.
      await marketStore.addInstrument({
        type: inferInstrumentType(symbol),
        symbol,
        market: '',
        currency: financialStateStore.currency,
        provider: 'yahoo',
      })
    }
    return true
  }

  /**
   * The ticker an asset's instrument is quoted by (#622): an empty one leaves it
   * with no source (valued at its last operation). An asset that holds none yet
   * gets a new instrument, visible by the symbol its movements carry. False when it
   * was not saved.
   */
  async function setTicker(
    instrumentId: string | null,
    ticker: string,
    movementSymbol: string,
  ): Promise<boolean> {
    const quoteSymbol = ticker.trim().toUpperCase()
    if (instrumentId) {
      return quoteSymbol
        ? marketStore.setQuoteTicker(instrumentId, quoteSymbol)
        : marketStore.clearQuoteTicker(instrumentId)
    }
    if (!quoteSymbol) return true
    return marketStore.addInstrument({
      type: inferInstrumentType(quoteSymbol),
      symbol: movementSymbol.trim() || quoteSymbol,
      quoteSymbol,
      market: '',
      currency: financialStateStore.currency,
      provider: 'yahoo',
    })
  }

  /**
   * The confirmation that moves onto one instrument the movements another one with
   * a matching symbol holds. The same symbol can be two different assets, so it names both.
   */
  function linking({ instrumentId }: NonNullable<AssetRow['link']>): PendingDeletion | null {
    const { instruments, transactions } = financialStateStore
    const instrument = instruments.find(({ id }) => id === instrumentId)
    if (!instrument) return null
    const movements = transactions.filter((tx) => isUnlinkedMovementForInstrument(tx, instrument))
    const nameOf = ({ symbol, quoteSymbol }: Pick<Instrument, 'symbol' | 'quoteSymbol'>) =>
      quoteSymbol && quoteSymbol !== symbol ? `${symbol} (${quoteSymbol})` : symbol
    const holders = instruments.filter(({ id }) => movements.some((tx) => tx.instrumentId === id))
    const from = [...new Set(holders.map(nameOf))].join(' y ')
    return {
      title: `¿Vincular ${movementCount(movements.length)} a ${nameOf(instrument)}?`,
      confirmLabel: 'Vincular',
      message: `${from ? `Cotización actual: ${from}. ` : ''}Vincular los une en un solo activo: hazlo solo si son el mismo.`,
      run: () => void marketStore.linkExistingMovements(instrumentId),
      safe: true,
    }
  }

  /** The confirmation that removes it, or why it cannot be removed. */
  function deletion(row: EntityRef): PendingDeletion {
    const block = settingsStore.entityBlock(row.id)
    if (block) return blockedDeletion(row.name, block)
    return {
      title: `¿Eliminar ${row.name}?`,
      confirmLabel: `Eliminar ${words.one}`,
      message: 'No se puede deshacer.',
      run: () => settingsStore.removeEntity(row.id),
    }
  }

  return {
    words,
    balanceDate,
    commonBalanceDate,
    nameProblem,
    balanceProblem,
    save,
    add,
    setTicker,
    linking,
    deletion,
  }
}
