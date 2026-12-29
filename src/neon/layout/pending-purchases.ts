import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

import { baseCurrencyOf, convertAmount } from '../../domain/investment/exchange-rates'
import {
  isRecurringPurchase,
  isUnlikelyPrice,
  purchaseDay,
  purchaseUnitPrice,
} from '../../domain/recurring/purchase'
import type { PendingMovementEdit } from '../../domain/recurring/pending'
import { latestFirst } from '../../domain/transactions/order'
import { formatDayMonth, formatQuotePrice } from '../../lib/format'
import { toUnitPriceDecimal } from '../../lib/money'
import { parseDecimal } from '../../lib/number'
import type { PendingMovement } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useMarketStore } from '../../stores/market'
import { useRecurringStore } from '../../stores/recurring'

/** More digits than any broker gives, and all the large figure has room for. */
const MAX_LENGTH = 14

/** What a recurring purchase is confirmed with, from the units typed in its row. */
interface PurchaseReading {
  edit: Partial<PendingMovementEdit> | null
  /** «9,38 €»; null without units. */
  price: string | null
  /** The known price it is too far from. */
  unlike: string | null
}

/**
 * «Por confirmar» shows the same pendings in the Dashboard card and in its panel: the units typed
 * for a purchase are kept here, so both read them and «Confirmar todo» takes them.
 */
export const usePendingPurchasesStore = defineStore('neon-pending-purchases', () => {
  const financialStateStore = useFinancialStateStore()
  const marketStore = useMarketStore()
  const recurringStore = useRecurringStore()
  const typed = ref<Record<string, string>>({})

  const currency = computed(() => baseCurrencyOf(financialStateStore.state))

  function unitsOf(item: PendingMovement): string {
    return (
      typed.value[item.id] ?? (item.units ? toUnitPriceDecimal(item.units).replace('.', ',') : '')
    )
  }

  /** What a unit is worth now or, without a quote, what the last purchase paid. */
  function knownPrice(instrumentId: string | undefined): number | null {
    const quote = financialStateStore.state.quotes[instrumentId ?? '']
    const quoted =
      quote && convertAmount(quote.price, quote.currency, currency.value, marketStore.fxRates)
    if (quoted) return quoted
    const last = latestFirst(financialStateStore.transactions).find(
      (tx) => tx.instrumentId === instrumentId && tx.side === 'buy' && !tx.exchange,
    )
    return last?.unitPrice ?? null
  }

  function read(item: PendingMovement): PurchaseReading {
    const units = parseDecimal(unitsOf(item))
    // A rule that already says its units and its price is confirmed with them, as it is.
    const untouched = typed.value[item.id] === undefined && item.unitPrice
    const unitPrice =
      untouched ||
      purchaseUnitPrice({ amount: item.amount, fee: item.fee ?? 0, units }, currency.value)
    if (!(units > 0) || !unitPrice) return { edit: null, price: null, unlike: null }
    const known = knownPrice(item.instrumentId)
    return {
      edit: { units, unitPrice, date: dayOf(item) },
      price: formatQuotePrice(unitPrice, currency.value),
      unlike:
        known !== null && isUnlikelyPrice(unitPrice, known)
          ? formatQuotePrice(known, currency.value)
          : null,
    }
  }

  function dayOf(item: PendingMovement): string {
    const instrument = financialStateStore.state.instruments.find(
      ({ id }) => id === item.instrumentId,
    )
    return purchaseDay(item.occurrenceDate, instrument?.type)
  }

  /** What to check, or to know, before confirming it. */
  function hintOf(item: PendingMovement): string {
    const { unlike } = read(item)
    if (unlike) return `Revisa los títulos: cada uno vale unos ${unlike}.`
    const day = dayOf(item)
    return day === item.occurrenceDate ? '' : `Se apunta el lunes, ${formatDayMonth(day)}.`
  }

  /** A key of the keypad: a digit, the decimal comma or erase. */
  function press(item: PendingMovement, key: string): void {
    const units = unitsOf(item)
    if (key === '⌫') typed.value[item.id] = units.slice(0, -1)
    else if (units.length >= MAX_LENGTH) return
    else if (key !== ',') typed.value[item.id] = units === '0' ? key : units + key
    else if (!/[.,]/.test(units)) typed.value[item.id] = `${units || '0'},`
  }

  const canConfirm = (item: PendingMovement) =>
    !isRecurringPurchase(item) || read(item).edit !== null

  /** What «Confirmar todo» takes: not a purchase without its units, nor one that looks mistyped. */
  const ready = computed(() =>
    recurringStore.openPendingMovements.filter(
      (item) => canConfirm(item) && !(isRecurringPurchase(item) && read(item).unlike),
    ),
  )

  function confirm(id: string): void {
    const item = recurringStore.openPendingMovements.find((candidate) => candidate.id === id)
    if (!item || !canConfirm(item)) return
    const edit = isRecurringPurchase(item) ? read(item).edit : null
    void recurringStore.confirmPending(id, edit ?? undefined).then(({ accepted }) => {
      if (accepted) delete typed.value[id]
    })
  }

  return {
    unitsOf,
    type: (id: string, units: string) => (typed.value[id] = units),
    read,
    dayOf,
    hintOf,
    press,
    canConfirm,
    ready,
    confirm,
    /** Oldest first, as «Confirmar» one by one would. */
    confirmReady: () => ready.value.map(({ id }) => id).forEach(confirm),
  }
})
