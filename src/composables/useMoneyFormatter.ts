import { computed } from 'vue'

import {
  currencySymbol,
  formatAveragePrice as formatAveragePriceIn,
  formatCompactMoney,
  formatMoney as formatMoneyIn,
  formatSignedMoney as formatSignedMoneyIn,
} from '../lib/format'
import { signedAmount } from '../domain/transactions/registry'
import { isTransfer } from '../domain/transactions/movement-types'
import { useFinancialStateStore } from '../stores/financial-state'

/**
 * Money formatters from `lib/format` bound to the active state currency.
 */
export function useMoneyFormatter() {
  const financialStateStore = useFinancialStateStore()

  const currency = computed(() => financialStateStore.currency || 'EUR')
  /** The symbol next to a field or a threshold in the base currency. */
  const symbol = computed(() => currencySymbol(currency.value))

  function formatMoney(value: unknown): string {
    return formatMoneyIn(value, currency.value)
  }

  function formatSignedMoney(value: unknown): string {
    return formatSignedMoneyIn(value, currency.value)
  }

  function formatAveragePrice(value: number): string {
    return formatAveragePriceIn(value, currency.value)
  }

  /** A movement's amount as the user reads it: signed by its effect, or plain for a saving. */
  function formatMovementAmount(movement: { type: string; amount: unknown }): string {
    if (isTransfer(movement.type)) return formatMoney(Math.abs(Number(movement.amount) || 0))
    return formatSignedMoney(signedAmount(movement as Parameters<typeof signedAmount>[0]))
  }

  function formatMoneyCompact(value: unknown): string {
    return formatCompactMoney(value, currency.value)
  }

  return {
    currency,
    currencySymbol: symbol,
    formatMoney,
    formatSignedMoney,
    formatAveragePrice,
    formatMovementAmount,
    formatMoneyCompact,
  }
}
