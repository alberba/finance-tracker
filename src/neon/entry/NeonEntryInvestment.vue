<script setup lang="ts">
import { computed, nextTick, reactive, ref, useTemplateRef, watch } from 'vue'

import { useMediaQuery } from '../../composables/useMediaQuery'
import { useEntrySheet, type InvestmentEntryPreset } from '../../composables/useEntrySheet'

import { openingDate } from '../../domain/investment/opening'
import { unitsHeldOn, type UnitShortfall } from '../../domain/investment/unit-shortfall'
import { currencyCodes } from '../../lib/currencies'
import type { Month } from '../../lib/month'
import { toUnitPriceDecimal } from '../../lib/money'
import { parseDecimal, parseMoneyInput, parseUnitPrice } from '../../lib/number'
import type { OperationExchange } from '../../domain/transactions/operation'
import type { InvestmentSide, Transaction } from '../../domain/model'
import { monthFromISO, todayISO } from '../../lib/dates'
import { providerAccountRuleFor } from '../../config/provider-account-rules'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useInvestmentStore } from '../../stores/investment'
import { useStockEventsStore } from '../../stores/stockevents'
import { providerDisplayName } from '../providers'
import NeonButton from '../ui/NeonButton.vue'
import NeonConfirmDialog from '../ui/NeonConfirmDialog.vue'
import type { FigureStep } from '../ui/figure-step'
import NeonFieldError from '../ui/NeonFieldError.vue'
import NeonFigureSheet from '../ui/NeonFigureSheet.vue'
import { FRAME_QUERY } from '../ui/sheet-drag'
import { useFieldError } from '../ui/field-error'
import NeonSwitch from '../ui/NeonSwitch.vue'
import NeonTonalRadios from '../ui/NeonTonalRadios.vue'
import { categoryIcon } from '../ui/category-icons'
import {
  ACCOUNT_ICON,
  ENTRY_FIELD_CLASS,
  ENTRY_LABEL_CLASS,
  nextAccountingMonth,
  openingBeforeLabel,
} from './entry-types'
import NeonEntryDatePicker from './NeonEntryDatePicker.vue'
import NeonEntryPicker from './NeonEntryPicker.vue'
import NeonOperationDetails from './NeonOperationDetails.vue'
import NeonOperationExchange from './NeonOperationExchange.vue'
import NeonShortfallDialog from './NeonShortfallDialog.vue'
import { decimalField, useOperationMoney } from './use-operation-money'

// A new investment from Inversión: a purchase or a sale of a symbol, with the
// fields Inversión › Movimientos keeps (broker, category, units, price, fee,
// currency, date and time). The sheet mounts it afresh on every opening and
// calls `save()` on submit. Opened from an asset's Comprar / Vender, it starts
// on that operation and that asset.
const props = defineProps<{ preset?: InvestmentEntryPreset | null }>()

const investmentStore = useInvestmentStore()
const stockEventsStore = useStockEventsStore()
const financialStateStore = useFinancialStateStore()
const { closeEntrySheet, trackOpening } = useEntrySheet()

const SIDES: ReadonlyArray<{ value: InvestmentSide; label: string }> = [
  { value: 'buy', label: 'Compra' },
  { value: 'sell', label: 'Venta' },
  { value: 'opening', label: 'Apertura' },
]

function nowTime(): string {
  const now = new Date()
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
}

/** The id when it is an investment account still offered for new movements. */
function activeInvestmentAccountId(id: string | undefined): string | undefined {
  return financialStateStore.activeInvestmentAccounts.find((asset) => asset.id === id)?.id
}

// An account the sheet is opened on is respected even when it is archived, and
// so is no longer offered for the rest.
const presetAccount = financialStateStore.investmentAccounts.find(
  (asset) => asset.id === props.preset?.destinationAccountId,
)
const presetOpeningDate = props.preset?.before && openingDate(props.preset.before)
const startDate = (props.preset?.side === 'opening' && presetOpeningDate) || todayISO()

const form = reactive({
  side: (props.preset?.side ?? 'buy') as InvestmentSide,
  symbol: props.preset?.symbol ?? '',
  categoryId: props.preset?.categoryId ?? '',
  accountId:
    financialStateStore.cashAccounts.find((account) => account.id === props.preset?.accountId)
      ?.id ??
    financialStateStore.cashAccounts[0]?.id ??
    '',
  investmentAccountId:
    presetAccount?.id ??
    activeInvestmentAccountId(
      props.preset?.symbol
        ? investmentStore.defaultInvestmentAccountId(props.preset.symbol)
        : undefined,
    ) ??
    financialStateStore.activeInvestmentAccounts[0]?.id ??
    '',
  units: props.preset?.units ? decimalField(props.preset.units) : '',
  unitPrice: '',
  fee: '',
  currency: (props.preset?.currency || financialStateStore.currency || 'EUR').toUpperCase(),
  date: startDate,
  month: (monthFromISO(startDate) ?? 1) as Month,
  time: nowTime(),
  declared: false,
  toCash: false,
})

// The investment account follows the instrument of the typed symbol until the
// user picks one, or the sheet opens on one; a symbol with no instrument leaves what was there.
let investmentAccountPicked = Boolean(presetAccount)
watch(
  () => form.symbol,
  (symbol) => {
    if (investmentAccountPicked) return
    const account = activeInvestmentAccountId(investmentStore.defaultInvestmentAccountId(symbol))
    if (account) form.investmentAccountId = account
  },
)
function pickInvestmentAccount(accountId: string): void {
  investmentAccountPicked = true
  form.investmentAccountId = accountId
}

const brokerCategoryName = computed(
  () =>
    providerAccountRuleFor(financialStateStore.state.accounts, form.accountId)?.categoryName ??
    null,
)

/** The instrument it was opened on, or that its opening was saved with. */
let named: { symbol?: string; instrumentId?: string } = props.preset ?? {}

/** That instrument, while its symbol is still the one there. */
function namedInstrumentId(): string | undefined {
  const { symbol = '', instrumentId } = named
  const same = form.symbol.trim().toUpperCase() === symbol.trim().toUpperCase()
  return same ? instrumentId : undefined
}

/** The instrument the operation goes to; none while the symbol is new. */
function chosenInstrumentId(): string | undefined {
  return namedInstrumentId() ?? investmentStore.findInstrumentId(form.symbol)
}

// Whether there is a key is only known by asking: until then the switch is not offered, and
// the operation goes with what Configuración says.
if (stockEventsStore.settings.enabled) void stockEventsStore.initializeCredential()
// An opening takes no money out: there is no cash to move in Stock Events.
const movesCash = computed(
  () =>
    form.side !== 'opening' && stockEventsStore.canSyncSymbol(form.symbol, chosenInstrumentId()),
)
/** What the switch says; without one, undefined leaves it to the saved setting. */
function chosenToCash(): boolean | undefined {
  if (form.side === 'opening') return false
  return movesCash.value ? form.toCash : undefined
}

const brokerOptions = computed(() =>
  financialStateStore.cashAccounts.map((account) => ({ value: account.id, label: account.name })),
)
const investmentAccountOptions = computed(() =>
  [
    ...financialStateStore.activeInvestmentAccounts,
    ...(presetAccount?.archived ? [presetAccount] : []),
  ].map((asset) => ({ value: asset.id, label: asset.name })),
)
const categoryOptions = computed(() => {
  const brokerCategory = brokerCategoryName.value
    ? investmentStore.investmentCategories.find(
        (category) => category.name === brokerCategoryName.value,
      )
    : undefined
  return (
    brokerCategory
      ? investmentStore.investmentCategories.filter((category) => category.id === brokerCategory.id)
      : investmentStore.investmentCategories
  ).map((category) => ({
    value: category.id,
    label: category.name,
    icon: categoryIcon('investment', category.name),
  }))
})
const selectedCategoryLabel = computed(
  () =>
    investmentStore.investmentCategories.find((category) => category.id === form.categoryId)
      ?.name ?? 'Sin categoría',
)

const detailsOpen = ref(false)
const detailsIncomplete = computed(
  () => !form.accountId || !form.investmentAccountId || !form.categoryId || !form.time,
)
function nameIn(options: Array<{ value: string; label: string }>, id: string): string | undefined {
  return options.find((option) => option.value === id)?.label
}

// The category follows the symbol, as the account does, until the user picks one or the sheet
// opens on one; it is always one of those offered, also when they change.
let categoryPicked = Boolean(props.preset?.categoryId)
watch(
  [() => form.symbol, categoryOptions],
  ([symbol, options]) => {
    const offered = (id: string | undefined) => options.find((option) => option.value === id)?.value
    if (categoryPicked && offered(form.categoryId)) return
    categoryPicked = false
    form.categoryId =
      offered(investmentStore.defaultInvestmentCategoryId(symbol)) ?? options[0]?.value ?? ''
  },
  { immediate: true },
)
function pickCategory(categoryId: string): void {
  categoryPicked = true
  form.categoryId = categoryId
}

watch(
  () => movesCash.value && stockEventsStore.settings.tradesToCash === true,
  (toCash) => (form.toCash = toCash),
  { immediate: true },
)

const money = useOperationMoney(form)
const { base, foreign, rate, shownIn, status: rateStatus, total, breakdown } = money
const currencies = currencyCodes([base.value, form.currency])
const selling = computed(() => form.side === 'sell')
const totalLabel = computed(() => {
  if (selling.value) return 'Total de la venta'
  return form.side === 'opening' ? 'Apertura (sin importe)' : 'Total de la compra'
})
const cashLabel = computed(() =>
  selling.value ? 'Añadir al efectivo en Stock Events' : 'Descontar del efectivo en Stock Events',
)

/** A number read from a field as the store expects it ("2110.3"), or '' when it is none. */
function asInput(value: number): string {
  return Number.isFinite(value) ? String(value) : ''
}

/** A typed unit price with its full decimal precision and no exponent notation. */
function asPriceInput(text: string): string {
  const value = parseUnitPrice(text)
  return Number.isFinite(value) ? toUnitPriceDecimal(value) : ''
}

const datePicker = useTemplateRef<InstanceType<typeof NeonEntryDatePicker>>('datePicker')
// A new day carries its own month only when the month was still following it.
function pickDate(date: string): void {
  form.month = nextAccountingMonth(form.date, form.month, date)
  form.date = date
}

// The date proposed for an opening is no date for a purchase or a sale.
watch(
  () => form.side,
  (side) => {
    if (!presetOpeningDate) return
    if (side === 'opening' && form.date === todayISO()) pickDate(presetOpeningDate)
    else if (side !== 'opening' && form.date === presetOpeningDate) pickDate(todayISO())
  },
)

const openingHint = computed(() => {
  if (form.side !== 'opening') return null
  const before = props.preset?.before
  return before
    ? `Los que tenías antes de ${openingBeforeLabel(before)}`
    : 'Los que ya tenías antes de empezar a apuntar'
})

const fieldError = useFieldError({
  symbol: () => form.symbol,
  units: () => form.units,
  unitPrice: () => form.unitPrice,
})
// An opening may do without the price a purchase was refused for.
watch(() => form.side, fieldError.clear)

const shortfall = ref<UnitShortfall | null>(null)
const askIfShort = (found: UnitShortfall) => (shortfall.value = found)
/** What a provider already brought and is about to be written again. */
const imported = ref<Transaction | null>(null)
const askIfImported = (found: Transaction) => (imported.value = found)
const importedTitle = computed(() => {
  const provider = imported.value?.provenance?.provider
  return provider
    ? `${providerDisplayName(provider)} ya trajo esta ${selling.value ? 'venta' : 'compra'}`
    : ''
})
/** The sale that waits while the opening it lacks is written down. */
let waitingSale: { fields: typeof form; exchange: OperationExchange | undefined } | null = null

// A second press while the first is being saved would write it twice.
let adding = false
async function add(ask?: Parameters<typeof investmentStore.addMovement>[1]): Promise<boolean> {
  if (adding) return false
  adding = true
  const added = investmentStore.addMovement(
    {
      date: form.date,
      month: form.month,
      time: form.time,
      side: form.side,
      symbol: form.symbol,
      instrumentId: namedInstrumentId(),
      categoryId: form.categoryId || null,
      unitPrice: asPriceInput(form.unitPrice),
      units: asInput(parseDecimal(form.units)),
      fee: asInput(parseMoneyInput(form.fee)) || '0',
      ...money.exchangeInput(),
      accountId: form.accountId,
      destinationAccountId: form.investmentAccountId || undefined,
      declared: form.declared,
      toCash: chosenToCash(),
    },
    ask,
  )
  return added.finally(() => (adding = false))
}

/** Saves the operation; the store says what is missing when it cannot. True closes the sheet. */
async function save(): Promise<boolean> {
  if (detailsIncomplete.value) detailsOpen.value = true
  if (!datePicker.value?.validate()) return false
  if (!form.symbol.trim()) return refuse('symbol', 'Indica el símbolo.')
  if (!(parseDecimal(form.units) > 0)) return refuse('units', 'Indica los títulos.')
  // An opening may not know what its titles cost.
  if (form.side !== 'opening' && !(parseUnitPrice(form.unitPrice) > 0))
    return refuse('unitPrice', 'Indica el precio.')
  if (!(await add({ askIfImported, askIfShort }))) return false
  if (form.side !== 'opening' || !waitingSale) return true
  const { symbol } = form
  named = { symbol, instrumentId: chosenInstrumentId() }
  Object.assign(form, waitingSale.fields)
  money.load(waitingSale.exchange)
  waitingSale = null
  return false
}

async function saveAnyway(ask?: Parameters<typeof add>[0]): Promise<void> {
  const isSameSheet = trackOpening()
  if ((await add(ask)) && isSameSheet()) closeEntrySheet()
}

function skipImported(): void {
  imported.value = null
  // The question closes first: the sheet cannot give the focus back while it is open.
  void nextTick(closeEntrySheet)
}

function addImportedAnyway(): void {
  imported.value = null
  void saveAnyway({ askIfShort })
}

const priceInput = useTemplateRef<HTMLInputElement>('priceInput')
function registerOpening({ missing, firstYear }: UnitShortfall): void {
  const typedRate = parseDecimal(rate.value)
  waitingSale = {
    fields: { ...form },
    exchange:
      foreign.value && typedRate > 0
        ? { currency: form.currency, rate: typedRate, shownIn: shownIn.value }
        : undefined,
  }
  const start = openingDate({ year: firstYear, month: 1 })
  Object.assign(form, {
    side: 'opening',
    units: decimalField(missing),
    unitPrice: '',
    fee: '',
    date: start,
    month: monthFromISO(start),
  })
  if (desktopFrame.value) void nextTick(() => priceInput.value?.focus())
  else writing.value = 'unitPrice'
}

function refuse(...refused: Parameters<typeof fieldError.refuse>): false {
  fieldError.refuse(...refused)
  return false
}

// On a phone the three figures are typed large, one after another, with the
// total in sight; on desktop, in their own fields.
type Figure = 'units' | 'unitPrice' | 'fee'
const desktopFrame = useMediaQuery(FRAME_QUERY)
const FIGURES: ReadonlyArray<{ key: Figure; label: string; placeholder: string }> = [
  { key: 'units', label: 'Títulos', placeholder: '0' },
  { key: 'unitPrice', label: 'Precio', placeholder: '0,00' },
  { key: 'fee', label: 'Comisión', placeholder: '0,00' },
]
const writing = ref<Figure | null>(null)
/** Typed in that sheet: the one behind does not see it, and closing it would lose it. */
const typedLarge = ref(false)
const steps = computed(() =>
  FIGURES.map(({ key, label, placeholder }): FigureStep<Figure> => ({
    key,
    title: label,
    label,
    caption: label,
    text: form[key],
    placeholder,
    currency: key === 'units' ? undefined : form.currency,
    decimals: key === 'fee' ? 2 : 12,
  })),
)
const nextFigure = (key: Figure): Figure | null =>
  FIGURES[FIGURES.findIndex((figure) => figure.key === key) + 1]?.key ?? null
function write(key: Figure, text: string): void {
  form[key] = text
  typedLarge.value = true
}

/** What there is to sell that day of the instrument, in the chosen account. */
const held = computed(() => {
  const instrumentId = chosenInstrumentId()
  if (!selling.value || !instrumentId) return 0
  const position = { accountId: form.investmentAccountId, instrumentId }
  return unitsHeldOn(financialStateStore.transactions, position, form.date)
})
const sellsAll = computed(() => parseDecimal(form.units) === held.value)
function sellAll(): void {
  write('units', decimalField(held.value))
}

defineExpose({ save, side: computed(() => form.side), typedLarge })

const numberClass = `${ENTRY_FIELD_CLASS} font-display text-end tabular-nums`
const sellAllClass =
  'text-text outline-accent rounded-pill min-h-11 text-[14px] font-extrabold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2'
</script>

<template>
  <NeonTonalRadios
    v-model="form.side"
    :options="SIDES"
    class="p-bond"
    aria-label="Operación"
    data-form-kind
  />

  <div class="gap-item grid grid-cols-[minmax(0,1fr)_5.5rem]">
    <label :class="ENTRY_LABEL_CLASS">
      Símbolo
      <input
        v-model="form.symbol"
        name="symbol"
        maxlength="20"
        placeholder="VWCE"
        autocapitalize="characters"
        spellcheck="false"
        v-bind="fieldError.attrs('symbol')"
        :class="[ENTRY_FIELD_CLASS, 'placeholder:text-faint uppercase']"
      />
    </label>
    <label :class="ENTRY_LABEL_CLASS">
      Moneda
      <select v-model="form.currency" name="currency" :class="[ENTRY_FIELD_CLASS, 'px-sibling!']">
        <option v-for="code in currencies" :key="code">{{ code }}</option>
      </select>
    </label>
    <NeonFieldError v-bind="fieldError.shown('symbol')" class="col-span-full" />
  </div>

  <div v-if="!desktopFrame" class="gap-item grid grid-cols-3">
    <div v-for="figure in FIGURES" :key="figure.key" :class="ENTRY_LABEL_CLASS">
      <span aria-hidden="true">{{ figure.label }}</span>
      <button
        type="button"
        aria-haspopup="dialog"
        :aria-label="`${figure.label}: ${form[figure.key] || 'sin escribir'}`"
        v-bind="
          figure.key === 'fee'
            ? {}
            : fieldError.attrs(
                figure.key,
                figure.key === 'units' && openingHint ? 'entry-opening-hint' : undefined,
              )
        "
        :class="[numberClass, 'truncate', form[figure.key] ? '' : 'text-faint!']"
        :data-figure="figure.key"
        @click="writing = figure.key"
      >
        {{ form[figure.key] || figure.placeholder }}
      </button>
    </div>
    <NeonFieldError v-bind="fieldError.shown('units')" class="col-span-full" />
    <NeonFieldError v-bind="fieldError.shown('unitPrice')" class="col-span-full" />
  </div>
  <div v-else class="gap-item grid grid-cols-3">
    <label :class="ENTRY_LABEL_CLASS">
      Títulos
      <input
        v-model="form.units"
        name="units"
        inputmode="decimal"
        placeholder="0"
        v-bind="fieldError.attrs('units', openingHint ? 'entry-opening-hint' : undefined)"
        :class="[numberClass, 'placeholder:text-faint']"
      />
    </label>
    <label :class="ENTRY_LABEL_CLASS">
      Precio
      <input
        ref="priceInput"
        v-model="form.unitPrice"
        name="unitPrice"
        inputmode="decimal"
        placeholder="0,00"
        v-bind="fieldError.attrs('unitPrice')"
        :class="[numberClass, 'placeholder:text-faint']"
      />
    </label>
    <label :class="ENTRY_LABEL_CLASS">
      Comisión
      <input
        v-model="form.fee"
        name="fee"
        inputmode="decimal"
        placeholder="0,00"
        :class="[numberClass, 'placeholder:text-faint']"
      />
    </label>
    <NeonFieldError v-bind="fieldError.shown('units')" class="col-span-full" />
    <NeonFieldError v-bind="fieldError.shown('unitPrice')" class="col-span-full" />
  </div>

  <button
    v-if="held > 0 && !sellsAll"
    type="button"
    class="-mbs-item self-start justify-self-start"
    :class="sellAllClass"
    @click="sellAll"
  >
    Vender todo · {{ decimalField(held) }}
  </button>

  <p v-if="openingHint" id="entry-opening-hint" class="text-soft text-[13px] font-bold">
    {{ openingHint }}
  </p>

  <NeonOperationExchange
    v-if="foreign"
    v-model:rate="rate"
    v-model:shown-in="shownIn"
    :currency="form.currency"
    :base="base"
    :status="rateStatus"
    :field-class="ENTRY_FIELD_CLASS"
    :label-class="ENTRY_LABEL_CLASS"
  />

  <div
    class="bg-bg rounded-field gap-x-sibling p-sibling flex flex-wrap items-center justify-between"
  >
    <span class="text-muted min-w-0 text-[13px] font-bold">
      {{ totalLabel }}
    </span>
    <output
      class="font-display shrink-0 text-[24px] leading-tight font-bold tracking-tight tabular-nums"
      aria-live="polite"
      data-investment-total
    >
      {{ total }}
    </output>
    <span
      v-if="breakdown"
      class="text-soft basis-full text-[13px] font-bold tabular-nums"
      data-investment-breakdown
      >{{ breakdown }}</span
    >
  </div>

  <NeonOperationDetails
    v-model:open="detailsOpen"
    :side="form.side"
    :broker-name="nameIn(brokerOptions, form.accountId)"
    :investment-account-name="nameIn(investmentAccountOptions, form.investmentAccountId)"
    :category-name="nameIn(categoryOptions, form.categoryId)"
    :incomplete="detailsIncomplete"
  >
    <div
      class="gap-x-item gap-y-group grid grid-cols-[repeat(auto-fit,minmax(min(100%,9.5rem),1fr))]"
    >
      <NeonEntryPicker
        v-model="form.accountId"
        :icon="ACCOUNT_ICON"
        label="Broker"
        field
        :options="brokerOptions"
      />
      <NeonEntryPicker
        :model-value="form.investmentAccountId"
        :icon="ACCOUNT_ICON"
        label="Cuenta de inversión"
        field
        :options="investmentAccountOptions"
        @update:model-value="pickInvestmentAccount"
      />
      <NeonEntryPicker
        :model-value="form.categoryId"
        label="Categoría"
        field
        :icon="categoryIcon('investment', selectedCategoryLabel)"
        :options="categoryOptions"
        @update:model-value="pickCategory"
      />
      <label :class="ENTRY_LABEL_CLASS">
        Hora
        <input
          v-model="form.time"
          name="time"
          type="time"
          :class="[ENTRY_FIELD_CLASS, 'tabular-nums']"
        />
      </label>
    </div>
  </NeonOperationDetails>

  <NeonEntryDatePicker
    ref="datePicker"
    v-model:accounting-month="form.month"
    :model-value="form.date"
    @update:model-value="pickDate"
  />

  <div v-if="movesCash" class="gap-group flex min-h-11 items-center justify-between">
    <span class="text-[14px] font-bold">{{ cashLabel }}</span>
    <NeonSwitch v-model="form.toCash" :label="cashLabel" />
  </div>

  <NeonFigureSheet
    v-if="!desktopFrame"
    v-model="writing"
    :steps="steps"
    :next="nextFigure"
    @input="write"
  >
    <template #details>
      <p class="text-muted text-note gap-sibling flex items-baseline justify-between font-bold">
        {{ totalLabel }}
        <span class="font-display text-text text-[18px] font-semibold tabular-nums">{{
          total
        }}</span>
      </p>
    </template>
    <template #hint="{ step }">
      <button
        v-if="step.key === 'units' && held > 0 && !sellsAll"
        type="button"
        :class="sellAllClass"
        @mousedown.prevent
        @click="sellAll"
      >
        Vender todo · {{ decimalField(held) }}
      </button>
    </template>
  </NeonFigureSheet>

  <NeonShortfallDialog
    v-model="shortfall"
    title="¿Guardar la venta?"
    confirm-label="Guardar igualmente"
    :symbol="form.symbol.trim().toUpperCase()"
    offer-opening
    @confirm="saveAnyway()"
    @opening="registerOpening"
  />

  <NeonConfirmDialog
    :open="imported !== null"
    :title="importedTitle"
    @update:open="imported = null"
  >
    Si la apuntas, contará dos veces.
    <template #actions>
      <div class="gap-sibling pbs-item flex flex-wrap justify-end">
        <NeonButton variant="primary" @click="skipImported">No apuntarla</NeonButton>
        <NeonButton @click="addImportedAnyway">Apuntar igualmente</NeonButton>
      </div>
    </template>
  </NeonConfirmDialog>
</template>
