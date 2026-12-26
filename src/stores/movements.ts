import { ALL_MONTHS, monthFromDate, type Month } from '../lib/month'
import { Effect } from 'effect'
import { defineStore } from 'pinia'

import { computed, watch } from 'vue'

import { useToast } from '../composables/useToast'
import { useToday } from '../composables/useToday'
import { getOrderedCategoriesForType } from '../domain/transactions/categories'
import { roundMoney } from '../lib/money'
import { accountIndex } from '../lib/accounts'
import { categoryById, categoryNameOf } from '../lib/categories'
import { newId } from '../lib/client/ids'
import { UnsavedRows } from '../lib/client/unsaved-rows'
import {
  publishSubscriptionCreate,
  publishSubscriptionRemove,
  publishSubscriptionUpdate,
} from '../lib/client/subscription-write'
import {
  publishMovementCreate,
  publishMovementRemove,
  publishMovementUpdate,
  publishMovementsCreate,
  publishMovementsRemove,
  publishMovementsUpdate,
  type MovementRemoval,
} from '../lib/client/movement-commands'
import { baseCurrencyOf } from '../domain/investment/exchange-rates'
import {
  priceCurrencyOf,
  readExchangeInput,
  type ExchangeInput,
} from '../domain/investment/operation-exchange'
import type { OperationExchange } from '../lib/operation'
import { unitShortfall, type UnitShortfall } from '../domain/investment/unit-shortfall'
import {
  accountingYear,
  buildMonthGroups,
  monthPosition,
  registryYears,
  steppedMonth,
} from '../domain/transactions/registry'
import { carriesDestination, isTrade, isTransfer } from '../domain/transactions/movement-types'
import { isProviderGoverned } from '../domain/transactions/provenance'
import {
  isTransactionType,
  type BudgetType,
  type Category,
  type InvestmentSide,
  type Transaction,
  type TransactionType,
  type Subscription,
  type SubscriptionFrequency,
} from '../scripts/types'
import {
  advanceSubscriptionDate,
  getFirstUpcomingChargeDate,
  materializeDueSubscriptions,
  type DroppedAdvance,
} from '../scripts/subscriptions'
import {
  buildInvestmentDescription,
  computeInvestmentMovement,
  normalizeInvestmentSide,
  type InvestmentComputedFields,
} from '../scripts/investment-movements'
import {
  isValidISODate,
  monthFromISO,
  parseFloatSafe,
  round2,
  todayISO,
  uid,
} from '../scripts/utils'
import { parseDecimal, parseMoneyInput, parseUnitPrice } from '../lib/number'
import { confirmSaved, refuseDeleted } from './confirm-saved'
import { useFinancialStateStore } from './financial-state'
import { useStockEventsStore } from './stockevents'
import { useSyncStore } from './sync'
import { useUiStore } from './ui'

/**
 * Fechas tras editar una suscripción, con su frecuencia ya aplicada. Cambiar la
 * fecha la convierte en ancla y, si ya pasó, en su primer avance futuro; sin
 * cambio se conserva el ancla y una activa tampoco guarda un cobro pasado.
 */
function editedSubscriptionDates(
  subscription: Pick<Subscription, 'active' | 'frequency' | 'startDate' | 'nextChargeDate'>,
  nextChargeDate: string,
  today: string,
): Pick<Subscription, 'startDate' | 'nextChargeDate'> {
  if (nextChargeDate !== subscription.nextChargeDate) {
    return {
      startDate: nextChargeDate,
      nextChargeDate: getFirstUpcomingChargeDate(
        { frequency: subscription.frequency, startDate: nextChargeDate, nextChargeDate },
        today,
      ),
    }
  }
  return {
    startDate: subscription.startDate,
    nextChargeDate: subscription.active
      ? getFirstUpcomingChargeDate(subscription, today)
      : subscription.nextChargeDate,
  }
}

/** The next charge under `frequency`, counted from the last one made between both states of the row. */
function nextChargeAfter(
  before: Subscription,
  charged: Subscription,
  frequency: SubscriptionFrequency,
): string {
  let last = before.nextChargeDate
  for (;;) {
    const next = advanceSubscriptionDate({ ...before, nextChargeDate: last })
    if (next <= last || next >= charged.nextChargeDate) break
    last = next
  }
  const schedule = { startDate: before.startDate, frequency }
  return getFirstUpcomingChargeDate(
    { ...schedule, nextChargeDate: advanceSubscriptionDate({ ...schedule, nextChargeDate: last }) },
    todayISO(),
  )
}

/** «Suscripción pausada y 1 gasto generado.» */
function withCharges(done: string, count: number): string {
  if (count === 0) return `${done}.`
  return `${done} y ${count} ${count === 1 ? 'gasto generado' : 'gastos generados'}.`
}

/** It has a charge to make, today's or a past one. */
function isDue({ active, nextChargeDate }: Subscription): boolean {
  return active && nextChargeDate <= todayISO()
}

/** Its due charge was made, and nobody changed its schedule, since it was `opened`. */
function chargedSince(opened: Subscription, current: Subscription): boolean {
  return (
    isDue(opened) &&
    opened.startDate === current.startDate &&
    opened.frequency === current.frequency &&
    opened.nextChargeDate < current.nextChargeDate
  )
}

export interface NewTransactionInput {
  date: string
  month: Month
  type: TransactionType
  accountId: string
  /** Required for a saving: the cash account the money moves to. */
  destinationAccountId?: string
  categoryId: string | null
  description: string
  amount: number
}

export interface EditedInvestmentOperation extends ExchangeInput {
  side: string
  units: string
  unitPrice: string
  fee: string
}

/**
 * Whether an edit leaves alone an operation in another currency that has no rate
 * towards the base one (#694): nothing of it was changed and no rate was typed.
 */
function keepsOperation(
  existing: Transaction,
  edited: EditedInvestmentOperation,
  baseCurrency: string,
): boolean {
  const currency = priceCurrencyOf(existing, baseCurrency)
  const hasRate = existing.exchange && existing.movementCurrency === baseCurrency
  return (
    isTrade(existing.type) &&
    currency !== baseCurrency &&
    !hasRate &&
    !edited.exchangeRate?.trim() &&
    edited.currency === currency &&
    edited.side === existing.side &&
    parseDecimal(edited.units) === Number(existing.units) &&
    parseUnitPrice(edited.unitPrice) === Number(existing.unitPrice) &&
    parseMoneyInput(edited.fee) === round2(existing.fee)
  )
}

/** Whether an edit leaves the figures as they were: then the saved amount is not worked out again. */
function sameOperation(
  existing: Transaction,
  edited: Pick<
    InvestmentComputedFields,
    'normalizedUnits' | 'normalizedUnitPrice' | 'normalizedFee'
  > & { side: InvestmentSide; exchange?: OperationExchange },
  baseCurrency: string,
): boolean {
  return (
    isTrade(existing.type) &&
    (existing.movementCurrency ?? baseCurrency) === baseCurrency &&
    existing.side === edited.side &&
    existing.units === edited.normalizedUnits &&
    existing.unitPrice === edited.normalizedUnitPrice &&
    (existing.fee ?? 0) === edited.normalizedFee &&
    existing.exchange?.currency === edited.exchange?.currency &&
    existing.exchange?.rate === edited.exchange?.rate
  )
}

export interface EditedTransactionInput {
  date: string
  /** The month it counts in; defaults to the month of the date. */
  month?: Month
  accountId: string
  destinationAccountId?: string
  type: string
  categoryId: string | null
  description: string
  amount: string
  declared?: boolean
  time?: string
  /** The operation of a trade, when the edit changes its financial fields (#684). */
  operation?: EditedInvestmentOperation
}

export interface BulkTransactionChanges {
  type: string
  accountId: string
  categoryId: string
}

export interface NewSubscriptionInput {
  name: string
  amount: number
  accountId: string
  categoryId: string | null
  frequency: SubscriptionFrequency
  firstChargeDate: string
}

export interface EditedSubscriptionInput {
  name: string
  amount: number
  accountId: string
  categoryId: string | null
  frequency: SubscriptionFrequency
  nextChargeDate: string
}

const SAVING_ACCOUNTS_MESSAGE =
  'El ahorro necesita una cuenta de efectivo de origen y otra distinta de destino.'
const INVESTMENT_OPERATION_MESSAGE =
  'Una inversión necesita su símbolo, sus títulos y su precio: regístrala como compra o venta.'

const MOVEMENT_NOT_SAVED = 'No se pudo guardar el movimiento.'
const RETRY_MOVEMENT = `${MOVEMENT_NOT_SAVED} Inténtalo de nuevo.`
const SUBSCRIPTION_NOT_SAVED = 'No se pudo guardar la suscripción. Inténtalo de nuevo.'

export const useMovementsStore = defineStore('movements', () => {
  const financialStateStore = useFinancialStateStore()
  const stockEventsStore = useStockEventsStore()
  const uiStore = useUiStore()
  const { showToast } = useToast()
  const ui = uiStore.ui
  const today = useToday()
  const currentYear = computed(() => today.value.getFullYear())

  /** Publishes movements the State already shows; it keeps them as they are until they are queued. */
  function publishShown(
    ids: readonly string[],
    publication: ReturnType<typeof publishMovementCreate>,
  ): Promise<boolean> {
    const syncStore = useSyncStore()
    return syncStore.queueShown('transactions', ids, (unsaved) =>
      syncStore.runIntention(publication.pipe(Effect.provideService(UnsavedRows, unsaved)), false),
    )
  }

  function publishShownSubscription(
    id: string,
    publication: ReturnType<typeof publishSubscriptionCreate>,
  ): Promise<boolean> {
    return useSyncStore().publishShown('subscriptions', [id], publication, false)
  }

  /** Publishes what changed since `known`. */
  function publishSubscriptionEdit(known: Subscription): Promise<boolean> {
    return publishShownSubscription(known.id, publishSubscriptionUpdate(known))
  }

  /** A saving moves money between two different cash accounts. */
  function isValidSavingAccounts(input: {
    accountId: string
    destinationAccountId?: string
  }): boolean {
    const cash = new Set(financialStateStore.cashAccounts.map((account) => account.id))
    return (
      Boolean(input.destinationAccountId) &&
      input.destinationAccountId !== input.accountId &&
      cash.has(input.accountId) &&
      cash.has(input.destinationAccountId as string)
    )
  }

  const accountIndexById = computed(() => accountIndex(financialStateStore.accounts))

  function getAccountName(accountId: string): string {
    return accountIndexById.value.get(accountId)?.name || accountId || '-'
  }

  const subscriptions = computed(() => financialStateStore.subscriptions)

  const years = computed(() => registryYears(financialStateStore.transactions, currentYear.value))

  /** The selected year's movements under the toolbar filters, by month. */
  const monthGroups = computed(() =>
    buildMonthGroups(financialStateStore.transactions, ui.txYear, ui.txFilters, ui.txSort, (tx) =>
      categoryNameOf(financialStateStore.state.categories, tx.categoryId),
    ),
  )

  /** Movements of the selected year, whatever the filters (the tab's count). */
  const yearCount = computed(() => {
    let count = 0
    financialStateStore.transactions.forEach((tx) => {
      if (accountingYear(tx) === ui.txYear) count += 1
    })
    return count
  })

  function monthFrom(delta: -1 | 1): number | null {
    return steppedMonth(
      financialStateStore.transactions,
      monthPosition(ui.txYear, ui.txFilterMonth),
      monthPosition(currentYear.value, monthFromDate(today.value)),
      delta,
    )
  }

  /** True from the current month on, unless a later one has movements: the band cannot move forward. */
  const isLatestMonth = computed(() => monthFrom(1) === null)

  const selectedTransactions = computed(() => {
    const selected = new Set(ui.txSelectedIds)
    return financialStateStore.transactions.filter((item) => selected.has(item.id))
  })

  // A selection only covers rows the user can see: changing the year or a
  // filter drops it, so a bulk delete never reaches hidden movements.
  watch(
    () => [ui.txYear, JSON.stringify(ui.txFilters)],
    () => {
      ui.txSelectedIds = []
    },
  )

  /** One ordered list per type, rebuilt only when the financial state changes. */
  const orderedCategoriesByType = computed<Record<BudgetType, Category[]>>(() => ({
    income: getOrderedCategoriesForType(financialStateStore.state, 'income'),
    expense: getOrderedCategoriesForType(financialStateStore.state, 'expense'),
    saving: getOrderedCategoriesForType(financialStateStore.state, 'saving'),
    investment: getOrderedCategoriesForType(financialStateStore.state, 'investment'),
  }))

  function orderedCategories(type: BudgetType): Category[] {
    return orderedCategoriesByType.value[type]
  }

  function setMonth(month: Month): void {
    ui.txFilterMonth = month
  }

  /** Moves the band one step back or forward (`steppedMonth`), across the turn of the year. */
  function stepMonth(delta: -1 | 1): void {
    const position = monthFrom(delta)
    if (position === null) return
    const year = Math.floor(position / 12)
    if (year !== ui.txYear) setYear(year)
    ui.txFilterMonth = ALL_MONTHS[position - year * 12]
  }

  /** Shows another year, starting at its latest month with movements. */
  function setYear(year: number): void {
    ui.txYear = year
    ui.txSelectedIds = []
    if (year === currentYear.value) {
      ui.txFilterMonth = monthFromDate(today.value)
      return
    }
    const months = buildMonthGroups(
      financialStateStore.transactions,
      year,
      { search: '', types: [], accountIds: [] },
      ui.txSort,
    ).map((group) => group.month)
    ui.txFilterMonth = months[0] ?? 12
  }

  function setSelected(id: string, selected: boolean): void {
    const next = new Set(ui.txSelectedIds)
    if (selected) {
      next.add(id)
    } else {
      next.delete(id)
    }
    ui.txSelectedIds = Array.from(next)
  }

  function clearSelection(): void {
    ui.txSelectedIds = []
  }

  /** False when it was not saved. */
  async function addTransaction(input: NewTransactionInput): Promise<boolean> {
    const amount = financialStateStore.roundAmount(input.amount)
    if (amount <= 0) {
      showToast('El importe debe ser mayor que 0.')
      return false
    }
    if (isTransfer(input.type) && !isValidSavingAccounts(input)) {
      showToast(SAVING_ACCOUNTS_MESSAGE)
      return false
    }
    // The server refuses an investment without its operation (#622); the investment store adds those.
    if (isTrade(input.type)) {
      showToast(INVESTMENT_OPERATION_MESSAGE)
      return false
    }

    const transaction: Transaction = {
      id: uid('tx'),
      date: input.date,
      month: input.month,
      type: input.type,
      accountId: input.accountId,
      ...(isTransfer(input.type) ? { destinationAccountId: input.destinationAccountId } : {}),
      categoryId: input.categoryId || null,
      description: input.description.trim(),
      amount,
    }
    financialStateStore.commitState((draft) => {
      draft.transactions.push(transaction)
    })
    return confirmSaved(
      publishShown([transaction.id], publishMovementCreate(transaction.id, transaction)),
      { saved: 'Movimiento guardado.', failed: RETRY_MOVEMENT },
    )
  }

  /**
   * Saves an edit; with `askIfShort`, one that leaves a sale without units is asked about instead.
   * False when it was not saved.
   */
  async function saveEdit(
    id: string,
    fields: EditedTransactionInput,
    { askIfShort }: { askIfShort?: (shortfall: UnitShortfall) => void } = {},
  ): Promise<boolean> {
    const existing = financialStateStore.transactions.find((tx) => tx.id === id)
    if (!existing) return refuseDeleted()
    if (isProviderGoverned(existing)) {
      // Provider-governed financial fields stay under the provider's control;
      // an edit that tries to change them is rejected whole, while local
      // metadata (description, category, declared, accounting month) remains
      // editable and is published as a narrow update (#664).
      const requestedDate = fields.date.trim()
      const requestedAccount = fields.accountId.trim()
      const requestedType = fields.type.trim()
      const requestedDestination = fields.destinationAccountId?.trim() ?? ''
      const destinationChanged =
        fields.destinationAccountId !== undefined &&
        requestedDestination !== (existing.destinationAccountId ?? '')
      const requestedAmount = Math.abs(round2(parseFloatSafe(fields.amount, 0)))
      const currentAmount = Math.abs(round2(Number(existing.amount) || 0))
      const governedChanged =
        requestedDate !== existing.date ||
        requestedAccount !== existing.accountId ||
        requestedType !== existing.type ||
        destinationChanged ||
        requestedAmount !== currentAmount
      if (governedChanged) {
        showToast('Fecha, cuenta e importe vienen del proveedor y no se pueden cambiar.')
        return false
      }
      const description = fields.description.trim()
      const categoryId = fields.categoryId?.trim() || null
      const month = fields.month ?? existing.month
      financialStateStore.commitState((draft) => {
        const tx = draft.transactions.find((item) => item.id === id)
        if (!tx) return
        tx.description = description
        tx.categoryId = categoryId
        if (fields.declared !== undefined) tx.declared = fields.declared
        tx.month = month
      })
      return confirmSaved(publishShown([id], publishMovementUpdate(id, existing)), {
        saved: 'Movimiento actualizado.',
        failed: RETRY_MOVEMENT,
      })
    }
    const date = fields.date.trim()
    const accountId = fields.accountId.trim()
    const type = fields.type.trim()
    const categoryId = fields.categoryId?.trim() || null
    const description = fields.description.trim()
    const trade = isTrade(type)
    const symbol =
      existing.symbol ??
      financialStateStore.state.instruments.find((item) => item.id === existing.instrumentId)
        ?.symbol ??
      ''
    const baseCurrency = baseCurrencyOf(financialStateStore.state)
    // An operation without a usable rate that nobody has touched stays as it is.
    const editedOperation =
      trade && fields.operation && !keepsOperation(existing, fields.operation, baseCurrency)
        ? fields.operation
        : undefined
    const { exchange, error: exchangeError } = editedOperation
      ? readExchangeInput(editedOperation, baseCurrency)
      : {}
    if (exchangeError) {
      showToast(exchangeError)
      return false
    }
    const operation = editedOperation
      ? (() => {
          const side = normalizeInvestmentSide(editedOperation.side)
          const computed = computeInvestmentMovement({
            side,
            symbol,
            units: parseDecimal(editedOperation.units),
            unitPrice: parseUnitPrice(editedOperation.unitPrice),
            fee: parseMoneyInput(editedOperation.fee),
            currency: exchange?.currency ?? baseCurrency,
            exchangeRate: exchange?.rate,
            amountCurrency: baseCurrency,
          })
          const invalidOperation =
            computed.normalizedUnits <= 0 ||
            (side === 'opening'
              ? computed.normalizedUnitPrice < 0
              : computed.normalizedUnitPrice <= 0 || computed.signedAmount === 0)
          return invalidOperation
            ? null
            : {
                side,
                units: computed.normalizedUnits,
                unitPrice: computed.normalizedUnitPrice,
                fee: side === 'opening' ? 0 : computed.normalizedFee,
                amount: sameOperation(existing, { side, ...computed, exchange }, baseCurrency)
                  ? existing.amount
                  : computed.signedAmount,
                description: computed.description,
              }
        })()
      : null
    if (editedOperation && !operation) {
      showToast('Precio, títulos y gasto deben ser válidos.')
      return false
    }
    const amount = operation
      ? operation.amount
      : roundMoney(parseFloatSafe(fields.amount, 0), existing.movementCurrency ?? baseCurrency)

    const requiresPositiveAmount = !trade
    const opening = operation ? operation.side === 'opening' : existing.side === 'opening'
    const invalidAmount = requiresPositiveAmount ? amount <= 0 : !opening && amount === 0

    if (!date || !accountId || !type || invalidAmount || !isTransactionType(type)) {
      showToast('Completa fecha, cuenta, tipo e importe válido.')
      return false
    }
    const destinationAccountId = fields.destinationAccountId?.trim() ?? ''
    if (isTransfer(type) && !isValidSavingAccounts({ accountId, destinationAccountId })) {
      showToast(SAVING_ACCOUNTS_MESSAGE)
      return false
    }
    if (operation && !destinationAccountId) {
      showToast('Selecciona una cuenta de inversión.')
      return false
    }

    const shortfall =
      askIfShort &&
      unitShortfall(financialStateStore.transactions, {
        removed: [existing],
        added: [
          {
            ...existing,
            type,
            date,
            ...(operation ? { side: operation.side, units: operation.units } : {}),
            destinationAccountId: destinationAccountId || existing.destinationAccountId,
          },
        ],
      })
    if (shortfall) {
      askIfShort(shortfall)
      return false
    }

    const known = financialStateStore.transactions.find((item) => item.id === id)
    financialStateStore.commitState((draft) => {
      const tx = draft.transactions.find((item): item is Transaction => item.id === id)
      if (!tx) {
        return
      }
      const previousDescription = tx.description
      const previousSide = tx.side
      const previousUnits = Number(tx.units) || 0
      tx.date = date
      tx.month = fields.month ?? monthFromISO(date) ?? tx.month
      tx.accountId = accountId
      const wasInvestment = isTrade(tx.type)
      tx.type = type
      if (isTransfer(type)) tx.destinationAccountId = destinationAccountId
      // An investment keeps the investment account it lands in: the edit form
      // does not offer it, so only an explicit one changes it.
      else if (isTrade(type) && destinationAccountId) tx.destinationAccountId = destinationAccountId
      else if (!(isTrade(type) && wasInvestment)) delete tx.destinationAccountId
      tx.categoryId = categoryId
      if (fields.declared !== undefined) tx.declared = fields.declared
      if (trade && fields.time !== undefined) tx.time = fields.time.trim() || undefined
      if (operation) {
        const autoDescription =
          previousDescription ===
          buildInvestmentDescription(previousSide ?? 'buy', previousUnits, symbol)
        tx.side = operation.side
        tx.units = operation.units
        tx.unitPrice = operation.unitPrice
        tx.fee = operation.fee
        tx.amount = operation.amount
        tx.movementCurrency = baseCurrency
        if (exchange) tx.exchange = exchange
        else delete tx.exchange
        tx.description =
          autoDescription && description === previousDescription
            ? operation.description
            : description
      } else {
        tx.description = description
        tx.amount = amount
      }
    })
    const after = financialStateStore.transactions.find((item) => item.id === id)
    return confirmSaved(publishShown([id], publishMovementUpdate(id, known)), {
      saved: stockEventsStore.withReminder('Movimiento actualizado.', [
        { before: existing, after },
      ]),
      failed: RETRY_MOVEMENT,
    })
  }

  /** «Son dos»: it is not the one a provider brought, nor asked about again. Conciliación says so. */
  async function keepBoth(id: string): Promise<boolean> {
    const known = financialStateStore.transactions.find((item) => item.id === id)
    if (!known) return false
    financialStateStore.commitState((draft) => {
      draft.transactions = draft.transactions.map((item) =>
        item.id === id ? { ...item, notImported: true } : item,
      )
      // Offline nothing projects it again.
      draft.connectionAttention = draft.connectionAttention.flatMap((item) => {
        const twins = item.twins.filter(({ movementId }) => movementId !== id)
        const reviews = item.reviews - (item.twins.length - twins.length)
        return item.keyRejected || reviews ? [{ ...item, reviews, twins }] : []
      })
    })
    return confirmSaved(publishShown([id], publishMovementUpdate(id, known)), {
      failed: RETRY_MOVEMENT,
    })
  }

  /** The first sale that deleting these movements would leave without units. */
  function shortfallWithout(ids: readonly string[]): UnitShortfall | null {
    const { transactions } = financialStateStore
    const removedIds = new Set(ids)
    return unitShortfall(transactions, {
      removed: transactions.filter((tx) => removedIds.has(tx.id) && !isProviderGoverned(tx)),
    })
  }

  /** What is deleted leaves the selection, and comes back to it if it could not be deleted. */
  async function confirmRemoved(
    ids: readonly string[],
    published: Promise<boolean>,
    message: { saved?: string; failed: string },
  ): Promise<boolean> {
    const selected = ui.txSelectedIds.filter((id) => ids.includes(id))
    ui.txSelectedIds = ui.txSelectedIds.filter((id) => !ids.includes(id))
    const removed = await confirmSaved(published, message)
    if (!removed) ui.txSelectedIds = [...new Set([...selected, ...ui.txSelectedIds])]
    return removed
  }

  /**
   * Deletes a movement. `notify: false` leaves the confirmation to the caller,
   * as the undo notice does. Returns whether it was deleted.
   */
  async function deleteTransaction(
    id: string,
    { notify = true }: { notify?: boolean } = {},
  ): Promise<boolean> {
    const target = financialStateStore.transactions.find((tx) => tx.id === id)
    if (!target || isProviderGoverned(target)) return false
    const failed = 'No se pudo eliminar el movimiento. Inténtalo de nuevo.'
    if (hasUnsettledCharge([target]) && !(await refreshSubscriptions())) {
      showToast(failed)
      return false
    }
    financialStateStore.commitState((draft) => {
      draft.transactions = draft.transactions.filter((item) => item.id !== id)
    })
    return confirmRemoved(
      [id],
      publishShown([id], publishMovementRemove({ id, lastKnown: target })),
      {
        saved: notify ? 'Movimiento eliminado.' : undefined,
        failed,
      },
    )
  }

  /**
   * Puts back a movement deleted a moment ago (the undo of a delete), with all
   * its data. It gets a new identity: the old one may already be deleted on the
   * server, and a row is never created twice under the same id (ADR 0001).
   * Deleting it may have imported the operation it resembled, so «no es la importada» is
   * asked again. Null when it was not saved.
   */
  async function restoreTransaction(movement: Transaction): Promise<string | null> {
    const id = uid('tx')
    const restored = {
      ...movement,
      id,
      version: undefined,
      createdAt: undefined,
      notImported: false,
    }
    financialStateStore.commitState((draft) => {
      draft.transactions.push(restored)
    })
    const saved = await confirmSaved(publishShown([id], publishMovementCreate(id, restored)), {
      failed: RETRY_MOVEMENT,
    })
    return saved ? id : null
  }

  /** False when it was not saved. */
  async function applyBulkChanges(changes: BulkTransactionChanges): Promise<boolean> {
    const selectedIds = new Set(ui.txSelectedIds)
    if (selectedIds.size === 0) {
      showToast('Selecciona al menos una fila.')
      return false
    }

    const newType = changes.type.trim()
    const newAccountId = changes.accountId.trim()
    const newCategoryId = changes.categoryId.trim()

    if (!newType && !newAccountId && !newCategoryId) {
      showToast('Define al menos un cambio de lote.')
      return false
    }
    if (newType && !isTransactionType(newType)) {
      showToast('Tipo de movimiento no válido.')
      return false
    }
    if (carriesDestination(newType)) {
      showToast('Un ahorro o una inversión necesitan más datos: apúntalos uno a uno.')
      return false
    }

    let updated = 0
    const knownById = new Map<string, Transaction>()
    financialStateStore.commitState((draft) => {
      draft.transactions.forEach((item) => {
        if (isProviderGoverned(item) || !selectedIds.has(item.id)) {
          return
        }
        // A saving cannot leave from its own destination.
        if (!newType && isTransfer(item.type) && item.destinationAccountId === newAccountId) {
          return
        }
        updated += 1
        knownById.set(item.id, { ...item })
        if (newType && isTransactionType(newType)) {
          // Staying an investment keeps its investment account; any other change drops it.
          if (newType !== item.type) delete item.destinationAccountId
          // Only a trade signs its amount (a sale is negative).
          if (isTrade(item.type) && !isTrade(newType)) item.amount = Math.abs(item.amount)
          if (categoryById(draft.categories, item.categoryId)?.kind !== newType) {
            item.categoryId = null
          }
          item.type = newType
        }
        if (newAccountId) {
          item.accountId = newAccountId
        }
        if (newCategoryId) {
          item.categoryId = newCategoryId
        }
      })
    })
    const edits = financialStateStore.transactions.flatMap((after) => {
      const before = knownById.get(after.id)
      return before ? [{ before, after }] : []
    })
    return confirmSaved(
      publishShown([...knownById.keys()], publishMovementsUpdate([...knownById.keys()], knownById)),
      {
        saved: stockEventsStore.withReminder(
          updated === 1 ? 'Actualizada 1 fila.' : `Actualizadas ${updated} filas.`,
          edits,
        ),
        failed: 'No se pudieron guardar los cambios. Inténtalo de nuevo.',
      },
    )
  }

  /**
   * Whether one of these movements is a charge its subscription still has due: its advance was not
   * saved, and only the movement says that charge was made. Deleted as it is, it would be made again.
   */
  function hasUnsettledCharge(movements: readonly Transaction[]): boolean {
    return movements.some(({ subscriptionId, subscriptionChargeDate }) =>
      financialStateStore.subscriptions.some(
        (row) =>
          row.id === subscriptionId &&
          isDue(row) &&
          row.nextChargeDate <= (subscriptionChargeDate ?? ''),
      ),
    )
  }

  /**
   * Deletes several movements by id (a bulk delete). Provider-governed
   * movements are left alone. Returns whether they were deleted.
   */
  async function deleteTransactions(
    ids: readonly string[],
    { notify = true }: { notify?: boolean } = {},
  ): Promise<boolean> {
    const selectedIds = new Set(ids)
    if (selectedIds.size === 0) {
      if (notify) showToast('Selecciona al menos una fila.')
      return false
    }

    const removals: MovementRemoval[] = financialStateStore.transactions
      .filter((item) => !isProviderGoverned(item) && selectedIds.has(item.id))
      .map((item) => ({ id: item.id, lastKnown: item }))
    if (removals.length === 0) {
      if (notify) showToast('Los movimientos del proveedor no se pueden eliminar.')
      return false
    }
    const removed = removals.map(({ lastKnown }) => lastKnown)
    const failed = 'No se pudieron eliminar los movimientos. Inténtalo de nuevo.'
    if (hasUnsettledCharge(removed) && !(await refreshSubscriptions())) {
      showToast(failed)
      return false
    }
    financialStateStore.commitState((draft) => {
      draft.transactions = draft.transactions.filter(
        (item) => isProviderGoverned(item) || !selectedIds.has(item.id),
      )
    })
    const removedIds = removals.map(({ id }) => id)
    return confirmRemoved(
      [...selectedIds],
      publishShown(removedIds, publishMovementsRemove(removals)),
      {
        saved: notify
          ? stockEventsStore.withReminder(
              removals.length === 1 ? 'Eliminada 1 fila.' : `Eliminadas ${removals.length} filas.`,
              removed.map((before) => ({ before })),
            )
          : undefined,
        failed,
      },
    )
  }

  function deleteSelected(): Promise<boolean> {
    return deleteTransactions(ui.txSelectedIds)
  }

  /**
   * Saves what charging produced: the movements and then the subscriptions
   * whose dates changed. An advance that is not saved is made again on the next
   * startup, without a second charge: the movement says which charge it is.
   * `subscriptions` are as they were before, to send only the dates. They stay
   * as they were when the movements are not saved: those charges are still due.
   * False when something was not saved.
   */
  async function publishCharges(
    generatedIds: readonly string[],
    subscriptions: readonly Subscription[],
  ): Promise<boolean> {
    const syncStore = useSyncStore()
    const updatedIds = subscriptions.map(({ id }) => id)
    let saved = true
    await syncStore.queueShown('subscriptions', updatedIds, async () => {
      if (!(await publishShown(generatedIds, publishMovementsCreate(generatedIds)))) {
        saved = false
        showToast(MOVEMENT_NOT_SAVED)
        return saved
      }
      for (const known of subscriptions) {
        const dates = publishSubscriptionUpdate(known, { automatic: true })
        if (!(await syncStore.runIntention(dates, false))) {
          saved = false
          showToast(SUBSCRIPTION_NOT_SAVED)
        }
      }
      return saved
    })
    return saved
  }

  /** Returns the ids of the charges it made; null when something was not saved. */
  async function refreshSubscriptions(
    recoveredIds: readonly string[] = [],
    dropped: readonly DroppedAdvance[] = [],
  ): Promise<readonly string[] | null> {
    let generatedIds: string[] = []
    let advancedIds: string[] = []
    const today = todayISO()
    const known = financialStateStore.state.subscriptions
    // Runs on every startup: a commit copies the whole State, so only with something due.
    if (known.some(isDue)) {
      financialStateStore.commitState((draft) => {
        const materialized = materializeDueSubscriptions(draft, today, dropped)
        generatedIds = materialized.generatedIds
        advancedIds = materialized.advancedIds
      })
    }
    // Recovered dates must be saved even when their first charge is still in
    // the future; advanced ones carry their new next charge (#612).
    const saved = await publishCharges(
      generatedIds,
      known
        .filter(({ id }) => recoveredIds.includes(id) || advancedIds.includes(id))
        // The server has no dates for a recovered one: the State made them up.
        .map((row) =>
          recoveredIds.includes(row.id) ? { ...row, startDate: '', nextChargeDate: '' } : row,
        ),
    )
    if (saved) return generatedIds
    // What could not be saved leaves the screen, and those charges are due again.
    await useSyncStore().repaintSaved()
    return null
  }

  /** False when it was not saved. */
  async function addSubscription(input: NewSubscriptionInput): Promise<boolean> {
    const name = input.name.trim()
    const amount = financialStateStore.roundAmount(input.amount)
    if (!name || amount <= 0 || !input.accountId || !input.categoryId || !input.firstChargeDate) {
      showToast('Completa nombre, cuenta, categoría, fecha e importe válido.')
      return false
    }

    const subscription: Subscription = {
      id: newId(),
      name,
      amount,
      accountId: input.accountId,
      categoryId: input.categoryId,
      frequency: input.frequency,
      startDate: input.firstChargeDate,
      nextChargeDate: input.firstChargeDate,
      active: true,
    }
    subscription.nextChargeDate = getFirstUpcomingChargeDate(subscription, todayISO())
    financialStateStore.commitState((draft) => {
      draft.subscriptions.push(subscription)
    })
    const saved = await confirmSaved(
      publishShownSubscription(subscription.id, publishSubscriptionCreate(subscription.id)),
      { failed: SUBSCRIPTION_NOT_SAVED },
    )
    if (!saved) return false
    // Saved with its charge still due, so one that cannot be saved is made on the next startup.
    const charged = await chargedUpToToday(subscription)
    showToast(
      charged
        ? withCharges('Suscripción guardada', charged.charges)
        : 'Suscripción guardada. Lo que falta por guardar se reintentará al abrir la app.',
    )
    return true
  }

  /**
   * The subscription about to change or be deleted, with what it already owes charged as it was:
   * otherwise that charge would be left behind. Null when it could not be saved, already told.
   */
  async function chargedUpToToday(
    seen: Subscription,
  ): Promise<{ known: Subscription | undefined; charges: number } | null> {
    const made = await refreshSubscriptions()
    if (!made) return null
    const { subscriptions: rows, transactions } = financialStateStore
    return {
      known: rows.find(({ id }) => id === seen.id),
      charges: transactions.filter(
        ({ id, subscriptionId }) => subscriptionId === seen.id && made.includes(id),
      ).length,
    }
  }

  /** Saves an edit made over `opened`, the row as the form showed it. False when it was not saved. */
  async function updateSubscription(
    id: string,
    input: EditedSubscriptionInput,
    opened?: Subscription,
  ): Promise<boolean> {
    const seen = financialStateStore.subscriptions.find((item) => item.id === id)
    if (!seen) return refuseDeleted()
    const name = input.name.trim()
    const amount = financialStateStore.roundAmount(input.amount, seen.amount)
    if (
      !name ||
      amount <= 0 ||
      !input.accountId ||
      !input.categoryId ||
      !isValidISODate(input.nextChargeDate)
    ) {
      showToast('Completa nombre, cuenta, categoría, fecha e importe válido.')
      return false
    }
    const charged = isDue(seen) ? await chargedUpToToday(seen) : { known: seen, charges: 0 }
    if (!charged) return false
    const { known, charges } = charged
    if (!known) return refuseDeleted()
    const before =
      opened?.nextChargeDate === input.nextChargeDate && chargedSince(opened, seen) ? opened : seen
    // A date left as it was follows the charge just made, and the schedule keeps its anchor.
    const followsCharge =
      input.nextChargeDate === before.nextChargeDate &&
      known.nextChargeDate !== before.nextChargeDate

    financialStateStore.commitState((draft) => {
      const subscription = draft.subscriptions.find((item) => item.id === id)
      if (!subscription) {
        return
      }
      subscription.name = name
      subscription.amount = amount
      subscription.accountId = input.accountId
      subscription.categoryId = input.categoryId
      subscription.frequency = input.frequency
      if (followsCharge) {
        subscription.nextChargeDate = nextChargeAfter(before, known, input.frequency)
        return
      }
      const dates = editedSubscriptionDates(subscription, input.nextChargeDate, todayISO())
      subscription.startDate = dates.startDate
      subscription.nextChargeDate = dates.nextChargeDate
    })
    return confirmSaved(publishSubscriptionEdit(known), {
      saved: withCharges('Suscripción actualizada', charges),
      failed: SUBSCRIPTION_NOT_SAVED,
    })
  }

  async function setSubscriptionActive(id: string, active: boolean): Promise<boolean> {
    const seen = financialStateStore.subscriptions.find((item) => item.id === id)
    if (!seen) return refuseDeleted()
    const charged = isDue(seen) ? await chargedUpToToday(seen) : { known: seen, charges: 0 }
    if (!charged) return false
    const { known, charges } = charged
    if (!known) return refuseDeleted()
    financialStateStore.commitState((draft) => {
      const subscription = draft.subscriptions.find((item) => item.id === id)
      if (subscription) {
        if (active && !subscription.active) {
          subscription.nextChargeDate = getFirstUpcomingChargeDate(subscription, todayISO())
        }
        subscription.active = active
      }
    })
    return confirmSaved(publishSubscriptionEdit(known), {
      saved: withCharges(active ? 'Suscripción reactivada' : 'Suscripción pausada', charges),
      failed: SUBSCRIPTION_NOT_SAVED,
    })
  }

  async function deleteSubscription(id: string): Promise<boolean> {
    const seen = financialStateStore.subscriptions.find((item) => item.id === id)
    const charged = seen && isDue(seen) ? await chargedUpToToday(seen) : { known: seen, charges: 0 }
    if (!charged) return false
    const { known, charges } = charged
    financialStateStore.commitState((draft) => {
      draft.subscriptions = draft.subscriptions.filter((item) => item.id !== id)
    })
    return confirmSaved(
      publishShownSubscription(id, publishSubscriptionRemove(id, known?.version)),
      {
        saved: withCharges('Suscripción eliminada', charges),
        failed: 'No se pudo eliminar la suscripción. Inténtalo de nuevo.',
      },
    )
  }

  return {
    subscriptions,
    years,
    monthGroups,
    yearCount,
    isLatestMonth,
    selectedTransactions,
    getAccountName,
    orderedCategories,
    setMonth,
    stepMonth,
    setYear,
    setSelected,
    clearSelection,
    addTransaction,
    saveEdit,
    keepBoth,
    shortfallWithout,
    deleteTransaction,
    restoreTransaction,
    applyBulkChanges,
    deleteTransactions,
    deleteSelected,
    refreshSubscriptions,
    addSubscription,
    updateSubscription,
    setSubscriptionActive,
    deleteSubscription,
  }
})
