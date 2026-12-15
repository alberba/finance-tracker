import { asMonth, type Month } from '../lib/month'
import { defineStore } from 'pinia'

import { computed } from 'vue'

import { useToast } from '../composables/useToast'
import {
  isBitvavoBrokerAccount as isBitvavoBroker,
  resolveInvestmentCategory as resolveCategory,
} from '../domain/investment/calculations'
import { buildInvestmentDashboardViewModel, type ReturnMode } from '../domain/investment/view-model'
import {
  computeInvestmentMovement,
  normalizeInvestmentSide,
  normalizeInvestmentSymbol,
} from '../scripts/investment-movements'
import { symbolsMatchInstrument } from '../domain/investment/symbol-matching'
import { categoriesOfKind } from '../lib/categories'
import { publishMovementCreate } from '../lib/client/movement-commands'
import type { Transaction } from '../scripts/types'
import { monthFromISO, todayISO, uid } from '../scripts/utils'
import { useFinancialStateStore } from './financial-state'
import { useStockEventsStore } from './stockevents'
import { useUiStore } from './ui'

export interface NewInvestmentMovementInput {
  date: string
  /** The month it counts in; defaults to the month of the date (#573). */
  month?: Month
  time: string
  side: string
  symbol: string
  categoryId: string | null
  unitPrice: string
  units: string
  fee: string
  movementCurrency: string
  accountId: string
  /** The investment account the instrument lands in; defaults to the last one used with this symbol. */
  destinationAccountId?: string
  declared: boolean
  toCash?: boolean
}

export const useInvestmentStore = defineStore('investment', () => {
  const financialStateStore = useFinancialStateStore()
  const stockEventsStore = useStockEventsStore()
  const uiStore = useUiStore()
  const { showToast } = useToast()
  const ui = uiStore.ui

  /** The cash accounts an investment movement is paid from: a derived reading (#608). */
  const cashAccounts = computed(() => financialStateStore.cashAccounts)
  const investmentCategories = computed(() =>
    categoriesOfKind(financialStateStore.state.categories, 'investment'),
  )

  /** The instrument a symbol names; undefined when several match (no fixed account any more, ADR-0012). */
  function findInstrumentId(symbol: string): string | undefined {
    const matches = financialStateStore.state.instruments.filter((instrument) =>
      symbolsMatchInstrument(symbol, instrument),
    )
    return matches.length === 1 ? matches[0].id : undefined
  }

  /**
   * The investment account last used with this symbol (ADR-0012): the entry
   * form proposes it, but the movement itself carries the destination.
   */
  function lastUsedInvestmentAccountId(symbol: string): string | undefined {
    const normalized = normalizeInvestmentSymbol(symbol)
    if (!normalized) return undefined
    const movements = financialStateStore.state.transactions
      .filter((tx) => {
        if (tx.type !== 'investment' || !tx.destinationAccountId) return false
        const txSymbol =
          tx.symbol ??
          financialStateStore.state.instruments.find((item) => item.id === tx.instrumentId)
            ?.symbol ??
          ''
        return normalizeInvestmentSymbol(txSymbol) === normalized
      })
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))
    const destination = movements[0]?.destinationAccountId
    return destination &&
      financialStateStore.activeInvestmentAccounts.some((asset) => asset.id === destination)
      ? destination
      : undefined
  }

  function isBitvavoBrokerAccount(accountId: string): boolean {
    return isBitvavoBroker(financialStateStore.state, accountId)
  }

  function resolveInvestmentCategory(
    accountId: string,
    categoryId: string | null,
    fallback: string,
  ): string | null {
    return resolveCategory(financialStateStore.state, accountId, categoryId, fallback)
  }

  const dashboardViewModel = computed(() =>
    buildInvestmentDashboardViewModel(
      financialStateStore.state,
      ui.investmentMonth,
      ui.investmentReturnMode as ReturnMode,
      // The cover reads up to today: positions are worth their instruments' quotes.
      { quotes: true },
    ),
  )

  function setReturnMode(mode: ReturnMode): void {
    ui.investmentReturnMode = mode
  }

  function setMonth(month: Month): void {
    ui.investmentMonth = month
  }

  /** The chosen investment account when it exists, otherwise the last one used with this symbol. */
  function resolveDestination(chosen: string | undefined, symbol: string): string | undefined {
    const known = (id: string | undefined) =>
      financialStateStore.activeInvestmentAccounts.some((asset) => asset.id === id) ? id : undefined
    return known(chosen?.trim()) ?? known(lastUsedInvestmentAccountId(symbol))
  }

  function addMovement(input: NewInvestmentMovementInput): boolean {
    const side = normalizeInvestmentSide(input.side)
    const symbol = normalizeInvestmentSymbol(input.symbol)
    const date = input.date.trim() || todayISO()
    const accountId = input.accountId.trim()
    const time = input.time.trim()
    const movementCurrency = String(input.movementCurrency || financialStateStore.currency || 'EUR')
      .trim()
      .toUpperCase()
      .slice(0, 3)

    if (!accountId || !symbol || !time) {
      showToast('Completa broker, hora y símbolo.')
      return false
    }

    const computed = computeInvestmentMovement({
      side,
      symbol,
      units: Number(input.units) || 0,
      unitPrice: Number(input.unitPrice) || 0,
      fee: Number(input.fee) || 0,
    })
    if (
      computed.normalizedUnits <= 0 ||
      computed.normalizedUnitPrice <= 0 ||
      computed.signedAmount === 0
    ) {
      showToast('Precio, títulos y gasto deben ser válidos.')
      return false
    }

    const categoryId = resolveInvestmentCategory(
      accountId,
      input.categoryId,
      computed.normalizedSymbol,
    )
    const destinationAccountId = resolveDestination(
      input.destinationAccountId,
      computed.normalizedSymbol,
    )
    const instrumentId = findInstrumentId(computed.normalizedSymbol)

    const transaction: Transaction = {
      id: uid('tx'),
      date,
      month: asMonth(input.month) ?? monthFromISO(date) ?? ui.investmentMonth,
      type: 'investment',
      accountId,
      ...(destinationAccountId ? { destinationAccountId } : {}),
      categoryId,
      description: computed.description,
      amount: computed.signedAmount,
      time,
      symbol: computed.normalizedSymbol,
      ...(instrumentId ? { instrumentId } : {}),
      side,
      unitPrice: computed.normalizedUnitPrice,
      units: computed.normalizedUnits,
      fee: computed.normalizedFee,
      movementCurrency,
      declared: input.declared,
      createdAt: new Date().toISOString(),
    }
    financialStateStore.commitState((draft) => {
      draft.transactions.push(transaction)
    })
    void financialStateStore.acceptWrite(() => publishMovementCreate(transaction.id, transaction), {
      failureMessage: 'No se pudo guardar el movimiento de inversión.',
    })
    showToast('Movimiento de inversión guardado.')
    void stockEventsStore.syncMovement(transaction, { toCash: input.toCash })
    return true
  }

  return {
    cashAccounts,
    investmentCategories,
    dashboardViewModel,
    isBitvavoBrokerAccount,
    resolveInvestmentCategory,
    lastUsedInvestmentAccountId,
    setReturnMode,
    setMonth,
    addMovement,
  }
})
