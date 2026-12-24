import { observeReportOutcome } from '../../../lib/client/report-observations'
import { inferInstrumentType } from '../../../domain/investment/symbol-matching'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useMarketStore } from '../../../stores/market'
import type { AccountKind } from '../../../scripts/types'
import { useSettingsStore } from '../../../stores/settings'
import { blockedDeletion, type PendingDeletion } from './deletion'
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
  { one: string; fresh: string; edit: string; balance: string }
> = {
  cash: {
    one: 'cuenta',
    fresh: 'Nueva cuenta',
    edit: 'Editar cuenta',
    balance: 'Saldo inicial',
  },
  investment: {
    one: 'activo',
    fresh: 'Nuevo activo',
    edit: 'Editar activo',
    balance: 'Valor inicial',
  },
  liability: {
    one: 'pasivo',
    fresh: 'Nuevo pasivo',
    edit: 'Editar pasivo',
    balance: 'Importe inicial',
  },
}

export function useEntityActions(kind: EntityKind) {
  const settingsStore = useSettingsStore()
  const financialStateStore = useFinancialStateStore()
  const marketStore = useMarketStore()
  const words = ENTITY_WORDS[kind]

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

  return { words, nameProblem, balanceProblem, save, add, setTicker, deletion }
}
