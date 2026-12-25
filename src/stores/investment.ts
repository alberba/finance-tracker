import { asMonth, type Month } from '../lib/month'
import { defineStore } from 'pinia'

import { computed } from 'vue'

import { useToast } from '../composables/useToast'
import { resolveInvestmentCategory as resolveCategory } from '../domain/investment/calculations'
import { buildInvestmentDashboardViewModel, type ReturnMode } from '../domain/investment/view-model'
import {
  computeInvestmentMovement,
  normalizeInvestmentSide,
  normalizeInvestmentSymbol,
} from '../scripts/investment-movements'
import {
  findInstrumentByIdentity,
  inferInstrumentType,
  marketKeyFor,
} from '../domain/investment/symbol-matching'
import { baseCurrencyOf } from '../domain/investment/exchange-rates'
import { hasUnexplainedBalance } from '../domain/investment/positions'
import { importedTwin } from '../domain/reconciliation'
import { unitShortfall, type UnitShortfall } from '../domain/investment/unit-shortfall'
import { readExchangeInput, type ExchangeInput } from '../domain/investment/operation-exchange'
import { useMarketStore } from './market'
import { categoriesOfKind } from '../lib/categories'
import { publishMovementCreate } from '../lib/client/movement-commands'
import type { Transaction } from '../scripts/types'
import { isTrade } from '../domain/transactions/movement-types'
import { monthFromISO, todayISO, uid } from '../scripts/utils'
import { confirmSaved } from './confirm-saved'
import { useFinancialStateStore } from './financial-state'
import { useSyncStore } from './sync'
import { useStockEventsStore } from './stockevents'
import { useUiStore } from './ui'

export interface NewInvestmentMovementInput extends ExchangeInput {
  date: string
  /** The month it counts in; defaults to the month of the date (#573). */
  month?: Month
  time: string
  side: string
  symbol: string
  /** The instrument the symbol stands for, when it is known: two markets can share it. */
  instrumentId?: string
  categoryId: string | null
  unitPrice: string
  units: string
  fee: string
  accountId: string
  /** The investment account the instrument lands in; defaults to the one of its instrument. */
  destinationAccountId?: string
  declared: boolean
  toCash?: boolean
}

export const useInvestmentStore = defineStore('investment', () => {
  const financialStateStore = useFinancialStateStore()
  const stockEventsStore = useStockEventsStore()
  const marketStore = useMarketStore()
  const uiStore = useUiStore()
  const { showToast } = useToast()
  const ui = uiStore.ui

  const investmentCategories = computed(() =>
    categoriesOfKind(financialStateStore.state.categories, 'investment'),
  )

  /** The instrument a typed symbol names, by (symbol, market) identity (#622). */
  function findInstrumentId(symbol: string): string | undefined {
    const normalized = normalizeInvestmentSymbol(symbol)
    return findInstrumentByIdentity(
      financialStateStore.state.instruments,
      normalized,
      undefined,
      inferInstrumentType(normalized),
    )?.id
  }

  /** The latest existing operation on a symbol's instrument that carries `field`. */
  function latestOperationWith(
    symbol: string,
    field: 'destinationAccountId' | 'categoryId',
  ): Transaction | undefined {
    const instrumentId = findInstrumentId(symbol)
    if (!instrumentId) return undefined
    return financialStateStore.state.transactions
      .filter((tx) => isTrade(tx.type) && tx.instrumentId === instrumentId && tx[field])
      .toSorted(
        (a, b) =>
          String(b.date).localeCompare(String(a.date)) ||
          String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')),
      )[0]
  }

  /** The investment account the form proposes for a symbol (#622): the one of its latest operation. */
  function defaultInvestmentAccountId(symbol: string): string | undefined {
    return latestOperationWith(symbol, 'destinationAccountId')?.destinationAccountId
  }

  /** The category the form proposes for a symbol: the one of its latest operation. */
  function defaultInvestmentCategoryId(symbol: string): string | undefined {
    return latestOperationWith(symbol, 'categoryId')?.categoryId ?? undefined
  }

  function resolveInvestmentCategory(
    _accountId: string,
    categoryId: string | null,
    fallback: string,
  ): string | null {
    return resolveCategory(financialStateStore.state, categoryId, fallback)
  }

  const dashboardViewModel = computed(() =>
    buildInvestmentDashboardViewModel(
      financialStateStore.state,
      ui.investmentMonth,
      ui.investmentReturnMode as ReturnMode,
      marketStore.investmentToday,
    ),
  )

  function setReturnMode(mode: ReturnMode): void {
    ui.investmentReturnMode = mode
  }

  function setMonth(month: Month): void {
    ui.investmentMonth = month
  }

  /**
   * The chosen investment account when it exists, even an archived one, otherwise the last one
   * used with the symbol's instrument (#622): the account is mandatory, so
   * what remains is for the form to have proposed one.
   */
  function resolveDestination(chosen: string | undefined, symbol: string): string | undefined {
    const among = (accounts: readonly { id: string }[], id: string | undefined) =>
      accounts.some((asset) => asset.id === id) ? id : undefined
    return (
      among(financialStateStore.investmentAccounts, chosen?.trim()) ??
      among(financialStateStore.activeInvestmentAccounts, defaultInvestmentAccountId(symbol))
    )
  }

  /**
   * Saves an operation; with `askIfImported`, one a provider already brought is asked about
   * instead; without it, the person already said it is another one. With `askIfShort`, one that sells units not held.
   * False when it was not saved.
   */
  async function addMovement(
    input: NewInvestmentMovementInput,
    {
      askIfImported,
      askIfShort,
    }: {
      askIfImported?: (imported: Transaction) => void
      askIfShort?: (shortfall: UnitShortfall) => void
    } = {},
  ): Promise<boolean> {
    const side = normalizeInvestmentSide(input.side)
    const symbol = normalizeInvestmentSymbol(input.symbol)
    const date = input.date.trim() || todayISO()
    const accountId = input.accountId.trim()
    const time = input.time.trim()
    const movementCurrency = baseCurrencyOf(financialStateStore.state)

    if (!accountId || !symbol || !time) {
      showToast('Completa broker, hora y símbolo.')
      return false
    }
    const { exchange, error } = readExchangeInput(input, movementCurrency)
    if (error) {
      showToast(error)
      return false
    }

    const computed = computeInvestmentMovement({
      side,
      symbol,
      units: Number(input.units) || 0,
      unitPrice: Number(input.unitPrice) || 0,
      fee: Number(input.fee) || 0,
      currency: exchange?.currency ?? movementCurrency,
      exchangeRate: exchange?.rate,
      amountCurrency: movementCurrency,
    })
    // Apertura: títulos y precio de coste; el resto exige precio e importe.
    const invalidOperation =
      computed.normalizedUnits <= 0 ||
      (side === 'opening'
        ? computed.normalizedUnitPrice < 0
        : computed.normalizedUnitPrice <= 0 || computed.signedAmount === 0)
    if (invalidOperation) {
      showToast('Precio, títulos y gasto deben ser válidos.')
      return false
    }

    const categoryId = resolveInvestmentCategory(
      accountId,
      input.categoryId,
      computed.normalizedSymbol,
    )
    if (!categoryId) {
      showToast('Selecciona una categoría de inversión.')
      return false
    }
    const destinationAccountId = resolveDestination(
      input.destinationAccountId,
      computed.normalizedSymbol,
    )
    if (!destinationAccountId) {
      showToast('Selecciona una cuenta de inversión.')
      return false
    }
    const knownInstrumentId =
      financialStateStore.instruments.find(({ id }) => id === input.instrumentId)?.id ??
      findInstrumentId(computed.normalizedSymbol)
    const imported = importedTwin(financialStateStore.transactions, {
      type: 'investment',
      accountId,
      date,
      side,
      instrumentId: knownInstrumentId,
      symbol: computed.normalizedSymbol,
      amount: computed.signedAmount,
      fee: computed.normalizedFee,
      movementCurrency,
    })
    if (imported && askIfImported) {
      askIfImported(imported)
      return false
    }
    const id = uid('tx')
    const shortfall =
      askIfShort &&
      unitShortfall(financialStateStore.transactions, {
        added: [
          {
            id,
            type: 'investment',
            date,
            side,
            units: computed.normalizedUnits,
            instrumentId: knownInstrumentId ?? computed.normalizedSymbol,
            destinationAccountId,
          },
        ],
      })
    if (shortfall) {
      askIfShort(shortfall)
      return false
    }
    // Un símbolo nuevo crea su instrumento sin esperar a ningún proveedor
    // (#622): su fuente de precio se busca después de guardar. El enlace se encola
    // antes que el movimiento que lo referencia.
    const type = inferInstrumentType(computed.normalizedSymbol)
    const createdInstrument = knownInstrumentId
      ? null
      : marketStore.addInstrumentLocal({
          type,
          symbol: computed.normalizedSymbol,
          market: marketKeyFor('', type),
          currency: exchange?.currency ?? movementCurrency,
        })
    const instrumentId = knownInstrumentId ?? createdInstrument?.id
    if (!instrumentId) {
      showToast('No se pudo guardar el instrumento.')
      return false
    }

    const transaction: Transaction = {
      id,
      date,
      month: asMonth(input.month) ?? monthFromISO(date) ?? ui.investmentMonth,
      type: 'investment',
      accountId,
      destinationAccountId,
      categoryId,
      description: computed.description,
      amount: computed.signedAmount,
      time,
      symbol: computed.normalizedSymbol,
      instrumentId,
      side,
      unitPrice: computed.normalizedUnitPrice,
      units: computed.normalizedUnits,
      fee: side === 'opening' ? 0 : computed.normalizedFee,
      movementCurrency,
      ...(exchange ? { exchange } : {}),
      declared: input.declared,
      ...(imported ? { notImported: true } : {}),
      createdAt: new Date().toISOString(),
    }
    financialStateStore.commitState((draft) => {
      draft.transactions.push(transaction)
    })
    const syncStore = useSyncStore()
    const published = syncStore.queueShown('transactions', [transaction.id], async () => {
      if (createdInstrument)
        await syncStore.queueShown('instruments', [createdInstrument.id], () =>
          marketStore.queueInstrumentCreate(createdInstrument),
        )
      return syncStore.runIntention(publishMovementCreate(transaction.id, transaction), false)
    })
    const saved = await confirmSaved(published, {
      saved: 'Movimiento de inversión guardado.',
      failed: 'No se pudo guardar el movimiento de inversión. Inténtalo de nuevo.',
    })
    if (!saved) return false
    void marketStore.adoptPriceSource(instrumentId)
    void stockEventsStore.syncMovement(transaction, { toCash: input.toCash })
    return true
  }

  /**
   * Whether an opening would explain the units a sale lacks. With an opening balance or a
   * close that no opening explains, they were already in it: the opening would take it all.
   */
  function canRegisterOpening({ accountId, date }: UnitShortfall): boolean {
    const month = monthFromISO(date)
    const year = Number(date.slice(0, 4))
    return !month || !hasUnexplainedBalance(financialStateStore.state, accountId, { year, month })
  }

  return {
    findInstrumentId,
    canRegisterOpening,
    investmentCategories,
    dashboardViewModel,
    defaultInvestmentAccountId,
    defaultInvestmentCategoryId,
    setReturnMode,
    setMonth,
    addMovement,
  }
})
