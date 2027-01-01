import { defineStore } from 'pinia'
import { computed, nextTick, ref, shallowRef } from 'vue'

import { useToast } from '../../composables/useToast'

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
import type { PendingMovement, Transaction } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useMarketStore } from '../../stores/market'
import { useRecurringStore } from '../../stores/recurring'
import { providerDisplayName } from '../providers'

/** What a recurring purchase is confirmed with, from the units typed in its row. */
interface PurchaseReading {
  edit: Partial<PendingMovementEdit> | null
  /** «9,38 €»; null without units. */
  price: string | null
  /** The known price it is too far from. */
  unlike: string | null
}

/**
 * What the person says of a purchase a provider already brought: it is the same one (and it is
 * confirmed with it), another one (`apart`), or nothing (`null`). `none`: there was nothing to ask.
 */
type ImportedAnswer = 'none' | 'same' | 'apart' | null

interface ImportedQuestion {
  pending: PendingMovement
  edit: Partial<PendingMovementEdit> | undefined
  imported: Transaction[]
  answer: (answer: ImportedAnswer) => void
}

/** «… ya trajo esta compra en 2 partes», with the name of the provider. */
export function importedTitle(imported: readonly Transaction[]): string {
  const [first] = imported
  const trade = first?.side === 'sell' ? 'venta' : 'compra'
  const parts = imported.length > 1 ? ` en ${imported.length} partes` : ''
  return `${providerDisplayName(first?.provenance?.provider ?? '')} ya trajo esta ${trade}${parts}`
}

/**
 * «Por confirmar» shows the same pendings in the Dashboard card and in its panel: the units typed
 * for a purchase are kept here, so both read them and «Confirmar todo» takes them.
 */
export const usePendingPurchasesStore = defineStore('neon-pending-purchases', () => {
  const financialStateStore = useFinancialStateStore()
  const marketStore = useMarketStore()
  const recurringStore = useRecurringStore()
  const { showToast } = useToast()
  const typed = ref<Record<string, string>>({})
  /** The ones said to be another purchase than what was imported: they are not asked about again. */
  const apart = ref<ReadonlySet<string>>(new Set())
  /** The purchase being asked about, for the one dialog of the app. */
  const question = shallowRef<ImportedQuestion | null>(null)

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

  const editOf = (item: PendingMovement) =>
    (isRecurringPurchase(item) ? read(item).edit : null) ?? undefined

  const importedFor = (item: PendingMovement, edit: Partial<PendingMovementEdit> | undefined) =>
    apart.value.has(item.id) ? null : recurringStore.importedPurchaseOf(item, edit)

  /** The pendings a provider already brought, by id. */
  const imported = computed(
    () =>
      new Map(
        recurringStore.openPendingMovements.flatMap((item) => {
          const found = importedFor(item, editOf(item))
          return found ? [[item.id, found] as const] : []
        }),
      ),
  )

  /** What «Confirmar todo» leaves out, and why; empty when it leaves out none. */
  const leftOut = computed(() => {
    const found = [...imported.value.values()]
    if (!found.length) return ''
    const providers = new Set(found.map(([first]) => first?.provenance?.provider ?? ''))
    const names = [...providers].map(providerDisplayName).join(' y ')
    const brought = providers.size > 1 ? 'trajeron' : 'trajo'
    return found.length === 1
      ? `1 compra que ${names} ya ${brought} se confirma aparte.`
      : `${found.length} compras que ${names} ya ${brought} se confirman aparte.`
  })

  /** What to check, or to know, before confirming it. */
  function hintOf(item: PendingMovement): string {
    const brought = imported.value.get(item.id)
    if (brought) return `${importedTitle(brought)}.`
    const { unlike } = read(item)
    if (unlike) return `Revisa los títulos: cada uno vale unos ${unlike}.`
    const day = dayOf(item)
    return day === item.occurrenceDate ? '' : `Se apunta el lunes, ${formatDayMonth(day)}.`
  }

  /** Whether it says all it is written with. */
  const isComplete = (item: PendingMovement) =>
    !isRecurringPurchase(item) || read(item).edit !== null

  /** One already imported needs no units: it may be confirmed with what was brought. */
  const canConfirm = (item: PendingMovement) => isComplete(item) || imported.value.has(item.id)

  /**
   * What «Confirmar todo» takes: not a purchase without its units, nor one that looks mistyped or
   * was already imported.
   */
  const ready = computed(() =>
    recurringStore.openPendingMovements.filter(
      (item) =>
        isComplete(item) &&
        !imported.value.has(item.id) &&
        !(isRecurringPurchase(item) && read(item).unlike),
    ),
  )

  /**
   * Asks whether what a provider brought is the pending about to be confirmed, if it did. Resolves
   * once the dialog has closed and given the focus back, so whoever asked can move it.
   */
  function askImported(
    pending: PendingMovement,
    edit: Partial<PendingMovementEdit> | undefined = editOf(pending),
  ): Promise<ImportedAnswer> {
    if (apart.value.has(pending.id)) return Promise.resolve('apart')
    const found = importedFor(pending, edit)
    if (!found) return Promise.resolve('none')
    question.value?.answer(null)
    return new Promise((resolve) => {
      question.value = {
        pending,
        edit,
        imported: found,
        answer: (answer) => {
          question.value = null
          if (answer === 'same') delete typed.value[pending.id]
          if (answer === 'apart') apart.value = new Set([...apart.value, pending.id])
          void nextTick()
            .then(() => nextTick())
            .then(() => resolve(answer))
        },
      }
    })
  }

  /** «Es la misma»; fails with what to tell the person, who can answer again. */
  async function confirmAsImported(): Promise<void> {
    const asked = question.value
    if (!asked) return
    await recurringStore.confirmWithImported(asked.pending, asked.imported, asked.edit)
    asked.answer('same')
  }

  /** Resolves to whether it is saved on this device. */
  async function confirm(id: string): Promise<boolean> {
    const item = recurringStore.openPendingMovements.find((candidate) => candidate.id === id)
    if (!item || !isComplete(item)) return false
    const options = { apart: apart.value.has(id) }
    const { accepted } = await recurringStore.confirmPending(id, editOf(item), options)
    if (accepted) delete typed.value[id]
    else if (options.apart) showToast('No se ha apuntado: completa la compra con «Editar».')
    return accepted
  }

  return {
    unitsOf,
    type: (id: string, units: string) => (typed.value[id] = units),
    read,
    dayOf,
    hintOf,
    isComplete,
    canConfirm,
    ready,
    leftOut,
    question,
    askImported,
    confirmAsImported,
    confirm,
    /** Oldest first, as «Confirmar» one by one would. */
    confirmReady: () => ready.value.forEach(({ id }) => void confirm(id)),
  }
})
