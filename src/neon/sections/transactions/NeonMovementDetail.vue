<script setup lang="ts">
import { computed, reactive, ref, useTemplateRef, watch } from 'vue'

import type { Month } from '../../../lib/month'
import { formatLongDate } from '../../../lib/format'
import { formatDecimalInput, parseMoneyInput } from '../../../lib/number'
import { currencyCodes } from '../../../lib/currencies'
import { categoryNameOf } from '../../../domain/categories/categories'
import { isTrade } from '../../../domain/transactions/movement-types'
import type { UnitShortfall } from '../../../domain/investment/unit-shortfall'
import { useEntrySheet } from '../../../composables/useEntrySheet'
import { priceCurrencyOf } from '../../../domain/investment/operation-exchange'
import { isProviderGoverned } from '../../../domain/transactions/provenance'
import type { InvestmentSide, Transaction } from '../../../domain/model'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useMovementsStore } from '../../../stores/movements'
import { useStockEventsStore } from '../../../stores/stockevents'
import {
  accountingMonthOptions,
  keepUntouchedDated,
  nextAccountingMonth,
} from '../../entry/entry-types'
import NeonEntryDatePicker from '../../entry/NeonEntryDatePicker.vue'
import NeonEntryPicker from '../../entry/NeonEntryPicker.vue'
import NeonOperationDetails from '../../entry/NeonOperationDetails.vue'
import NeonOperationExchange from '../../entry/NeonOperationExchange.vue'
import NeonShortfallDialog from '../../entry/NeonShortfallDialog.vue'
import { decimalField, useOperationMoney } from '../../entry/use-operation-money'
import { categoryIcon } from '../../ui/category-icons'
import NeonButton from '../../ui/NeonButton.vue'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'
import NeonDisclosure from '../../ui/NeonDisclosure.vue'
import NeonSwitch from '../../ui/NeonSwitch.vue'
import NeonTonalRadios from '../../ui/NeonTonalRadios.vue'
import { swapView } from '../../ui/view-swap'
import NeonRuleHistoryPanel from '../settings/NeonRuleHistoryPanel.vue'
import type { AmountTone, MovementDetail } from './registry-view-model'
import { movementProvenanceView } from './registry-view-model'

// The detail of one movement in the shared detail panel: its data, how its
// category stands against the budget and the latest movements with the same
// description (artboard «Movimientos», open row). Provider-governed movements
// keep their financial fields under the provider's control, while local
// metadata (description, category, declared, accounting month) remains
// editable (#664). The «Recurrente» badge opens the rule's history; planned against
// executed values and the provider's link fold below, open when they differ.
const props = defineProps<{
  movement: Transaction | null
  detail: MovementDetail | null
}>()

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ delete: [movement: Transaction]; closed: [] }>()

const movementsStore = useMovementsStore()
const financialStateStore = useFinancialStateStore()
const stockEventsStore = useStockEventsStore()
const editing = ref(false)
const historyOpen = ref(false)
const form = reactive({
  amount: '',
  description: '',
  categoryId: '',
  date: '',
  month: 1 as Month,
  declared: false,
  accountId: '',
  destinationAccountId: '',
  time: '',
  side: 'buy' as InvestmentSide,
  units: '',
  unitPrice: '',
  fee: '',
  currency: '',
})
const datePicker = useTemplateRef<InstanceType<typeof NeonEntryDatePicker>>('datePicker')

const SIDES: ReadonlyArray<{ value: InvestmentSide; label: string }> = [
  { value: 'buy', label: 'Compra' },
  { value: 'sell', label: 'Venta' },
  { value: 'opening', label: 'Apertura' },
]

const TONE: Record<AmountTone, string> = {
  gain: 'text-gain',
  lilac: 'text-lilac',
  text: 'text-text',
}

const locked = computed(() => isProviderGoverned(props.movement))
const isTradeMovement = computed(() => isTrade(props.movement?.type))
const brokerAccounts = computed(() => {
  const accounts = financialStateStore.cashAccounts
  const currentId = props.movement?.accountId
  const current = currentId
    ? financialStateStore.accounts.find((account) => account.id === currentId)
    : undefined
  return current && !accounts.some((account) => account.id === current.id)
    ? [...accounts, current]
    : accounts
})
const investmentAccounts = computed(() => {
  const accounts = financialStateStore.activeInvestmentAccounts
  const currentId = props.movement?.destinationAccountId
  const current = currentId
    ? financialStateStore.investmentAccounts.find((account) => account.id === currentId)
    : undefined
  return current && !accounts.some((account) => account.id === current.id)
    ? [...accounts, current]
    : accounts
})
const money = useOperationMoney(form)
const { base, foreign, rate, shownIn, status: rateStatus, total, breakdown } = money
// The saved currency, not the chosen one: a list that reorders loses the browser's selection.
const currencies = computed(() =>
  currencyCodes([base.value, props.movement ? priceCurrencyOf(props.movement, base.value) : '']),
)
const operationTotalLabel = computed(() =>
  form.side === 'sell'
    ? 'Total de la venta'
    : form.side === 'opening'
      ? 'Apertura (sin importe)'
      : 'Total de la compra',
)
const provenance = computed(() =>
  props.movement
    ? movementProvenanceView(props.movement, {
        currency: financialStateStore.currency || 'EUR',
        occurrences: financialStateStore.state.pendingMovements,
        rules: financialStateStore.state.recurringRules,
        instruments: financialStateStore.state.instruments,
        accountName: (id) =>
          financialStateStore.accounts.find((account) => account.id === id)?.name ?? id,
      })
    : null,
)
const recurringLabel = computed(() =>
  ['Recurrente', provenance.value?.occurrenceStatus].filter(Boolean).join(' · '),
)
const categoryOptions = computed(() => {
  const movement = props.movement
  if (!movement) return []
  const ordered = movementsStore.orderedCategories(movement.type)
  const offered =
    movement.categoryId && !ordered.some((category) => category.id === movement.categoryId)
      ? [
          {
            id: movement.categoryId,
            kind: movement.type,
            name: categoryNameOf(financialStateStore.state.categories, movement.categoryId),
            sortOrder: -1,
          },
          ...ordered,
        ]
      : ordered
  return offered.map(({ id, name }) => ({
    value: id,
    label: name,
    icon: categoryIcon(movement.type, name),
  }))
})

const detailsOpen = ref(false)
// Editing, an operation without category or time is still valid.
const detailsIncomplete = computed(() => !form.accountId || !form.destinationAccountId)

// Every opening starts in reading mode.
watch([open, () => props.movement?.id], () => {
  editing.value = false
  if (open.value && isTradeMovement.value) stockEventsStore.prepareReminder()
})

/** The form a saved movement fills, with the rate its exchange is shown by. */
function formOf(movement: Transaction) {
  // A rate towards another base currency is no use for this one.
  const exchange = movement.movementCurrency === base.value ? movement.exchange : undefined
  return {
    amount: formatDecimalInput(Math.abs(Number(movement.amount) || 0)),
    description: movement.description,
    categoryId: movement.categoryId ?? '',
    date: movement.date,
    month: movement.month,
    declared: Boolean(movement.declared),
    accountId: movement.accountId,
    destinationAccountId: movement.destinationAccountId ?? '',
    time: movement.time ?? '',
    side: movement.side ?? ('buy' as InvestmentSide),
    units: decimalField(movement.units),
    unitPrice: decimalField(movement.unitPrice),
    fee: formatDecimalInput(Number(movement.fee) || 0),
    currency: isTrade(movement.type) ? priceCurrencyOf(movement, base.value) : '',
    exchangeRate: exchange ? decimalField(exchange.rate) : '',
    shownIn: exchange?.shownIn ?? 'base',
  }
}

/** Checked against each other, so an edit of one keeps them all as typed. */
const OPERATION_FIELDS = [
  'accountId',
  'destinationAccountId',
  'side',
  'units',
  'unitPrice',
  'fee',
  'currency',
  'exchangeRate',
  'shownIn',
] as const

/** The form as the edit started: what still matches it was not changed by the person. */
let opened: ReturnType<typeof formOf> | null = null

function startEdit(): void {
  const movement = props.movement
  if (!movement) return
  opened = formOf(movement)
  const { exchangeRate: _rate, shownIn: _shownIn, ...fields } = opened
  Object.assign(form, fields)
  money.load(movement.movementCurrency === base.value ? movement.exchange : undefined)
  detailsOpen.value = false
  setEditing(true)
}

/** The panel turns from one view into the other, with the amount going to its place in it. */
function setEditing(value: boolean): void {
  void swapView(() => (editing.value = value), 'sheet')
}

// A new day carries its own month only when the month was still following it.
function pickDate(date: string): void {
  form.month = nextAccountingMonth(form.date, form.month, date)
  form.date = date
}

const shortfall = ref<UnitShortfall | null>(null)
const { openInvestmentEntry } = useEntrySheet()
const symbol = computed(
  () =>
    props.movement?.symbol ??
    financialStateStore.instruments.find(({ id }) => id === props.movement?.instrumentId)?.symbol ??
    '',
)

function registerOpening({ missing, firstYear, instrumentId }: UnitShortfall): void {
  openInvestmentEntry({
    side: 'opening',
    symbol: symbol.value,
    instrumentId,
    units: missing,
    before: { year: firstYear, month: 1 },
    categoryId: form.categoryId || null,
    accountId: form.accountId,
    destinationAccountId: form.destinationAccountId,
    currency: form.currency,
  })
}

function remove(movement: Transaction): void {
  shortfall.value = movementsStore.shortfallWithout([movement.id])
  if (!shortfall.value) emit('delete', movement)
}

function goAhead(): void {
  if (editing.value) void save(true)
  else if (props.movement) emit('delete', props.movement)
}

// A second press while the first is being saved would write it twice.
const saving = new Set<string>()
async function save(evenIfShort = false): Promise<void> {
  const movement = props.movement
  if (!movement || !opened || saving.has(movement.id)) return
  if (!locked.value && !datePicker.value?.validate()) return
  // A rate the app proposed is no change of the person's: it only fills in for the one that was
  // there, unless another device has saved its own.
  const proposed = money.isRateProposed()
  const edited = keepUntouchedDated(
    {
      ...form,
      exchangeRate: proposed ? opened.exchangeRate : rate.value,
      shownIn: shownIn.value,
    },
    opened,
    formOf(movement),
    [OPERATION_FIELDS],
  )
  if (proposed && edited.exchangeRate === opened.exchangeRate) edited.exchangeRate = rate.value
  const amount = parseMoneyInput(edited.amount)
  const trade = isTradeMovement.value
  const fields = {
    date: locked.value ? movement.date : edited.date,
    month: edited.month,
    accountId: locked.value ? movement.accountId : trade ? edited.accountId : movement.accountId,
    destinationAccountId: locked.value
      ? movement.destinationAccountId
      : trade
        ? edited.destinationAccountId
        : movement.destinationAccountId,
    type: movement.type,
    categoryId: edited.categoryId || null,
    description: edited.description,
    amount: locked.value
      ? String(movement.amount)
      : trade
        ? String(movement.amount)
        : Number.isFinite(amount)
          ? String(amount)
          : '',
    declared: edited.declared,
    ...(trade && !locked.value
      ? {
          time: edited.time,
          operation: {
            side: edited.side,
            units: edited.units,
            unitPrice: edited.unitPrice,
            fee: edited.fee,
            currency: edited.currency,
            exchangeRate: edited.exchangeRate,
            shownIn: edited.shownIn,
          },
        }
      : {}),
  }
  saving.add(movement.id)
  const saved = await movementsStore
    .saveEdit(movement.id, fields, {
      askIfShort: evenIfShort ? undefined : (found) => (shortfall.value = found),
    })
    .finally(() => saving.delete(movement.id))
  // Another movement may be on the panel by now.
  if (props.movement?.id !== movement.id) return
  if (saved) setEditing(false)
  else if (detailsIncomplete.value) detailsOpen.value = true
}

const fieldClass =
  'bg-panel border-ctrl-line text-text outline-accent rounded-field min-h-[46px] w-full min-w-0 border px-group font-bold focus-visible:outline-2 focus-visible:outline-offset-2'
const fieldRow = 'border-line gap-sibling py-item flex justify-between border-t'
const comparisonRow =
  'gap-item grid grid-cols-[minmax(64px,0.8fr)_minmax(0,1fr)_minmax(0,1fr)] items-baseline'
const summaryClass =
  'outline-accent gap-item flex min-h-11 cursor-pointer list-none items-center justify-between rounded-xs text-[14px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden'
const labelClass = 'text-muted grid min-w-0 gap-item text-[13px] font-bold'
</script>

<template>
  <NeonDetailPanel
    v-model:open="open"
    :title="detail?.title ?? ''"
    :kicker="detail?.kicker"
    data-movement-detail
    @closed="emit('closed')"
  >
    <template v-if="detail && movement">
      <div
        v-if="provenance"
        class="gap-item flex flex-wrap items-center"
        aria-label="Procedencia"
        data-movement-provenance
      >
        <button
          v-if="provenance.recurring && provenance.ruleId"
          type="button"
          class="bg-panel2 text-soft outline-accent rounded-pill text-meta px-sibling pointer-coarse:after:-inset-item relative inline-flex min-h-7 items-center font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2 pointer-coarse:after:absolute pointer-coarse:after:content-['']"
          data-provenance-badge="recurring"
          @click="historyOpen = true"
        >
          {{ recurringLabel }}
        </button>
        <span
          v-else-if="provenance.recurring"
          class="bg-panel2 text-soft rounded-pill text-meta px-sibling inline-flex min-h-7 items-center font-extrabold"
          data-provenance-badge="recurring"
          >{{ recurringLabel }}</span
        >
        <span
          v-if="provenance.providerName"
          class="bg-panel2 text-soft rounded-pill text-meta px-sibling inline-flex min-h-7 items-center font-extrabold"
          data-provenance-badge="provider"
          >{{ provenance.providerName }}</span
        >
      </div>

      <form
        v-if="editing"
        id="neon-movement-edit"
        class="gap-group grid"
        novalidate
        @submit.prevent="save()"
      >
        <template v-if="locked">
          <p class="text-muted text-note" data-movement-locked-fields>
            {{ provenance?.providerName ?? 'La integración' }} fija el importe, la fecha y la
            operación.
          </p>
          <dl class="text-note gap-x-sibling gap-y-bond grid grid-cols-[auto_1fr]">
            <dt class="text-muted">Importe</dt>
            <dd class="font-display font-semibold tabular-nums" data-swap-figure>
              {{ detail.amount }}
            </dd>
            <dt class="text-muted">Fecha</dt>
            <dd class="font-bold">{{ formatLongDate(movement.date) }}</dd>
          </dl>
        </template>
        <template v-else-if="isTradeMovement">
          <div class="gap-item grid">
            <span id="neon-movement-side" class="text-muted text-[13px] font-bold">Operación</span>
            <NeonTonalRadios
              v-model="form.side"
              :options="SIDES"
              class="p-bond"
              aria-labelledby="neon-movement-side"
            />
          </div>
          <label :class="labelClass">
            Moneda
            <select v-model="form.currency" name="currency" :class="fieldClass">
              <option v-for="code in currencies" :key="code">{{ code }}</option>
            </select>
          </label>
          <div class="gap-item grid grid-cols-3">
            <label :class="labelClass">
              Títulos
              <input
                v-model="form.units"
                name="units"
                inputmode="decimal"
                :class="[fieldClass, 'font-display text-end tabular-nums']"
              />
            </label>
            <label :class="labelClass">
              Precio
              <input
                v-model="form.unitPrice"
                name="unitPrice"
                inputmode="decimal"
                :class="[fieldClass, 'font-display text-end tabular-nums']"
              />
            </label>
            <label :class="labelClass">
              Comisión
              <input
                v-model="form.fee"
                name="fee"
                inputmode="decimal"
                :class="[fieldClass, 'font-display text-end tabular-nums']"
              />
            </label>
          </div>
          <NeonOperationExchange
            v-if="foreign"
            v-model:rate="rate"
            v-model:shown-in="shownIn"
            :currency="form.currency"
            :base="base"
            :status="rateStatus"
            :field-class="fieldClass"
            :label-class="labelClass"
          />
          <div
            class="bg-bg rounded-field gap-x-sibling p-sibling flex flex-wrap items-center justify-between"
          >
            <span class="text-muted min-w-0 text-[13px] font-bold">
              {{ operationTotalLabel }}
            </span>
            <output
              class="font-display shrink-0 text-[24px] leading-tight font-bold tracking-tight tabular-nums"
              aria-live="polite"
              data-investment-edit-total
              data-swap-figure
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
            :broker-name="brokerAccounts.find(({ id }) => id === form.accountId)?.name"
            :investment-account-name="
              investmentAccounts.find(({ id }) => id === form.destinationAccountId)?.name
            "
            :category-name="
              categoryOptions.find(({ value }) => value === form.categoryId)?.label ??
              'Sin categoría'
            "
            :incomplete="detailsIncomplete"
          >
            <div class="gap-sibling grid grid-cols-[repeat(2,minmax(0,1fr))]">
              <label :class="labelClass">
                Cuenta
                <select v-model="form.accountId" name="accountId" :class="fieldClass">
                  <option v-for="account in brokerAccounts" :key="account.id" :value="account.id">
                    {{ account.name }}
                  </option>
                </select>
              </label>
              <label :class="labelClass">
                Cuenta de inversión
                <select
                  v-model="form.destinationAccountId"
                  name="destinationAccountId"
                  :class="fieldClass"
                >
                  <option
                    v-for="account in investmentAccounts"
                    :key="account.id"
                    :value="account.id"
                  >
                    {{ account.name }}
                  </option>
                </select>
              </label>
            </div>
            <NeonEntryPicker
              v-model="form.categoryId"
              label="Categoría"
              field
              searchable
              :icon="categoryIcon(movement.type, '')"
              :text="form.categoryId ? undefined : 'Sin categoría'"
              :options="categoryOptions"
            />
            <label :class="labelClass">
              Hora
              <input
                v-model="form.time"
                name="time"
                type="time"
                :class="[fieldClass, 'tabular-nums']"
              />
            </label>
          </NeonOperationDetails>
          <NeonEntryDatePicker
            ref="datePicker"
            v-model:accounting-month="form.month"
            :model-value="form.date"
            @update:model-value="pickDate"
          />
        </template>
        <label v-else :class="labelClass">
          Importe
          <input
            v-model="form.amount"
            name="amount"
            data-swap-figure
            inputmode="decimal"
            :class="[fieldClass, 'font-display text-[18px] tabular-nums']"
          />
        </label>
        <label :class="labelClass">
          Descripción
          <input
            v-model="form.description"
            name="description"
            maxlength="140"
            :class="[fieldClass, 'text-[16px]']"
          />
        </label>
        <NeonEntryPicker
          v-if="locked || !isTradeMovement"
          v-model="form.categoryId"
          label="Categoría"
          field
          searchable
          :icon="categoryIcon(movement.type, '')"
          :text="form.categoryId ? undefined : 'Sin categoría'"
          :options="categoryOptions"
        />
        <div class="gap-sibling flex min-h-11 items-center justify-between">
          <span class="text-[15px] font-bold">Declarado</span>
          <NeonSwitch v-model="form.declared" label="Declarado" />
        </div>
        <NeonEntryDatePicker
          v-if="!locked && !isTradeMovement"
          ref="datePicker"
          v-model:accounting-month="form.month"
          :model-value="form.date"
          @update:model-value="pickDate"
        />
        <label v-else-if="locked" :class="labelClass">
          Cuenta en el mes
          <select v-model="form.month" name="month" :class="fieldClass">
            <option
              v-for="option in accountingMonthOptions(form.date)"
              :key="option.value"
              :value="option.value"
            >
              {{ option.label }}
            </option>
          </select>
        </label>
      </form>

      <template v-else>
        <p
          class="font-display text-[22px] font-semibold tracking-[-0.02em] tabular-nums"
          :class="TONE[detail.tone]"
          data-detail-amount
          data-swap-figure
        >
          {{ detail.amount }}
        </p>
        <dl class="grid text-[14px]">
          <div v-for="field in detail.fields" :key="field.label" :class="fieldRow">
            <dt class="text-muted">{{ field.label }}</dt>
            <dd class="text-end font-bold">{{ field.value }}</dd>
          </div>
        </dl>
        <NeonDisclosure
          v-if="detail.more.length"
          :key="movement.id"
          label="Más datos"
          class="border-line border-t"
        >
          <dl class="grid text-[14px]">
            <div v-for="field in detail.more" :key="field.label" :class="fieldRow">
              <dt class="text-muted">{{ field.label }}</dt>
              <dd class="text-end font-bold">{{ field.value }}</dd>
            </div>
          </dl>
        </NeonDisclosure>
        <div v-if="detail.budget" class="border-line gap-item pbs-item grid border-t">
          <div class="gap-sibling flex items-baseline justify-between text-[14px]">
            <span class="font-extrabold">{{ detail.budget.title }}</span>
            <span class="text-soft whitespace-nowrap">
              <span class="font-display font-semibold tabular-nums">{{ detail.budget.spent }}</span>
              de
              <span class="font-display font-semibold tabular-nums">{{
                detail.budget.planned
              }}</span>
            </span>
          </div>
          <div class="bg-line rounded-pill h-1.5 overflow-hidden" aria-hidden="true">
            <span
              class="rounded-pill block h-full"
              :class="detail.budget.over ? 'bg-loss' : 'bg-neutral-bar'"
              :style="{ width: `${detail.budget.width}%` }"
            ></span>
          </div>
        </div>
        <div v-if="detail.same.length" class="border-line gap-bond pbs-item grid border-t">
          <h3 class="mbe-bond text-[14px] font-extrabold">{{ detail.sameTitle }}</h3>
          <div
            v-for="item in detail.same"
            :key="item.label + item.value"
            class="text-soft gap-sibling py-bond flex justify-between text-[14px] tabular-nums"
          >
            <span>{{ item.label }}</span>
            <span class="font-display font-semibold whitespace-nowrap">{{ item.value }}</span>
          </div>
        </div>

        <details
          v-if="provenance?.links.length || provenance?.comparison.length"
          :key="movement.id"
          :open="provenance.deviates"
          class="group border-line pbs-item border-t"
          data-provenance-details
        >
          <summary :class="summaryClass">
            {{
              provenance.providerName ? `Datos de ${provenance.providerName}` : 'Plan y ejecución'
            }}
            <svg
              class="text-muted size-4 shrink-0 group-open:rotate-180 motion-safe:transition-transform motion-safe:duration-160"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </summary>
          <div class="gap-group pbs-item grid text-[13px]">
            <dl v-if="provenance.comparison.length" class="gap-bond grid">
              <div :class="comparisonRow" class="text-muted font-extrabold" aria-hidden="true">
                <span />
                <span>Plan</span>
                <span class="text-end">Real</span>
              </div>
              <div
                v-for="row in provenance.comparison"
                :key="row.label"
                :class="comparisonRow"
                :data-comparison-row="row.label"
              >
                <dt class="text-muted font-bold">{{ row.label }}</dt>
                <dd class="text-soft tabular-nums">{{ row.planned }}</dd>
                <dd class="text-text text-end font-bold tabular-nums">{{ row.executed }}</dd>
              </div>
            </dl>
            <dl class="gap-x-sibling gap-y-bond grid grid-cols-[auto_1fr]">
              <template v-for="link in provenance.links" :key="link.label">
                <dt class="text-muted">{{ link.label }}</dt>
                <dd class="text-end font-bold wrap-anywhere">{{ link.value }}</dd>
              </template>
            </dl>
          </div>
        </details>
      </template>
    </template>

    <template v-if="movement" #footer>
      <template v-if="editing">
        <NeonButton @click="setEditing(false)">Descartar</NeonButton>
        <NeonButton variant="primary" type="submit" form="neon-movement-edit">Guardar</NeonButton>
      </template>
      <template v-else>
        <NeonButton v-if="!locked" danger class="me-auto" @click="remove(movement)"
          >Eliminar</NeonButton
        >
        <NeonButton @click="startEdit">Editar</NeonButton>
      </template>
    </template>
  </NeonDetailPanel>

  <NeonShortfallDialog
    v-model="shortfall"
    :title="editing ? '¿Guardar los cambios?' : '¿Eliminar el movimiento?'"
    :confirm-label="editing ? 'Guardar igualmente' : 'Eliminar igualmente'"
    :symbol="symbol"
    :offer-opening="editing"
    @confirm="goAhead"
    @opening="registerOpening"
  />

  <NeonRuleHistoryPanel
    v-if="provenance?.ruleId"
    v-model:open="historyOpen"
    :rule-id="provenance.ruleId"
  />
</template>
