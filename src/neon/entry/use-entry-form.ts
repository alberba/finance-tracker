import { computed, nextTick, reactive, ref, watch } from 'vue'

import { useEntrySheet } from '../../composables/useEntrySheet'
import { useToast } from '../../composables/useToast'
import { useToday } from '../../composables/useToday'
import {
  formatDayMonth,
  formatMonthName,
  formatShortMonthYear,
  formatShortDate,
  formatWeekdayDate,
  currencySymbol as symbolOf,
} from '../../lib/format'
import { monthFromDate } from '../../lib/month'
import { exactProduct, roundMoney, toUnitPriceDecimal } from '../../lib/money'
import {
  formatDecimalInput,
  parseDecimal,
  parseMoneyInput,
  parseUnitPrice,
  withoutCurrency,
} from '../../lib/number'
import type { Operator } from '../../lib/sum-input'
import { categoryNameOf } from '../../domain/categories/categories'
import { computeInvestmentMovement } from '../../domain/investment/investment-movement'
import type { InvestmentSide, PendingMovement, TransactionType } from '../../domain/model'
import { monthFromISO, todayISO } from '../../lib/dates'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useMovementsStore, type NewTransactionInput } from '../../stores/movements'
import { useRecurringStore } from '../../stores/recurring'
import { isRecurringPurchase } from '../../domain/recurring/purchase'
import { instrumentOptions as instrumentOptionsOf } from '../../domain/investment/instrument-labels'
import { baseCurrencyOf } from '../../domain/investment/exchange-rates'
import { carriesDestination, isTrade } from '../../domain/transactions/movement-types'
import { usePendingPurchasesStore } from '../layout/pending-purchases'
import { categoryIcon } from '../ui/category-icons'
import {
  accountingMonthLabel,
  ENTRY_TYPES,
  keepUntouchedDated,
  nextAccountingMonth,
  otherAccountingYear,
} from './entry-types'

/**
 * Entry-form state and save dispatch, extracted from `NeonEntrySheet.vue`:
 * the form fields, the amount calculator, type/account/category adaptation,
 * filling from a pending movement, and the three-way save (pending
 * confirmation, investment child, new movement). The sheet component keeps
 * presentation only — morph/drag geometry, dialog lifecycle, figure
 * measuring and key-event plumbing — and wires the three DOM-bound inputs
 * through `EntryFormHooks`.
 *
 * While the form is filled from a pending movement the adaptation watchers
 * stay quiet (`filling` below): they would replace the pending movement's
 * own account and category. That suppression is an internal detail of the
 * fill, not something callers manage.
 */
export type EntryRefusedField = 'amount' | 'description' | 'units' | 'unitPrice'

export interface EntryFormHooks {
  /** Says what is wrong with a field, under it, and takes the focus there. */
  refuse: (field: EntryRefusedField, message: string) => void
  /** The date picker's typed-date validation; false keeps the sheet open. */
  validateDate: () => boolean
  /** The investment child's save; truthy closes the sheet. */
  saveInvestment: () => Promise<boolean>
  /** After an add-another reset: scroll to top and refocus the amount. */
  afterReset: () => void
  /** Whether the sheet opened on Inversión (investment-only presentation). */
  investmentOnly: () => boolean
}

const NO_AMOUNT = 'El importe debe ser mayor que 0.'

const SAVE_LABEL: Record<TransactionType, string> = {
  expense: 'Guardar gasto',
  income: 'Guardar ingreso',
  saving: 'Guardar ahorro',
  investment: 'Guardar inversión',
}

/** Of a pending movement, checked against each other: an edit of one keeps them all as typed. */
const TEMPLATE_FIELDS = [
  'type',
  'accountId',
  'destinationAccountId',
  'instrumentId',
  'side',
  'units',
  'unitPrice',
  'fee',
] as const

export function useEntryForm(hooks: EntryFormHooks) {
  const { open, pending, closeEntrySheet, trackOpening } = useEntrySheet()
  const movementsStore = useMovementsStore()
  const recurringStore = useRecurringStore()
  const purchases = usePendingPurchasesStore()
  const financialStateStore = useFinancialStateStore()
  const { showToast } = useToast()
  const today = useToday()

  const form = reactive({
    type: 'expense' as TransactionType,
    amount: '',
    description: '',
    categoryId: '',
    accountId: '',
    destinationAccountId: '',
    date: '',
    month: monthFromDate(new Date()),
    side: 'buy' as InvestmentSide,
    instrumentId: '',
    units: '',
    unitPrice: '',
    fee: '',
    time: '',
  })

  const editing = computed(() => pending.value !== null)

  /** An amount as typed («1250,5») with its thousands grouped («1.250,5»). */
  function grouped(amount: string): string {
    if (!amount) return ''
    const [integer = '', decimals] = amount.replaceAll('.', '').split(',')
    const whole = integer.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
    return decimals === undefined ? whole : `${whole},${decimals}`
  }
  /** The typed amount with its thousands grouped, as the full screen shows it. */
  const amountShown = computed(() => grouped(form.amount))

  // The keypad also adds, subtracts, multiplies and divides, one operator at a
  // time: the figure before it waits here (at most one), and the figure being
  // typed is `form.amount`. A second operator first settles the pending one
  // («36 × 4», then «+», gives «144 +»).
  const calcTerms = ref<Array<{ amount: string; op: Operator }>>([])
  const calcShown = computed(() =>
    calcTerms.value.map((term) => `${grouped(term.amount)} ${term.op}`).join(' '),
  )
  /** What the pending operation comes to; null while there is none. */
  const calcResult = computed(() => {
    const term = calcTerms.value[0]
    if (!term) return null
    const left = parseMoneyInput(term.amount)
    // An operator with nothing typed after it does not count yet.
    if (!form.amount) return left
    const right = parseMoneyInput(form.amount)
    if (term.op === '+') return left + right
    if (term.op === '−') return left - right
    if (term.op === '×') return exactProduct(left, right).toNumber()
    return left / right
  })
  const currency = computed(() => baseCurrencyOf(financialStateStore.state))
  const currencySymbol = computed(() => symbolOf(currency.value))
  /** What the pending operation comes to, as money («115», «36,50», «−5»). */
  const calcResultShown = computed(() => {
    const result = calcResult.value
    if (result === null) return ''
    if (!Number.isFinite(result)) return '—'
    const shown = grouped(moneyText(Math.abs(result)))
    return result < 0 ? `−${shown}` : shown
  })
  /** A result as money: two decimals, or none when it is whole («70», «36,50»). */
  function moneyText(value: number): string {
    return roundMoney(value, currency.value).toFixed(2).replace('.', ',').replace(/,00$/, '')
  }

  function operate(op: Operator): void {
    const pendingTerm = calcTerms.value[0]
    if (!form.amount) {
      if (pendingTerm) pendingTerm.op = op
      return
    }
    if (!pendingTerm) {
      calcTerms.value = [{ amount: form.amount, op }]
      form.amount = ''
      return
    }
    const result = calcResult.value
    // Dividing by zero settles nothing: the figure stays to be corrected.
    if (result === null || !Number.isFinite(result)) return
    calcTerms.value = [{ amount: moneyText(result), op }]
    form.amount = ''
  }

  /**
   * «=», and saving, take the sum's result as the amount, which can then be
   * edited; one that is not positive leaves it empty.
   */
  function settleCalc(): void {
    const result = calcResult.value
    if (result === null) return
    calcTerms.value = []
    form.amount = Number.isFinite(result) && result > 0 ? moneyText(result) : ''
  }

  /** A key of the keypad: a digit, the decimal comma or erase. Two decimals at most. */
  function press(key: string): void {
    const current = form.amount
    if (key === '⌫') {
      // With nothing typed, erasing takes back the last operator and its figure.
      const last = !current && calcTerms.value.pop()
      form.amount = last ? last.amount : current.slice(0, -1)
      return
    }
    if (key === ',') {
      if (!current.includes(',')) form.amount = `${current || '0'},`
      return
    }
    const [whole = '', decimals] = current.split(',')
    if (decimals !== undefined && decimals.length >= 2) return
    if (decimals === undefined && whole.replace(/^0+/, '').length >= 7) return
    form.amount = current === '0' ? key : current + key
  }

  const accountOptions = computed(() =>
    financialStateStore.cashAccounts.map((account) => ({ value: account.id, label: account.name })),
  )
  const assetOptions = computed(() =>
    financialStateStore.activeInvestmentAccounts.map((asset) => ({
      value: asset.id,
      label: asset.name,
    })),
  )
  const instrumentOptions = computed(() =>
    instrumentOptionsOf(financialStateStore.state.instruments),
  )
  // The amount an investment operation records: gross for a purchase, net of
  // fees for a sale. The store recomputes it with the same function.
  const investmentTotal = computed(() => {
    const operation = computeInvestmentMovement({
      side: form.side,
      symbol: '',
      units: parseDecimal(form.units) || 0,
      unitPrice: parseUnitPrice(form.unitPrice) || 0,
      fee: parseMoneyInput(form.fee) || 0,
      currency: currency.value,
    })
    return Math.abs(operation.signedAmount)
  })
  // An investment lands in an investment account (#622); a saving, in a cash account other than the
  // one it leaves.
  const destinationOptions = computed(() =>
    isTrade(form.type)
      ? assetOptions.value
      : accountOptions.value.filter((option) => option.value !== form.accountId),
  )

  /** The type moves money to a destination account it cannot go without (a saving, an investment). */
  const needsDestination = computed(() => carriesDestination(form.type))
  const isTradeType = computed(() => isTrade(form.type))
  const showOperation = computed(() => editing.value && isTradeType.value)
  const SIDE_OPTIONS: ReadonlyArray<{ value: InvestmentSide; label: string }> = [
    { value: 'buy', label: 'Compra' },
    { value: 'sell', label: 'Venta' },
  ]

  interface CategoryOption {
    id: string
    label: string
  }

  const categoryOptions = computed<CategoryOption[]>(() => {
    const options = movementsStore.orderedCategories(form.type).map((category) => ({
      id: category.id,
      label: category.name,
    }))
    // A pending movement keeps its category even if it is no longer in the list.
    const original = pending.value
    if (original && original.type === form.type && original.categoryId) {
      if (!options.some((option) => option.id === original.categoryId)) {
        options.unshift({
          id: original.categoryId,
          label: categoryNameOf(financialStateStore.state.categories, original.categoryId),
        })
      }
    }
    return options.length ? options : [{ id: '', label: 'Sin categoría' }]
  })

  const categoryChoices = computed(() =>
    categoryOptions.value
      .toSorted((a, b) => a.label.localeCompare(b.label, 'es'))
      .map((option) => ({
        label: option.label,
        value: option.id,
        icon: categoryIcon(form.type, option.label),
      })),
  )

  const selectedCategoryLabel = computed(
    () =>
      categoryOptions.value.find((option) => option.id === form.categoryId)?.label ??
      'Sin categoría',
  )

  const recentCategoryChoices = computed(() => {
    const lastUse = new Map<string, string>()
    for (const movement of financialStateStore.transactions) {
      if (movement.type !== form.type) continue
      const key = `${movement.date} ${movement.time ?? ''} ${movement.createdAt ?? ''}`
      if (!movement.categoryId) continue
      if (key > (lastUse.get(movement.categoryId) ?? '')) lastUse.set(movement.categoryId, key)
    }
    return categoryChoices.value
      .filter(({ value }) => lastUse.has(value))
      .sort((a, b) => (lastUse.get(b.value) ?? '').localeCompare(lastUse.get(a.value) ?? ''))
      .slice(0, 3)
  })

  const typeIndex = computed(() => ENTRY_TYPES.findIndex((option) => option.value === form.type))
  /** The day over the figure: «Hoy, 29 de noviembre», «Lunes, 12 de octubre · Cuenta en abril». */
  const dateLine = computed(() => {
    const date = form.date || todayISO()
    const weekday = formatWeekdayDate(date)
    const day =
      date === todayISO(today.value) ? `Hoy, ${weekday.split(', ')[1] ?? weekday}` : weekday
    return accountingMonthHint.value ? `${day} · ${accountingMonthHint.value}` : day
  })
  const dateSummary = computed(() => {
    const date = form.date || todayISO()
    const label = date === todayISO(today.value) ? 'Hoy' : formatShortDate(date)
    return monthFromISO(date) === form.month
      ? label
      : `${label} · ${accountingMonthLabel(date, form.month)}`
  })
  // The phone pill always names the month it counts in, so the entry point to
  // «Cuenta en el mes» is visible before opening its panel (#573).
  // With a year of its own, day and month go short: the note shares the row.
  const dateChipText = computed(() => {
    const date = form.date || todayISO()
    const year = otherAccountingYear(date, form.month)
    if (year !== null) {
      const day = date === todayISO(today.value) ? 'Hoy' : formatDayMonth(date)
      return `${day} · ${formatShortMonthYear(form.month, year)}`
    }
    return monthFromISO(date) === form.month
      ? `${dateSummary.value} · ${formatMonthName(form.month)}`
      : dateSummary.value
  })
  // The accounting month only needs saying when it is not the day's own.
  const accountingMonthHint = computed(() => {
    const date = form.date || todayISO()
    return monthFromISO(date) === form.month
      ? ''
      : `Cuenta en ${accountingMonthLabel(date, form.month).toLocaleLowerCase('es')}`
  })

  function pickDate(date: string): void {
    form.month = nextAccountingMonth(form.date, form.month, date)
    form.date = date
  }

  // While the form is filled from a pending movement the watchers below stay
  // quiet: they would replace the pending movement's own account and category.
  let filling = false

  watch(
    () => form.type,
    (type, previous) => {
      if (filling) return
      if (!categoryOptions.value.some((option) => option.id === form.categoryId)) {
        form.categoryId = categoryOptions.value[0]?.id ?? ''
      }
      if (editing.value) adaptAccountToType(type, previous)
      ensureDestination()
      if (
        isTrade(type) &&
        !instrumentOptions.value.some((option) => option.value === form.instrumentId)
      ) {
        form.instrumentId = instrumentOptions.value[0]?.value ?? ''
      }
    },
  )
  watch(() => form.accountId, ensureDestination)

  // Editing a pending movement, an investment may sit in an investment asset and
  // any other type only in a cash account. Leaving an investment keeps the
  // figure its operation came to.
  function adaptAccountToType(type: TransactionType, previous: TransactionType): void {
    const assets = assetOptions.value
    const accounts = accountOptions.value
    if (isTrade(type)) {
      const known = [...assets, ...accounts].some((option) => option.value === form.accountId)
      if (!known) form.accountId = assets[0]?.value ?? accounts[0]?.value ?? ''
      return
    }
    if (isTrade(previous) && investmentTotal.value > 0) {
      form.amount = formatDecimalInput(investmentTotal.value)
    }
    if (assets.some((option) => option.value === form.accountId)) {
      form.accountId = accounts[0]?.value ?? ''
    }
  }

  function ensureDestination(): void {
    if (filling || !needsDestination.value) return
    if (!destinationOptions.value.some((option) => option.value === form.destinationAccountId)) {
      form.destinationAccountId = destinationOptions.value[0]?.value ?? ''
    }
  }

  function onDateChange(): void {
    const month = monthFromISO(form.date)
    if (month !== null) form.month = month
  }

  /** Empties the form for a new movement on the given day. */
  function resetForNew(date = todayISO(), investmentOnly = false): void {
    calcTerms.value = []
    form.type = investmentOnly ? 'investment' : 'expense'
    form.amount = ''
    form.description = ''
    form.date = date
    onDateChange()
    form.accountId = financialStateStore.cashAccounts[0]?.id ?? ''
    form.categoryId = categoryOptions.value[0]?.id ?? ''
    form.destinationAccountId = ''
    form.instrumentId = instrumentOptions.value[0]?.value ?? ''
    ensureDestination()
  }

  /** Puts these values in the form; the adaptation watchers leave them as they are. */
  function fill(values: Partial<typeof form>): void {
    filling = true
    Object.assign(form, values)
    // The type watcher runs in the next flush; it must still see the flag.
    void nextTick(() => (filling = false))
  }

  /** The form a pending movement fills. */
  function formOf(item: PendingMovement): typeof form {
    // A recurring purchase brings the units typed in «Por confirmar» and the day the market opens.
    const purchase = isRecurringPurchase(item) ? purchases.read(item).edit : null
    const date = isRecurringPurchase(item) ? purchases.dayOf(item) : item.occurrenceDate
    const units = purchase?.units ?? item.units
    const unitPrice = purchase?.unitPrice ?? item.unitPrice
    return {
      type: item.type || 'expense',
      amount: formatDecimalInput(item.amount),
      description: item.description,
      categoryId: item.categoryId ?? '',
      accountId: item.accountId,
      destinationAccountId: item.destinationAccountId ?? '',
      date,
      month: item.accountingMonth ?? monthFromISO(date) ?? form.month,
      side: item.side ?? 'buy',
      instrumentId: item.instrumentId ?? '',
      units: units ? String(units) : '',
      unitPrice: unitPrice ? toUnitPriceDecimal(unitPrice) : '',
      fee: formatDecimalInput(item.fee ?? 0),
      time: item.time ?? '',
    }
  }

  function fillFromPending(item: PendingMovement): void {
    fill(formOf(item))
  }

  /**
   * An amount copied from elsewhere without its currency or sign: the type of the movement says
   * which way it goes. The sign stays when it would join the figure `before` it or a sum, and
   * when no figure follows it: it is then the key of the sum.
   */
  function bareAmount(text: string, before = ''): string {
    const amount = withoutCurrency(text).replace(/[\s€]|EUR/gi, '')
    return before || calcTerms.value.length ? amount : amount.replace(/^[-−+](?=\d)/, '')
  }

  /** The amount as the store keeps it (no thousands dots) from a whole one, typed or pasted. */
  function fromShown(shown: string): string {
    if (/^[1-9]\d{0,2}(?:,\d{3})+\.\d+$/.test(shown))
      return shown.replaceAll(',', '').replace('.', ',')
    return /^[1-9]\d{0,2}(?:\.\d{3})+(?:,\d*)?$/.test(shown)
      ? shown.replaceAll('.', '')
      : shown.replace('.', ',')
  }

  /** The amount as it would be saved: «0,001» is already 0. */
  const typedAmount = () => financialStateStore.roundAmount(parseMoneyInput(form.amount))

  /** The movement as typed, or null when a field had to be refused. */
  function readTyped(): NewTransactionInput | null {
    settleCalc()
    if (!hooks.validateDate()) return null
    const amount = typedAmount()
    if (amount <= 0) {
      hooks.refuse('amount', NO_AMOUNT)
      return null
    }
    return {
      date: form.date || todayISO(),
      month: form.month,
      type: form.type,
      accountId: form.accountId,
      destinationAccountId: form.destinationAccountId,
      categoryId: form.categoryId || null,
      description: form.description,
      amount,
    }
  }

  /** Whether the sheet can close: what it holds is saved, or there is nothing left to save. */
  async function saveTyped(): Promise<boolean> {
    if (pending.value) return confirmPending(pending.value)
    if (hooks.investmentOnly()) return hooks.saveInvestment()
    const typed = readTyped()
    return typed !== null && movementsStore.addTransaction(typed)
  }

  const nothingTyped = () => !form.amount && !form.description && !calcTerms.value.length

  /** Empties the form at once for the next one; what cannot be saved comes back if nothing new is typed. */
  async function saveAndAddAnother(isSameSheet: () => boolean): Promise<void> {
    const typed = readTyped()
    if (!typed) return
    const before = { ...form }
    const added = movementsStore.addTransaction(typed)
    resetForNew(form.date)
    hooks.afterReset()
    adding += 1
    const saved = await added.finally(() => (adding -= 1))
    if (!saved && isSameSheet() && nothingTyped()) fill(before)
  }

  // A second press while the first is being saved would write it twice, or refuse the empty form.
  let saving: (() => boolean) | null = null
  let adding = 0
  async function save(addAnother = false): Promise<void> {
    if (!open.value || saving?.() || (adding > 0 && nothingTyped())) return
    const isSameSheet = trackOpening()
    if (addAnother && !pending.value && !hooks.investmentOnly())
      return saveAndAddAnother(isSameSheet)
    saving = isSameSheet
    const done = await saveTyped().finally(() => {
      if (saving === isSameSheet) saving = null
    })
    if (done && isSameSheet()) closeEntrySheet()
  }

  /** The first field a pending movement cannot be confirmed with, and why. */
  function refusedField(): [EntryRefusedField, string] | null {
    if (!form.description.trim()) return ['description', 'Escribe una descripción.']
    if (!isTradeType.value) return typedAmount() > 0 ? null : ['amount', NO_AMOUNT]
    if (!(parseDecimal(form.units) > 0)) return ['units', 'Indica los títulos.']
    if (!(parseUnitPrice(form.unitPrice) > 0)) return ['unitPrice', 'Indica el precio.']
    return null
  }

  async function confirmPending(opened: PendingMovement): Promise<boolean> {
    if (!hooks.validateDate()) return false
    const current = recurringStore.openPendingMovements.find((item) => item.id === opened.id)
    if (!current) {
      showToast('Este movimiento ya no está por confirmar.')
      return true
    }
    const edited = keepUntouchedDated(form, formOf(opened), formOf(current), [TEMPLATE_FIELDS])
    const amount = parseMoneyInput(edited.amount)
    const edit = {
      type: edited.type,
      date: edited.date,
      accountingMonth: edited.month,
      accountId: edited.accountId,
      destinationAccountId: edited.destinationAccountId,
      categoryId: edited.categoryId || null,
      description: edited.description,
      amount: Number.isFinite(amount) ? amount : 0,
      instrumentId: edited.instrumentId,
      side: edited.side,
      units: parseDecimal(edited.units) || 0,
      unitPrice: parseUnitPrice(edited.unitPrice) || 0,
      fee: parseMoneyInput(edited.fee) || 0,
      time: edited.time,
    }
    // What was imported already says its units and its price.
    const missing = refusedField()?.[0]
    const askable = !missing || missing === 'units' || missing === 'unitPrice'
    const answer = askable ? await purchases.askImported(current, edit) : 'none'
    if (!answer) return false
    if (answer === 'same') return true
    const outcome = await recurringStore.confirmPending(opened.id, edit, {
      apart: answer === 'apart',
    })
    if (!outcome.accepted) {
      const refused = refusedField()
      if (refused) {
        hooks.refuse(...refused)
        return false
      }
      showToast(
        showOperation.value
          ? 'Revisa la descripción, la fecha, la cuenta destino, el instrumento, los títulos y el precio.'
          : 'Revisa la descripción, la fecha y que el importe sea mayor que 0.',
      )
      return false
    }
    return true
  }

  return {
    form,
    editing,
    SAVE_LABEL,
    amountShown,
    calcTerms,
    calcShown,
    calcResultShown,
    currencySymbol,
    operate,
    settleCalc,
    press,
    accountOptions,
    assetOptions,
    instrumentOptions,
    destinationOptions,
    investmentTotal,
    needsDestination,
    isTradeType,
    showOperation,
    SIDE_OPTIONS,
    categoryOptions,
    categoryChoices,
    selectedCategoryLabel,
    recentCategoryChoices,
    typeIndex,
    dateLine,
    dateSummary,
    dateChipText,
    pickDate,
    resetForNew,
    fillFromPending,
    bareAmount,
    fromShown,
    save,
  }
}
