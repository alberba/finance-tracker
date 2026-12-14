import { observeReportOutcome } from '../../../lib/client/report-observations'
import { useToast } from '../../../composables/useToast'
import { inferInstrumentType } from '../../../domain/investment/symbol-matching'
import { isTrade } from '../../../domain/transactions/movement-types'
import { formatMoney } from '../../../lib/format'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useMarketStore } from '../../../stores/market'
import type { AccountKind } from '../../../scripts/types'
import { useSettingsStore } from '../../../stores/settings'
import type { PendingDeletion } from './deletion'
import { openingBalanceText, parseAmount } from './view-model'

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
  { one: string; the: string; fresh: string; edit: string; balance: string }
> = {
  cash: {
    one: 'cuenta',
    the: 'esta cuenta',
    fresh: 'Nueva cuenta',
    edit: 'Editar cuenta',
    balance: 'Saldo inicial',
  },
  investment: {
    one: 'activo',
    the: 'este activo',
    fresh: 'Nuevo activo',
    edit: 'Editar activo',
    balance: 'Valor inicial',
  },
  liability: {
    one: 'pasivo',
    the: 'este pasivo',
    fresh: 'Nuevo pasivo',
    edit: 'Editar pasivo',
    balance: 'Importe inicial',
  },
}

const CONSEQUENCES: Record<EntityKind, string> = {
  cash: 'Se eliminan también sus movimientos y suscripciones. ',
  investment: 'Sus movimientos se conservan y sus instrumentos siguen en el catálogo. ',
  liability: '',
}

export function useEntityActions(kind: EntityKind) {
  const settingsStore = useSettingsStore()
  const financialStateStore = useFinancialStateStore()
  const marketStore = useMarketStore()
  const { showToast } = useToast()
  const words = ENTITY_WORDS[kind]

  /** Saves the name and the typed balance; false when the store or the number says no. */
  function save(row: EntityRef, name: string, balanceText: string): boolean {
    const value = parseAmount(balanceText)
    if (value === null) {
      observeReportOutcome('settings', 'settings-rejected', SUBVIEW[kind])
      showToast(`El ${words.balance.toLowerCase()} no es un número.`)
      return false
    }
    return settingsStore.saveEntity(row.id, name, value)
  }

  /**
   * Creates one; an asset with a symbol also gets the quote that prices it.
   * False when nothing was created.
   */
  function add(name: string, balanceText: string, symbol = ''): boolean {
    const opening = openingBalanceText(balanceText)
    if (opening === null) {
      observeReportOutcome('settings', 'settings-rejected', SUBVIEW[kind])
      showToast(`El ${words.balance.toLowerCase()} no es un número.`)
      return false
    }
    if (!settingsStore.addEntity(kind, name, opening)) return false
    if (kind === 'investment' && symbol.trim()) {
      // #622: un instrumento ya no pertenece a una cuenta; se crea suelto y
      // las operaciones lo irán ligando a sus cuentas destino.
      marketStore.addInstrument({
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
   * The ticker an asset is quoted by (#622): the price source of the first
   * instrument the asset holds — an empty ticker leaves it with no source
   * (valued at its last operation) — or of a new instrument when the asset
   * holds none yet, visible by the symbol its movements carry.
   */
  function setTicker(assetId: string, ticker: string, movementSymbol: string): void {
    const quoteSymbol = ticker.trim().toUpperCase()
    const heldIds = new Set(
      financialStateStore.state.transactions
        .filter((tx) => isTrade(tx.type) && tx.destinationAccountId === assetId)
        .map((tx) => tx.instrumentId)
        .filter((id): id is string => Boolean(id)),
    )
    const instrument = marketStore.instruments
      .filter((item) => heldIds.has(item.id))
      .toSorted((a, b) => a.symbol.localeCompare(b.symbol))[0]
    if (instrument) {
      if (!quoteSymbol) marketStore.clearQuoteTicker(instrument.id)
      else marketStore.setQuoteTicker(instrument.id, quoteSymbol)
      return
    }
    if (!quoteSymbol) return
    marketStore.addInstrument({
      type: inferInstrumentType(quoteSymbol),
      symbol: movementSymbol.trim() || quoteSymbol,
      quoteSymbol,
      market: '',
      currency: financialStateStore.currency,
      provider: 'yahoo',
    })
  }

  /** The confirmation that removes it. */
  function deletion(row: EntityRef): PendingDeletion {
    return {
      title: `¿Eliminar ${words.the}?`,
      confirmLabel: `Eliminar ${words.one}`,
      message: `${row.name}, con su ${words.balance.toLowerCase()} de ${formatMoney(row.openingBalance)}. ${CONSEQUENCES[kind]}No se puede deshacer.`,
      run: () => settingsStore.removeEntity(row.id),
    }
  }

  return { words, save, add, setTicker, deletion }
}
