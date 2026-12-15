<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  useTemplateRef,
  watch,
} from 'vue'

import { useEntrySheet } from '../../composables/useEntrySheet'
import { useMoneyFormatter } from '../../composables/useMoneyFormatter'
import { useSectionNavigation } from '../../composables/useSectionNavigation'
import { useToast } from '../../composables/useToast'
import { formatMonthName, formatShortDate, formatWeekdayDate } from '../../lib/format'
import { monthFromDate } from '../../lib/month'
import { parseDecimal } from '../../lib/number'
import { categoryNameOf } from '../../lib/categories'
import { isTrade, hasCashDestination } from '../../domain/transactions/movement-types'
import { computeInvestmentMovement } from '../../scripts/investment-movements'
import type { InvestmentSide, PendingMovement, TransactionType } from '../../scripts/types'
import { monthFromISO, todayISO } from '../../scripts/utils'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useMovementsStore } from '../../stores/movements'
import { useRecurringStore } from '../../stores/recurring'
import { useUiStore } from '../../stores/ui'
import { categoryIcon } from '../ui/category-icons'
import {
  ACCOUNT_ICON,
  ENTRY_FIELD_CLASS,
  ENTRY_LABEL_CLASS,
  ENTRY_TYPES,
  MONTH_OPTIONS,
  nextAccountingMonth,
} from './entry-types'
import NeonEntryDatePicker from './NeonEntryDatePicker.vue'
import NeonEntryInvestment from './NeonEntryInvestment.vue'
import NeonEntryPicker from './NeonEntryPicker.vue'
import NeonChoiceMenu from '../ui/NeonChoiceMenu.vue'

// New movements open as a modal on the desktop and fill the screen on a phone.
// Pending movements keep their review sheet, including the investment operation
// that can be changed before confirming.
const EXIT_MS = 200
const DRAG_CLOSE_RATIO = 0.3
const DRAG_CLOSE_VELOCITY = 0.11

const { open, pending, investmentPreset, closeEntrySheet, takeReturnFocus } = useEntrySheet()
const movementsStore = useMovementsStore()
const recurringStore = useRecurringStore()
const financialStateStore = useFinancialStateStore()
const { formatMoney } = useMoneyFormatter()
const uiStore = useUiStore()
const { showToast } = useToast()
const { navigateTo } = useSectionNavigation()

const dialog = useTemplateRef<HTMLDialogElement>('dialog')
const scrollArea = useTemplateRef<HTMLElement>('scrollArea')
const grip = useTemplateRef<HTMLElement>('grip')
const amountInput = useTemplateRef<HTMLInputElement>('amountInput')
const datePicker = useTemplateRef<InstanceType<typeof NeonEntryDatePicker>>('datePicker')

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
  symbol: '',
  units: '',
  unitPrice: '',
  fee: '',
  time: '',
})

const editing = computed(() => pending.value !== null)
// A new movement started from Inversión can only be an investment: the sheet
// opens on it with no type selector. Set each time the sheet opens.
const investmentOnly = ref(false)
const investmentForm = useTemplateRef<InstanceType<typeof NeonEntryInvestment>>('investmentForm')
// Each opening mounts the investment form afresh, so it starts empty.
const openings = ref(0)
// A new movement fills the screen on a phone, with its own keypad for the amount
// (no system keyboard), and is a modal on the desktop. Reviewing a pending
// movement, and an investment from Inversión on a phone, keep the bottom sheet.
const narrow = ref(false)
const full = computed(() => narrow.value && !editing.value && !investmentOnly.value)
const sheet = computed(() => editing.value || (narrow.value && !full.value))
// Presentations that grow out of their opener by clipping to it, not by scaling.
const clipped = computed(() => sheet.value || full.value)
const PAD_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', ',', '0', '⌫'] as const
const SAVE_LABEL: Record<TransactionType, string> = {
  expense: 'Guardar gasto',
  income: 'Guardar ingreso',
  saving: 'Guardar ahorro',
  investment: 'Guardar inversión',
}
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
type CalcOp = '+' | '−' | '×' | '÷'
const CALC_OPS = [
  { op: '+', label: 'Sumar' },
  { op: '−', label: 'Restar' },
  { op: '×', label: 'Multiplicar' },
  { op: '÷', label: 'Dividir' },
] as const satisfies ReadonlyArray<{ op: CalcOp; label: string }>
const KEY_OPS: Partial<Record<string, CalcOp>> = { '+': '+', '-': '−', '*': '×', x: '×', '/': '÷' }
const calcTerms = ref<Array<{ amount: string; op: CalcOp }>>([])
const calcShown = computed(() =>
  calcTerms.value.map((term) => `${grouped(term.amount)} ${term.op}`).join(' '),
)
/** What the pending operation comes to; null while there is none. */
const calcResult = computed(() => {
  const term = calcTerms.value[0]
  if (!term) return null
  const left = parseDecimal(term.amount)
  // An operator with nothing typed after it does not count yet.
  if (!form.amount) return left
  const right = parseDecimal(form.amount)
  if (term.op === '+') return left + right
  if (term.op === '−') return left - right
  if (term.op === '×') return left * right
  return left / right
})
const currencySymbol = computed(() =>
  financialStateStore.currency === 'EUR' ? '€' : financialStateStore.currency,
)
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
  return value.toFixed(2).replace('.', ',').replace(/,00$/, '')
}

function operate(op: CalcOp): void {
  const pending = calcTerms.value[0]
  if (!form.amount) {
    if (pending) pending.op = op
    return
  }
  if (!pending) {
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

// The figure shrinks with its length so a big amount, or a sum, still fits the screen.
// The figure is 44px, and shrinks only as far as its line needs to fit the
// screen, a sum included. Below 24px the line scrolls instead, its end in view.
const FIGURE_SIZE = 44
const FIGURE_MIN = 24
const figureSize = ref(FIGURE_SIZE)
const figureLine = useTemplateRef<HTMLElement>('figureLine')
/** A line that does not fit even at its smallest: its start fades out. */
const figureClipped = ref(false)
watch([calcShown, amountShown, calcResultShown, full], async () => {
  figureSize.value = FIGURE_SIZE
  await nextTick()
  const line = figureLine.value
  if (!line) return
  const fits = line.clientWidth / line.scrollWidth
  if (fits < 1) figureSize.value = Math.max(FIGURE_MIN, Math.floor(FIGURE_SIZE * fits))
  await nextTick()
  line.scrollLeft = line.scrollWidth
  figureClipped.value = line.scrollWidth > line.clientWidth + 1
})
const accountName = computed(
  () => accountOptions.value.find((option) => option.value === form.accountId)?.label ?? '',
)
const destinationName = computed(
  () =>
    destinationOptions.value.find((option) => option.value === form.destinationAccountId)?.label ??
    '',
)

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

function onPadKey(event: KeyboardEvent): void {
  if (!full.value || event.target instanceof HTMLInputElement) return
  if (event.metaKey || event.ctrlKey || event.altKey) return
  if (event.key === '=') {
    event.preventDefault()
    settleCalc()
    return
  }
  const op = KEY_OPS[event.key]
  if (op) {
    event.preventDefault()
    operate(op)
    return
  }
  const key = event.key === 'Backspace' ? '⌫' : event.key === '.' ? ',' : event.key
  if (!(PAD_KEYS as readonly string[]).includes(key)) return
  event.preventDefault()
  press(key)
}

const typeIndex = computed(() => ENTRY_TYPES.findIndex((option) => option.value === form.type))
/** The day over the figure: «Hoy, 29 de noviembre», «Lunes, 12 de octubre · Cuenta en abril». */
const dateLine = computed(() => {
  const date = form.date || todayISO()
  const weekday = formatWeekdayDate(date)
  const day = date === todayISO() ? `Hoy, ${weekday.split(', ')[1] ?? weekday}` : weekday
  return accountingMonthHint.value ? `${day} · ${accountingMonthHint.value}` : day
})
const dateSummary = computed(() => {
  const date = form.date || todayISO()
  const label = date === todayISO() ? 'Hoy' : formatShortDate(date)
  return monthFromISO(date) === form.month ? label : `${label} · ${formatMonthName(form.month)}`
})
// The phone pill always names the month it counts in, so the entry point to
// «Cuenta en el mes» is visible before opening its panel (#573).
const dateChipText = computed(() =>
  monthFromISO(form.date || todayISO()) === form.month
    ? `${dateSummary.value} · ${formatMonthName(form.month)}`
    : dateSummary.value,
)
// The accounting month only needs saying when it is not the day's own.
const accountingMonthHint = computed(() =>
  monthFromISO(form.date || todayISO()) === form.month
    ? ''
    : `Cuenta en ${formatMonthName(form.month).toLocaleLowerCase('es')}`,
)
/** The type moves money to a destination account it cannot go without (a saving). */
const needsDestination = computed(() => hasCashDestination(form.type))
const isTradeType = computed(() => isTrade(form.type))
const showOperation = computed(() => editing.value && isTradeType.value)
const SIDE_OPTIONS: ReadonlyArray<{ value: InvestmentSide; label: string }> = [
  { value: 'buy', label: 'Compra' },
  { value: 'sell', label: 'Venta' },
]
const accountOptions = computed(() =>
  movementsStore.cashAccounts.map((account) => ({ value: account.id, label: account.name })),
)
const assetOptions = computed(() =>
  financialStateStore.activeInvestmentAccounts.map((asset) => ({
    value: asset.id,
    label: asset.name,
  })),
)
// The amount an investment operation records: gross for a purchase, net of
// fees for a sale. The store recomputes it with the same function.
const investmentTotal = computed(() => {
  const operation = computeInvestmentMovement({
    side: form.side,
    symbol: form.symbol,
    units: parseDecimal(form.units) || 0,
    unitPrice: parseDecimal(form.unitPrice) || 0,
    fee: parseDecimal(form.fee) || 0,
  })
  return Math.abs(operation.signedAmount)
})
// A saving never lands in the account it leaves.
const destinationOptions = computed(() =>
  accountOptions.value.filter((option) => option.value !== form.accountId),
)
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
    categoryOptions.value.find((option) => option.id === form.categoryId)?.label ?? 'Sin categoría',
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
    form.amount = String(investmentTotal.value)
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

function resetForm(date = todayISO()): void {
  calcTerms.value = []
  form.type = investmentOnly.value ? 'investment' : 'expense'
  form.amount = ''
  form.description = ''
  form.date = date
  onDateChange()
  form.accountId = movementsStore.cashAccounts[0]?.id ?? ''
  form.categoryId = categoryOptions.value[0]?.id ?? ''
  form.destinationAccountId = ''
  ensureDestination()
}

function fillFromPending(item: PendingMovement): void {
  filling = true
  form.type = item.type || 'expense'
  form.amount = String(item.amount)
  form.description = item.description
  form.categoryId = item.categoryId ?? ''
  form.accountId = item.accountId
  form.destinationAccountId = item.destinationAccountId ?? ''
  form.date = item.occurrenceDate
  form.month = item.accountingMonth ?? monthFromISO(item.occurrenceDate) ?? form.month
  form.side = item.side ?? 'buy'
  form.symbol = item.symbol ?? ''
  form.units = String(item.units ?? 0)
  form.unitPrice = String(item.unitPrice ?? 0)
  form.fee = String(item.fee ?? 0)
  form.time = item.time ?? ''
  // The type watcher runs in the next flush; it must still see the flag.
  void nextTick(() => (filling = false))
}

/** The amount as the store keeps it (no thousands dots) from what the full screen shows. */
function fromShown(shown: string): string {
  return /^\d{1,3}(?:\.\d{3})+(?:,\d*)?$/.test(shown)
    ? shown.replaceAll('.', '')
    : shown.replace('.', ',')
}

/** The operators, and erasing back into the sum, typed while the figure has the focus. */
function onAmountKey(event: KeyboardEvent): void {
  if (!full.value || event.metaKey || event.ctrlKey || event.altKey) return
  if (event.key === '=') {
    event.preventDefault()
    settleCalc()
    return
  }
  const op = KEY_OPS[event.key]
  if (op || (event.key === 'Backspace' && !form.amount && calcTerms.value.length)) {
    event.preventDefault()
    if (op) operate(op)
    else press('⌫')
  }
}

function updateAmount(event: Event): void {
  const input = event.target
  if (!(input instanceof HTMLInputElement)) return
  const compact = input.value.replace(/\s/g, '')
  if (/^\d*(?:[.,]\d*)?$|^\d{1,3}(?:\.\d{3})+(?:\.\d{0,3}|,\d*)?$/.test(compact)) {
    form.amount = full.value ? fromShown(compact) : input.value
  } else {
    input.value = full.value ? amountShown.value : form.amount
  }
}

function save(addAnother = false): void {
  if (!open.value) return
  if (pending.value) return confirmPending(pending.value.id)
  if (investmentOnly.value) {
    if (investmentForm.value?.save()) closeEntrySheet()
    return
  }
  settleCalc()
  if (!datePicker.value?.validate()) return
  const amount = parseDecimal(form.amount)
  const added = movementsStore.addTransaction({
    date: form.date || todayISO(),
    month: form.month,
    type: form.type,
    accountId: form.accountId,
    destinationAccountId: form.destinationAccountId,
    categoryId: form.categoryId || null,
    description: form.description,
    amount: Number.isFinite(amount) ? amount : 0,
  })
  if (!added) return
  showToast('Movimiento guardado.')
  if (!addAnother) {
    closeEntrySheet()
    return
  }
  resetForm(form.date)
  if (scrollArea.value) scrollArea.value.scrollTop = 0
  amountInput.value?.focus({ preventScroll: true })
}

function confirmPending(id: string): void {
  if (!datePicker.value?.validate()) return
  if (!recurringStore.openPendingMovements.some((item) => item.id === id)) {
    showToast('Este movimiento ya no está por confirmar.')
    closeEntrySheet()
    return
  }
  const amount = parseDecimal(form.amount)
  const confirmed = recurringStore.confirmPending(id, {
    type: form.type,
    date: form.date,
    accountingMonth: form.month,
    accountId: form.accountId,
    destinationAccountId: form.destinationAccountId,
    categoryId: form.categoryId || null,
    description: form.description,
    amount: Number.isFinite(amount) ? amount : 0,
    symbol: form.symbol,
    side: form.side,
    units: parseDecimal(form.units) || 0,
    unitPrice: parseDecimal(form.unitPrice) || 0,
    fee: parseDecimal(form.fee) || 0,
    time: form.time,
  })
  if (!confirmed) {
    showToast(
      showOperation.value
        ? 'Revisa la descripción, la fecha, el símbolo, los títulos y el precio.'
        : 'Revisa la descripción, la fecha y que el importe sea mayor que 0.',
    )
    return
  }
  closeEntrySheet()
}

function openInvestmentMovements(): void {
  closeEntrySheet()
  navigateTo('investment')
}

// --- Opening and closing -------------------------------------------------

let opener: HTMLElement | null = null
let closeTimer: ReturnType<typeof setTimeout> | undefined
let resizeObserver: ResizeObserver | undefined

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))

// The mini modal (desktop) and the bottom sheet (phone) grow out of what opened
// them (the FAB, Apuntar, Comprar…): the box is clipped to that button, in the
// button's colour, and opens to the full surface as the colour turns to the
// panel and the content fades in. Closing runs it back into the button. A sheet
// dragged down leaves by its edge instead. The side panel has no morph.
const MORPH_EASE = 'cubic-bezier(0.2, 0, 0, 1)'
// Durations mirror DESIGN.md («Hoja / panel de alta»); the no-opener fallback
// keyframes at the end of the stylesheet carry the mini modal's 220/180ms too.
const MORPH_MS = { mini: { in: 220, out: 180 }, sheet: { in: 380, out: 260 } }
let morphing: Animation[] = []

function morphKeyframes(element: HTMLElement): {
  shape: Keyframe[]
  colour: Keyframe[]
  opener: string
  panel: string
  content: Keyframe[]
} | null {
  const sidePanel = sheet.value && !narrow.value
  // Focus can rest on the page itself: that is no button to grow from.
  const origin = opener === document.body || opener === document.documentElement ? null : opener
  if (sidePanel || !origin?.isConnected) return null
  const from = origin.getBoundingClientRect()
  if (!from.width || !from.height) return null
  const box = element.getBoundingClientRect()
  const openerStyle = getComputedStyle(origin)
  const radius = Math.min(parseFloat(openerStyle.borderTopLeftRadius) || 0, from.height / 2)
  const surfaceRadius = parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0
  const panel = getComputedStyle(element).backgroundColor
  const colour = /rgba?\(.*,\s*0\)$|transparent/.test(openerStyle.backgroundColor)
    ? panel
    : openerStyle.backgroundColor
  // Bounds are viewport pixels; clip-path lengths are scaled by the frame's zoom.
  const zoom = Number(getComputedStyle(element).getPropertyValue('--ui-zoom')) || 1
  const inset = (distance: number) => `${distance / zoom}px`
  const start = `inset(${inset(from.top - box.top)} ${inset(box.right - from.right)} ${inset(box.bottom - from.bottom)} ${inset(from.left - box.left)} round ${radius}px)`
  const end = `inset(0px 0px 0px 0px round ${surfaceRadius}px ${surfaceRadius}px 0px 0px)`
  // The mini modal opens beside its opener, not over it: there is nothing of it
  // under the button to clip, so it grows from the button's rectangle by moving
  // and scaling (from the top left corner, see `.entry-mini`).
  const grow = `translate(${(from.left - box.left) / zoom}px, ${(from.top - box.top) / zoom}px) scale(${from.width / box.width}, ${from.height / box.height})`
  return {
    shape: clipped.value
      ? [{ clipPath: start }, { clipPath: end }]
      : [{ transform: grow }, { transform: 'none' }],
    // Linear, apart from the shape's easing: the colour turns while it grows.
    colour: [
      { backgroundColor: colour },
      { backgroundColor: panel, offset: 0.4 },
      { backgroundColor: panel },
    ],
    opener: colour,
    panel,
    content: [{ opacity: 0 }, { opacity: 0, offset: 0.3 }, { opacity: 1 }],
  }
}

function stopMorph(): void {
  morphing.forEach((animation) => animation.cancel())
  morphing = []
}

/** Grows the sheet out of its opener; false when there is nothing to grow from. */
function morphIn(element: HTMLElement): boolean {
  stopMorph()
  if (reducedMotion()) return false
  // Marked first so that the sheet's own slide-up animation (`animate-sheet-in`)
  // is off when the box is measured: it would offset it by 48px.
  element.setAttribute('data-morph', '')
  const frames = morphKeyframes(element)
  if (!frames) {
    element.removeAttribute('data-morph')
    return false
  }
  const duration = MORPH_MS[clipped.value ? 'sheet' : 'mini'].in
  morphing = [
    element.animate(frames.shape, { duration, easing: MORPH_EASE }),
    element.animate(frames.colour, { duration, easing: 'linear' }),
    ...[...element.children].map((child) =>
      child.animate(frames.content, { duration, easing: 'linear' }),
    ),
  ]
  return true
}

/** Runs the sheet back into its opener, then `done`; false when it can't. */
function morphOut(element: HTMLElement, done: () => void): boolean {
  if (reducedMotion() || element.style.transform) return false
  const frames = morphKeyframes(element)
  if (!frames) return false
  stopMorph()
  element.setAttribute('data-morph', '')
  const options = {
    duration: MORPH_MS[clipped.value ? 'sheet' : 'mini'].out,
    easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
    fill: 'forwards',
  } as const
  const shape = element.animate(frames.shape.toReversed(), options)
  // The mini modal is the panel's colour while it still carries content, turns
  // to the opener's early (the shape is eased: it is already small at half the
  // time) and fades out over the real button at the end, so that neither its
  // label nor its lack of shadow pop in when the dialog closes. The bottom
  // sheet keeps the opening's colours, reversed.
  const { opener: toOpener, panel: toPanel } = frames
  const colour: Keyframe[] = sheet.value
    ? frames.colour.toReversed()
    : [
        { backgroundColor: toPanel, opacity: 1 },
        { backgroundColor: toPanel, opacity: 1, offset: 0.1 },
        { backgroundColor: toOpener, opacity: 1, offset: 0.6 },
        { backgroundColor: toOpener, opacity: 1, offset: 0.8 },
        { backgroundColor: toOpener, opacity: 0 },
      ]
  morphing = [
    shape,
    element.animate(colour, { ...options, easing: 'linear' }),
    ...[...element.children].map((child) =>
      child.animate([{ opacity: 1 }, { opacity: 0, offset: 0.45 }, { opacity: 0 }], {
        ...options,
        easing: 'linear',
      }),
    ),
  ]
  shape.finished.then(done, () => {})
  return true
}

function placeDialog(): void {
  const element = dialog.value
  if (!element?.open || sheet.value) return

  const viewport = window.visualViewport
  const viewportLeft = viewport?.offsetLeft ?? 0
  const viewportTop = viewport?.offsetTop ?? 0
  const viewportWidth = viewport?.width ?? document.documentElement.clientWidth
  const viewportHeight = viewport?.height ?? document.documentElement.clientHeight
  // Trigger bounds and the visual viewport use viewport pixels; style lengths
  // are scaled by the Neon frame's desktop zoom.
  const zoom = Number(getComputedStyle(element).getPropertyValue('--ui-zoom')) || 1
  if (full.value) {
    // The keyboard takes room from the visual viewport: the screen follows it so
    // the save buttons stay above the keyboard.
    element.style.setProperty('--entry-full-top', `${viewportTop / zoom}px`)
    element.style.setProperty('--entry-full-height', `${viewportHeight / zoom}px`)
    return
  }
  const gutter = 12
  element.style.setProperty('--entry-max-height', `${(viewportHeight - 2 * gutter) / zoom}px`)
  const width = element.offsetWidth * zoom
  const height = element.offsetHeight * zoom
  const trigger = opener?.getBoundingClientRect()
  const anchored = trigger && trigger.width > 0 && trigger.height > 0
  const viewportBottom = viewportTop + viewportHeight
  const below = anchored && trigger.bottom + gutter + height <= viewportBottom - gutter
  const top = anchored
    ? below
      ? trigger.bottom + gutter
      : trigger.top - height - gutter
    : viewportTop + (viewportHeight - height) / 2
  const left = anchored ? trigger.right - width : viewportLeft + (viewportWidth - width) / 2
  const x = clamp(left, viewportLeft + gutter, viewportLeft + viewportWidth - width - gutter)
  const y = clamp(top, viewportTop + gutter, viewportBottom - height - gutter)
  element.style.setProperty('--entry-x', `${x / zoom}px`)
  element.style.setProperty('--entry-y', `${y / zoom}px`)
  element.style.setProperty('--entry-from-x', anchored ? `${(trigger.left - x) / zoom}px` : '0px')
  element.style.setProperty('--entry-from-y', anchored ? `${(trigger.top - y) / zoom}px` : '0px')
  element.style.setProperty('--entry-from-width', anchored ? String(trigger.width / width) : '0.97')
  element.style.setProperty(
    '--entry-from-height',
    anchored ? String(trigger.height / height) : '0.97',
  )
}

function reducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

function present(): void {
  const element = dialog.value
  if (!element) return
  clearTimeout(closeTimer)
  element.removeAttribute('data-closing')
  element.removeAttribute('data-entering')
  element.removeAttribute('data-leaving')
  resetDrag()
  // Always empty (or the pending movement's data), even when reopened while
  // the exit animation still runs.
  investmentOnly.value = !pending.value && uiStore.ui.activeSection === 'investment'
  narrow.value = !window.matchMedia('(width >= 61.3125rem)').matches
  openings.value++
  if (pending.value) fillFromPending(pending.value)
  else resetForm()
  const returnTo = takeReturnFocus()
  if (!element.open) {
    opener =
      returnTo ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    element.showModal?.()
  } else if (returnTo) {
    opener = returnTo
  }
  if (scrollArea.value) scrollArea.value.scrollTop = 0
  element.removeAttribute('data-morph')
  stopMorph()
  void nextTick(() => {
    // The form was just reset: measure once the DOM shows it (classes and
    // height of the new presentation), not the previous one.
    if (!sheet.value) placeDialog()
    // Without an opener the mini modal fades in centred (`data-entering`).
    if (!morphIn(element) && !sheet.value) element.setAttribute('data-entering', '')
    // An investment opened from an asset is already half filled: the first empty field.
    const first =
      amountInput.value ??
      [...(scrollArea.value?.querySelectorAll<HTMLInputElement>('input') ?? [])].find(
        (input) => !input.value,
      ) ??
      scrollArea.value?.querySelector<HTMLElement>('input')
    first?.focus({ preventScroll: true })
    if (!editing.value) amountInput.value?.select()
  })
}

function dismiss(): void {
  const element = dialog.value
  if (!element?.open) return
  const finish = () => {
    element.removeAttribute('data-closing')
    element.removeAttribute('data-entering')
    element.removeAttribute('data-morph')
    element.removeAttribute('data-leaving')
    stopMorph()
    element.close()
    resetDrag()
    opener?.focus()
    opener = null
  }
  if (reducedMotion()) return finish()
  element.setAttribute('data-leaving', '')
  if (morphOut(element, finish)) return
  element.setAttribute('data-closing', '')
  closeTimer = setTimeout(finish, EXIT_MS)
}

watch(open, (value) => void nextTick(() => (value ? present() : dismiss())))
onMounted(() => {
  resizeObserver = new ResizeObserver(placeDialog)
  if (dialog.value) resizeObserver.observe(dialog.value)
  window.addEventListener('resize', placeDialog)
  window.visualViewport?.addEventListener('resize', placeDialog)
  window.visualViewport?.addEventListener('scroll', placeDialog)
  if (open.value) present()
})

onBeforeUnmount(() => {
  clearTimeout(closeTimer)
  resizeObserver?.disconnect()
  window.removeEventListener('resize', placeDialog)
  window.visualViewport?.removeEventListener('resize', placeDialog)
  window.visualViewport?.removeEventListener('scroll', placeDialog)
})

function onCancel(event: Event): void {
  // Escape: the shared flag drives the close so state and dialog stay in step.
  event.preventDefault()
  closeEntrySheet()
}

function onScrimClick(event: MouseEvent): void {
  const element = dialog.value
  if (!element || event.target !== element) return
  const bounds = element.getBoundingClientRect()
  if (
    event.clientX < bounds.left ||
    event.clientX > bounds.right ||
    event.clientY < bounds.top ||
    event.clientY > bounds.bottom
  )
    closeEntrySheet()
}

// --- Drag to close (bottom sheet only) -----------------------------------

let dragStart: { y: number; time: number } | null = null
let lastMove: { y: number; time: number } | null = null
let velocity = 0

function setOffset(offset: number, animated: boolean): void {
  const element = dialog.value
  if (!element) return
  element.style.transition = animated ? 'transform 320ms var(--ease-drawer)' : 'none'
  element.style.transform = offset ? `translateY(${offset}px)` : ''
}

function resetDrag(): void {
  dragStart = null
  lastMove = null
  setOffset(0, false)
}

function onDragStart(event: PointerEvent): void {
  // The grip only takes layout in the bottom sheet: in the side panel there
  // is nothing to drag.
  if (!grip.value || grip.value.offsetParent === null) return
  if ((event.target as HTMLElement).closest('button')) return
  dragStart = { y: event.clientY, time: event.timeStamp }
  lastMove = dragStart
  velocity = 0
  ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
}

function onDragMove(event: PointerEvent): void {
  if (!dragStart || !lastMove) return
  const delta = event.clientY - dragStart.y
  const elapsed = event.timeStamp - lastMove.time
  if (elapsed > 0) velocity = (event.clientY - lastMove.y) / elapsed
  lastMove = { y: event.clientY, time: event.timeStamp }
  // Upwards it yields less and less (square root).
  setOffset(delta >= 0 ? delta : -Math.sqrt(-delta) * 2, false)
}

function onDragEnd(event: PointerEvent): void {
  if (!dragStart) return
  const delta = event.clientY - dragStart.y
  const height = dialog.value?.offsetHeight ?? 0
  dragStart = null
  lastMove = null
  if (delta > height * DRAG_CLOSE_RATIO || velocity > DRAG_CLOSE_VELOCITY) {
    closeEntrySheet()
  } else {
    setOffset(0, true)
  }
}

const fieldClass = ENTRY_FIELD_CLASS
const labelClass = ENTRY_LABEL_CLASS
</script>

<template>
  <dialog
    id="neon-entry-sheet"
    ref="dialog"
    class="neon-entry bg-panel text-text flex-col overflow-clip p-0 open:flex"
    :class="
      sheet
        ? 'entry-review rounded-t-sheet shadow-sheet frame:m-0 frame:ms-auto frame:h-(--ui-dvh) frame:max-h-(--ui-dvh) frame:w-[380px] frame:rounded-none frame:border-s frame:border-line frame:shadow-float motion-safe:max-frame:open:animate-sheet-in motion-safe:frame:open:animate-side-in mx-auto mbs-auto mbe-0 max-h-[88%] w-full max-w-140 backdrop:bg-[oklch(0%_none_none/0.55)]'
        : full
          ? 'entry-full motion-safe:open:animate-sheet-in'
          : 'entry-mini rounded-sheet shadow-float backdrop:bg-[oklch(0%_none_none/0.28)]'
    "
    aria-labelledby="neon-entry-title"
    @cancel="onCancel"
    @click="onScrimClick"
    @keydown="onPadKey"
  >
    <div class="flex min-h-0 min-w-0 flex-1 flex-col" :class="full && 'mx-auto w-full max-w-140'">
      <div
        class="shrink-0"
        :class="
          sheet
            ? 'frame:px-6 frame:pbs-6 touch-none px-4 pbs-3'
            : full
              ? 'px-5 pbs-[max(14px,env(safe-area-inset-top,0px))]'
              : 'px-6 pbs-5'
        "
        @pointerdown="onDragStart"
        @pointermove="onDragMove"
        @pointerup="onDragEnd"
        @pointercancel="onDragEnd"
      >
        <div
          v-if="sheet"
          ref="grip"
          class="bg-ctrl-line frame:hidden rounded-pill mx-auto mbe-3.5 h-1 w-9"
          aria-hidden="true"
        ></div>
        <header v-if="full" class="grid grid-cols-[44px_minmax(0,1fr)_44px] items-center gap-2">
          <button
            type="button"
            class="text-soft outline-accent grid size-11 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-140 motion-safe:ease-out motion-safe:active:scale-[0.97]"
            aria-label="Cerrar"
            @click="closeEntrySheet"
          >
            <svg
              class="size-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
          <h2 id="neon-entry-title" class="sr-only">Nuevo movimiento</h2>
          <!-- The title is the type: «Gasto ▾» opens the four types. -->
          <div class="justify-self-center text-[16px] tracking-tight" data-entry-type-menu>
            <NeonChoiceMenu
              look="link"
              placement="start"
              label="Tipo de movimiento"
              :text="ENTRY_TYPES[typeIndex]?.label ?? 'Gasto'"
              :groups="[{ key: 'type', options: ENTRY_TYPES, value: form.type }]"
              @select="(_key, value) => (form.type = value)"
            />
          </div>
          <span aria-hidden="true"></span>
        </header>
        <header
          v-else
          class="flex items-center justify-between gap-3"
          :class="sheet ? 'mbe-3' : 'mbe-2'"
        >
          <div class="grid min-w-0 gap-1">
            <p v-if="editing" class="text-muted text-label tracking-label font-extrabold uppercase">
              Por confirmar
            </p>
            <h2
              id="neon-entry-title"
              :class="
                editing
                  ? 'font-display text-h1-detail tracking-h1 leading-[1.15] font-bold'
                  : 'text-[20px] leading-tight font-extrabold tracking-tight'
              "
            >
              {{
                editing
                  ? 'Editar y confirmar'
                  : investmentOnly
                    ? investmentPreset?.symbol
                      ? `${investmentForm?.selling ? 'Vender' : 'Comprar'} ${investmentPreset.symbol}`
                      : 'Nueva inversión'
                    : 'Nuevo movimiento'
              }}
            </h2>
          </div>
          <button
            type="button"
            class="text-soft outline-accent grid size-11 shrink-0 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-140 motion-safe:ease-out motion-safe:active:scale-[0.97]"
            :class="sheet ? 'border-ctrl-line border' : 'bg-panel2'"
            aria-label="Cerrar"
            @click="closeEntrySheet"
          >
            <svg
              class="size-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </header>
      </div>

      <form
        id="neon-entry-form"
        ref="scrollArea"
        class="@container min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain"
        :class="
          editing
            ? 'frame:px-6 grid grid-cols-[minmax(0,1fr)] content-start gap-4 px-4 pbe-[calc(22px+env(safe-area-inset-bottom,0px))]'
            : [
                'flex flex-col gap-3.5 px-(--entry-gutter) *:shrink-0',
                sheet
                  ? 'pbe-[calc(16px+env(safe-area-inset-bottom,0px))] [--entry-gutter:1rem]'
                  : full
                    ? 'pbs-2 [--entry-gutter:1.25rem]'
                    : 'pbs-2 [--entry-gutter:1.5rem]',
              ]
        "
        autocomplete="off"
        novalidate
        @submit.prevent="save()"
      >
        <template v-if="full">
          <p
            class="text-muted mbs-auto -mbe-2 text-center text-[13px] font-bold"
            aria-live="polite"
          >
            {{ dateLine }}
          </p>
          <!-- The figure is the screen: centred, and it shrinks as it grows. -->
          <label
            ref="figureLine"
            class="font-display flex h-[calc(44px*1.1+0.75rem)] w-full [scrollbar-width:none] items-center [justify-content:safe_center] gap-x-[0.1em] overflow-x-auto pbs-3 leading-[1.1] font-semibold tracking-[-0.06em] tabular-nums *:shrink-0"
            :class="
              figureClipped && '[mask-image:linear-gradient(to_right,transparent,black_3rem)]'
            "
            :style="{ fontSize: `${figureSize}px` }"
          >
            <span
              v-if="!calcTerms.length"
              aria-hidden="true"
              :class="form.amount ? 'text-text' : 'text-muted'"
              >{{ currencySymbol }}</span
            >
            <!-- A sum is grey («110 + 5 =») and only what it comes to is bright («€ 115»). -->
            <span v-if="calcTerms.length" class="text-muted whitespace-nowrap">{{
              calcShown
            }}</span>
            <input
              ref="amountInput"
              :value="amountShown"
              name="amount"
              inputmode="none"
              :placeholder="calcTerms.length ? '' : '0'"
              aria-label="Importe"
              class="caret-accent placeholder:text-muted field-sizing-content max-w-full min-w-[0.62em] rounded-lg bg-transparent p-0 text-center outline-none"
              :class="calcTerms.length > 0 && 'text-muted'"
              @input="updateAmount"
              @keydown="onAmountKey"
            />
            <template v-if="calcTerms.length && form.amount">
              <span class="text-muted" aria-hidden="true">=</span>
              <span class="whitespace-nowrap" aria-live="polite">
                {{ currencySymbol }}&nbsp;{{ calcResultShown }}
              </span>
            </template>
          </label>

          <div class="-mbe-2 grid grid-cols-2 gap-2">
            <NeonEntryPicker
              v-model="form.accountId"
              tile
              :icon="ACCOUNT_ICON"
              :label="needsDestination ? 'De' : 'Cuenta'"
              :options="accountOptions"
            />
            <NeonEntryPicker
              v-if="needsDestination"
              v-model="form.destinationAccountId"
              tile
              :icon="ACCOUNT_ICON"
              label="A"
              :options="destinationOptions"
            />
            <NeonEntryPicker
              v-model="form.categoryId"
              tile
              label="Categoría"
              searchable
              :class="needsDestination && 'col-span-full'"
              :icon="categoryIcon(form.type, selectedCategoryLabel)"
              :options="categoryChoices"
              :recent="recentCategoryChoices"
            />
            <!-- The note gets the width; the day is only its icon. -->
            <div class="col-span-full flex items-center gap-2">
              <label
                class="bg-panel2 rounded-pill focus-within:outline-accent flex min-h-11 min-w-0 flex-1 items-center gap-2.5 ps-4 pe-4 outline-2 outline-transparent"
              >
                <svg
                  class="text-soft size-4.5 shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M4 20h4L19 9l-4-4L4 16v4zM13 7l4 4" />
                </svg>
                <span class="sr-only">Nota</span>
                <input
                  v-model="form.description"
                  name="description"
                  maxlength="140"
                  placeholder="Añadir nota"
                  enterkeyhint="done"
                  class="placeholder:text-soft min-w-0 flex-1 bg-transparent text-[16px] font-bold outline-none"
                />
              </label>
              <NeonEntryDatePicker
                :key="openings"
                ref="datePicker"
                v-model:accounting-month="form.month"
                chip
                :text="dateChipText"
                :months="MONTH_OPTIONS"
                :model-value="form.date"
                @update:model-value="pickDate"
              />
            </div>
          </div>
        </template>

        <div
          v-if="!investmentOnly && !full"
          class="relative flex p-1"
          :class="editing ? 'bg-panel2 rounded-pill gap-[3px]' : 'bg-bg rounded-pill gap-0.5'"
          :style="editing ? undefined : { '--entry-type-index': typeIndex }"
          role="radiogroup"
          aria-label="Tipo de movimiento"
        >
          <span
            v-if="!editing"
            class="pointer-events-none absolute inset-1 grid grid-cols-4 gap-0.5"
            aria-hidden="true"
          >
            <span class="entry-type-indicator bg-panel2 rounded-pill" />
          </span>
          <button
            v-for="option in ENTRY_TYPES"
            :key="option.value"
            type="button"
            role="radio"
            :aria-checked="form.type === option.value"
            :data-entry-type="option.value"
            class="relative min-h-11 min-w-0 flex-1 px-1 font-bold active:brightness-90"
            :class="[
              editing
                ? 'outline-accent rounded-pill min-h-9 px-2 text-[14px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2'
                : 'rounded-pill text-[14px] underline-offset-4 focus-visible:underline focus-visible:outline-2 focus-visible:outline-transparent',
              form.type === option.value
                ? editing
                  ? 'bg-sel-bg text-sel-text'
                  : 'text-text'
                : editing
                  ? 'text-soft'
                  : 'text-muted',
            ]"
            @click="form.type = option.value"
          >
            {{ option.label }}
          </button>
        </div>

        <NeonEntryInvestment
          v-if="investmentOnly"
          ref="investmentForm"
          :key="openings"
          :preset="investmentPreset"
        />

        <label
          v-if="!showOperation && !investmentOnly && !full"
          class="grid grid-cols-[minmax(0,1fr)] gap-1"
          :class="!editing && 'group bg-bg rounded-[20px] px-5 pbs-4 pbe-5'"
        >
          <span :class="[labelClass, !editing && 'group-focus-within:text-accent-text']"
            >Importe</span
          >
          <span
            class="flex items-baseline gap-2"
            :class="editing && 'border-ctrl-line border-be-2 pbe-1.5'"
          >
            <input
              ref="amountInput"
              :value="form.amount"
              name="amount"
              inputmode="decimal"
              placeholder="0,00"
              aria-label="Importe"
              class="font-display text-text placeholder:text-muted min-w-0 flex-1 rounded-sm bg-transparent leading-tight tracking-[-0.035em]"
              :class="
                editing
                  ? 'outline-accent text-[32px] font-bold focus-visible:outline-2 focus-visible:outline-offset-2'
                  : 'caret-accent text-[34px] font-semibold outline-2 outline-transparent'
              "
              @input="updateAmount"
            />
            <span
              aria-hidden="true"
              class="font-display text-muted text-[20px] leading-tight font-bold"
            >
              {{ financialStateStore.currency === 'EUR' ? '€' : financialStateStore.currency }}
            </span>
          </span>
        </label>

        <label v-if="editing" :class="labelClass">
          Descripción
          <input
            v-model="form.description"
            name="description"
            maxlength="140"
            :placeholder="editing ? '' : 'Opcional'"
            :class="fieldClass"
          />
        </label>

        <div v-if="editing" class="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3">
          <label :class="labelClass">
            Categoría
            <select v-model="form.categoryId" name="category" :class="fieldClass">
              <option
                v-for="option in categoryOptions"
                :key="option.id || 'none'"
                :value="option.id"
              >
                {{ option.label }}
              </option>
            </select>
          </label>
          <label :class="labelClass">
            {{ needsDestination ? 'Cuenta origen' : 'Cuenta' }}
            <select v-model="form.accountId" name="accountId" :class="fieldClass">
              <template v-if="showOperation">
                <optgroup v-if="assetOptions.length" label="Activos de inversión">
                  <option v-for="option in assetOptions" :key="option.value" :value="option.value">
                    {{ option.label }}
                  </option>
                </optgroup>
                <optgroup v-if="accountOptions.length" label="Cuentas de efectivo">
                  <option
                    v-for="option in accountOptions"
                    :key="option.value"
                    :value="option.value"
                  >
                    {{ option.label }}
                  </option>
                </optgroup>
              </template>
              <template v-else>
                <option v-for="option in accountOptions" :key="option.value" :value="option.value">
                  {{ option.label }}
                </option>
              </template>
            </select>
          </label>
          <label v-if="needsDestination" :class="[labelClass, 'col-span-full']">
            Cuenta destino
            <select
              v-model="form.destinationAccountId"
              name="destinationAccountId"
              :class="fieldClass"
            >
              <option
                v-for="option in destinationOptions"
                :key="option.value"
                :value="option.value"
              >
                {{ option.label }}
              </option>
            </select>
          </label>
          <NeonEntryDatePicker
            v-if="editing"
            ref="datePicker"
            v-model:accounting-month="form.month"
            :months="MONTH_OPTIONS"
            :model-value="form.date"
            class="col-span-full"
            @update:model-value="pickDate"
          />
        </div>

        <template v-else-if="!investmentOnly && !full">
          <div class="grid grid-cols-1 gap-x-3 gap-y-3.5 @min-[24rem]:grid-cols-2">
            <NeonEntryPicker
              v-model="form.accountId"
              field
              :icon="ACCOUNT_ICON"
              :label="needsDestination ? 'Cuenta origen' : 'Cuenta'"
              :options="accountOptions"
            />
            <NeonEntryPicker
              v-if="needsDestination"
              v-model="form.destinationAccountId"
              field
              :icon="ACCOUNT_ICON"
              label="Cuenta destino"
              :options="destinationOptions"
            />
            <NeonEntryPicker
              v-model="form.categoryId"
              field
              :class="needsDestination && 'col-span-full'"
              label="Categoría"
              searchable
              :icon="categoryIcon(form.type, selectedCategoryLabel)"
              :options="categoryChoices"
              :recent="recentCategoryChoices"
            />
          </div>

          <NeonEntryDatePicker
            :key="openings"
            ref="datePicker"
            v-model:accounting-month="form.month"
            :text="dateSummary"
            :months="MONTH_OPTIONS"
            :model-value="form.date"
            @update:model-value="pickDate"
          />

          <label :class="labelClass">
            Nota
            <input
              v-model="form.description"
              name="description"
              maxlength="140"
              placeholder="Opcional"
              :class="fieldClass"
            />
          </label>
        </template>

        <fieldset
          v-if="showOperation"
          class="grid min-w-0 grid-cols-[repeat(2,minmax(0,1fr))] gap-3"
          data-pending-operation
        >
          <legend :class="[labelClass, 'mbe-1.5']">Operación</legend>
          <div
            class="bg-panel2 rounded-pill col-span-full flex gap-[3px] p-[3px]"
            role="radiogroup"
            aria-label="Operación"
          >
            <button
              v-for="option in SIDE_OPTIONS"
              :key="option.value"
              type="button"
              role="radio"
              :aria-checked="form.side === option.value"
              class="outline-accent rounded-pill min-h-9 flex-1 px-2 text-[14px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2"
              :class="form.side === option.value ? 'bg-sel-bg text-sel-text' : 'text-soft'"
              @click="form.side = option.value"
            >
              {{ option.label }}
            </button>
          </div>
          <label :class="labelClass">
            Símbolo
            <input v-model="form.symbol" name="symbol" placeholder="VWCE" :class="fieldClass" />
          </label>
          <label :class="labelClass">
            Hora
            <input v-model="form.time" name="time" type="time" :class="fieldClass" />
          </label>
          <label :class="labelClass">
            Títulos
            <input v-model="form.units" name="units" inputmode="decimal" :class="fieldClass" />
          </label>
          <label :class="labelClass">
            Precio por título
            <input
              v-model="form.unitPrice"
              name="unitPrice"
              inputmode="decimal"
              :class="fieldClass"
            />
          </label>
          <label :class="labelClass">
            Comisiones
            <input v-model="form.fee" name="fee" inputmode="decimal" :class="fieldClass" />
          </label>
          <div class="grid min-w-0 content-end gap-1.5">
            <span class="text-muted text-[13px] font-bold">Importe total</span>
            <output
              class="font-display flex min-h-[46px] items-center text-[18px] font-bold tabular-nums"
              aria-live="polite"
              data-pending-total
            >
              {{ formatMoney(investmentTotal) }}
            </output>
          </div>
        </fieldset>

        <p v-if="!editing && !investmentOnly && isTradeType" class="text-muted text-[13px]">
          ¿Compras o vendes títulos? Regístralo en
          <a
            href="/inversion"
            class="text-accent-text font-extrabold underline-offset-2 hover:underline"
            @click.prevent="openInvestmentMovements"
            >Inversión › Movimientos</a
          >
          para guardar símbolo, títulos y precio.
        </p>

        <div v-if="editing" class="grid gap-2 pbs-2">
          <button
            type="submit"
            class="bg-accent text-on-accent font-display outline-text rounded-pill min-h-11 w-full border-0 px-[22px] text-[14px] font-bold focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.97]"
          >
            Guardar y confirmar
          </button>
          <button
            type="button"
            class="text-soft outline-accent rounded-pill min-h-11 w-full text-[14px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2"
            @click="closeEntrySheet"
          >
            Cancelar
          </button>
        </div>
        <div
          v-else-if="full"
          class="bg-panel sticky inset-be-0 z-1 mx-[calc(var(--entry-gutter)*-1)] grid gap-0.5 px-3 pbs-1 pbe-[max(12px,env(safe-area-inset-bottom,0px))]"
        >
          <div class="grid grid-cols-5 gap-1.5 pbe-1" role="group" aria-label="Operaciones">
            <button
              v-for="{ op, label } in CALC_OPS"
              :key="op"
              type="button"
              class="bg-panel2 text-soft font-display active:bg-ctrl-line outline-accent rounded-pill grid min-h-11 place-items-center text-[20px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-[background-color,scale] motion-safe:duration-140 motion-safe:ease-out motion-safe:active:scale-[0.97]"
              :class="calcTerms.at(-1)?.op === op && !form.amount && 'bg-sel-bg! text-sel-text!'"
              :aria-label="label"
              @click="operate(op)"
            >
              {{ op }}
            </button>
            <button
              type="button"
              class="bg-panel2 text-soft font-display active:bg-ctrl-line outline-accent rounded-pill grid min-h-11 place-items-center text-[20px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-[background-color,scale] motion-safe:duration-140 motion-safe:ease-out motion-safe:active:scale-[0.97]"
              aria-label="Resolver"
              @click="settleCalc"
            >
              =
            </button>
          </div>
          <div class="grid grid-cols-3" role="group" aria-label="Teclado del importe">
            <button
              v-for="key in PAD_KEYS"
              :key="key"
              type="button"
              class="font-display active:bg-panel2 outline-accent grid min-h-[clamp(44px,7.4dvb,62px)] place-items-center rounded-2xl text-[26px] font-medium tabular-nums focus-visible:outline-2 focus-visible:outline-offset-[-2px] motion-safe:transition-colors motion-safe:duration-120"
              :aria-label="key === '⌫' ? 'Borrar' : key === ',' ? 'Coma decimal' : key"
              @click="press(key)"
            >
              <svg
                v-if="key === '⌫'"
                class="text-soft size-6.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.9"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M21 5H9l-6 7 6 7h12zM17 9l-6 6M11 9l6 6" />
              </svg>
              <template v-else>{{ key }}</template>
            </button>
          </div>
          <button
            type="submit"
            class="bg-accent text-on-accent font-display outline-text rounded-pill mbs-1.5 min-h-13.5 w-full px-6 text-[15px] font-bold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-2 active:brightness-90 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.98]"
          >
            {{ SAVE_LABEL[form.type] }}
          </button>
          <button
            type="button"
            class="text-soft decoration-soft/45 outline-accent rounded-pill min-h-11 text-[14px] font-bold underline underline-offset-[5px] focus-visible:outline-2 focus-visible:outline-offset-2"
            @click="save(true)"
          >
            Guardar y añadir otro
          </button>
        </div>
        <div
          v-else
          class="bg-panel border-line sticky inset-be-0 z-1 mx-[calc(var(--entry-gutter)*-1)] mbs-auto flex flex-col gap-1 border-bs px-(--entry-gutter) pbs-4 @min-[26rem]:flex-row-reverse @min-[26rem]:items-center @min-[26rem]:justify-start @min-[26rem]:gap-3"
          :class="'pbe-6'"
        >
          <button
            type="submit"
            class="bg-accent text-on-accent font-display outline-text rounded-pill min-h-12 px-6 text-[14px] font-bold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-2 active:brightness-90 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.98] @min-[26rem]:min-h-12"
          >
            {{
              !investmentOnly
                ? 'Guardar movimiento'
                : investmentForm?.selling
                  ? 'Guardar venta'
                  : 'Guardar compra'
            }}
          </button>
          <button
            v-if="!investmentOnly"
            type="button"
            class="text-soft decoration-soft/45 outline-accent hover:text-text rounded-pill min-h-12 px-3.5 text-[14px] font-bold underline underline-offset-[5px] focus-visible:outline-2 focus-visible:outline-offset-2"
            @click="save(true)"
          >
            Guardar y añadir otro
          </button>
        </div>
      </form>
    </div>
  </dialog>
</template>

<style scoped>
.entry-mini {
  position: fixed;
  inset: auto;
  inset-inline-start: var(--entry-x, 12px);
  inset-block-start: var(--entry-y, 12px);
  inline-size: min(480px, calc((100vw - 24px) / var(--ui-zoom, 1)));
  max-block-size: var(--entry-max-height, 80dvb);
  margin: 0;
  transform-origin: 0 0;
}

/* Full screen on a phone. Its top and height follow the visual viewport (see placeDialog). */
.entry-full {
  position: fixed;
  inset: auto;
  inset-inline: 0;
  inset-block-start: var(--entry-full-top, 0px);
  inline-size: 100%;
  max-inline-size: none;
  block-size: var(--entry-full-height, 100dvb);
  max-block-size: none;
  margin: 0;
  border-radius: 0;
}

.entry-type-indicator {
  transform: translateX(calc(var(--entry-type-index) * (100% + 0.125rem)));
  box-shadow:
    inset 0 1px 0 color-mix(in oklch, var(--color-text) 6%, transparent),
    0 2px 8px oklch(0% none none / 0.3);
}

@media (prefers-reduced-motion: no-preference) {
  .entry-type-indicator {
    transition: transform 220ms ease-in-out;
  }

  .entry-mini[data-entering] {
    animation: neon-mini-in 220ms var(--ease-out-expo);
    transform-origin: 0 0;
  }

  .entry-mini[data-closing] {
    animation: neon-mini-out 180ms var(--ease-out) forwards;
    transform-origin: 0 0;
  }

  .entry-review[data-closing],
  .entry-full[data-closing] {
    animation: neon-entry-out 200ms var(--ease-out) forwards;
  }

  /* Growing out of its opener (morphIn) instead of sliding up. */
  .entry-review[data-morph],
  .entry-full[data-morph] {
    animation: none;
  }

  /* The veil fades in and out (durations in DESIGN.md). */
  .neon-entry::backdrop {
    animation: neon-fade-in 240ms ease-out;
  }

  .neon-entry[data-leaving]::backdrop {
    animation: neon-entry-veil-out 200ms ease-out forwards;
  }
}

@media (prefers-reduced-motion: no-preference) and (width >= 61.3125rem) {
  .neon-entry::backdrop {
    animation-duration: 260ms;
  }
}

/* As a side panel it goes back out through its edge, whole (`anim-panel`). */
@media (prefers-reduced-motion: no-preference) and (width >= 61.3125rem) {
  .entry-review[data-closing] {
    animation: neon-panel-out 200ms cubic-bezier(0.4, 0, 1, 1) forwards;
  }
}

@keyframes neon-panel-out {
  to {
    transform: translateX(100%);
  }
}

@keyframes neon-entry-veil-out {
  to {
    opacity: 0;
  }
}

/* No opener: the mini modal, centred, fades and pops in and out (`--entry-from-*` is 0.97 then). */
@keyframes neon-mini-in {
  from {
    opacity: 0;
    transform: translate(var(--entry-from-x), var(--entry-from-y))
      scale(var(--entry-from-width), var(--entry-from-height));
  }
}

@keyframes neon-mini-out {
  to {
    opacity: 0;
    transform: translate(var(--entry-from-x), var(--entry-from-y))
      scale(var(--entry-from-width), var(--entry-from-height));
  }
}

@keyframes neon-entry-out {
  to {
    opacity: 0;
    transform: translateY(48px);
  }
}
</style>
