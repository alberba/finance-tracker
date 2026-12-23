<script setup lang="ts">
import { computed, reactive, ref, useTemplateRef, watch } from 'vue'

import type { Month } from '../../../lib/month'
import { formatLongDate, formatStamp } from '../../../lib/format'
import { formatDecimalInput, parseDecimal } from '../../../lib/number'
import { currencyCodes } from '../../../lib/currencies'
import { categoryNameOf } from '../../../lib/categories'
import { isTrade } from '../../../domain/transactions/movement-types'
import { priceCurrencyOf } from '../../../domain/investment/operation-exchange'
import { isProviderGoverned } from '../../../domain/transactions/provenance'
import type { InvestmentSide, Transaction } from '../../../scripts/types'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useMovementsStore } from '../../../stores/movements'
import { MONTH_OPTIONS, nextAccountingMonth } from '../../entry/entry-types'
import NeonEntryDatePicker from '../../entry/NeonEntryDatePicker.vue'
import NeonOperationExchange from '../../entry/NeonOperationExchange.vue'
import { decimalField, useOperationMoney } from '../../entry/use-operation-money'
import NeonButton from '../../ui/NeonButton.vue'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'
import NeonSwitch from '../../ui/NeonSwitch.vue'
import NeonRuleHistoryPanel from '../settings/NeonRuleHistoryPanel.vue'
import type { AmountTone, MovementDetail } from './registry-view-model'
import { movementProvenanceView } from './registry-view-model'

// The detail of one movement in the shared detail panel: its data, how its
// category stands against the budget and the latest movements with the same
// description (artboard «Movimientos», open row). Provider-governed movements
// keep their financial fields under the provider's control, while local
// metadata (description, category, declared, accounting month) remains
// editable (#664). The recurring provenance links to its occurrence and rule
// and compares planned against executed values.
const props = defineProps<{
  movement: Transaction | null
  detail: MovementDetail | null
}>()

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ delete: [movement: Transaction] }>()

const movementsStore = useMovementsStore()
const financialStateStore = useFinancialStateStore()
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
      })
    : null,
)
const categories = computed(() => {
  const movement = props.movement
  if (!movement) return []
  const ordered = movementsStore.orderedCategories(movement.type)
  return movement.categoryId && !ordered.some((category) => category.id === movement.categoryId)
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
})

// Every opening starts in reading mode.
watch([open, () => props.movement?.id], () => {
  editing.value = false
})

function startEdit(): void {
  const movement = props.movement
  if (!movement) return
  form.amount = formatDecimalInput(Math.abs(Number(movement.amount) || 0))
  form.description = movement.description
  form.categoryId = movement.categoryId ?? ''
  form.date = movement.date
  form.month = movement.month
  form.declared = Boolean(movement.declared)
  form.accountId = movement.accountId
  form.destinationAccountId = movement.destinationAccountId ?? ''
  form.time = movement.time ?? ''
  form.side = movement.side ?? 'buy'
  form.units = decimalField(movement.units)
  form.unitPrice = decimalField(movement.unitPrice)
  form.fee = formatDecimalInput(Number(movement.fee) || 0)
  form.currency = isTrade(movement.type) ? priceCurrencyOf(movement, base.value) : ''
  // A rate towards another base currency is no use for this one.
  money.load(movement.movementCurrency === base.value ? movement.exchange : undefined)
  editing.value = true
}

// A new day carries its own month only when the month was still following it.
function pickDate(date: string): void {
  form.month = nextAccountingMonth(form.date, form.month, date)
  form.date = date
}

function save(): void {
  const movement = props.movement
  if (!movement) return
  if (!locked.value && !datePicker.value?.validate()) return
  const amount = parseDecimal(form.amount)
  const trade = isTradeMovement.value
  const saved = movementsStore.saveEdit(movement.id, {
    date: locked.value ? movement.date : form.date,
    month: form.month,
    accountId: locked.value ? movement.accountId : trade ? form.accountId : movement.accountId,
    destinationAccountId: locked.value
      ? movement.destinationAccountId
      : trade
        ? form.destinationAccountId
        : movement.destinationAccountId,
    type: movement.type,
    categoryId: form.categoryId || null,
    description: form.description,
    amount: locked.value
      ? String(movement.amount)
      : trade
        ? String(movement.amount)
        : Number.isFinite(amount)
          ? String(amount)
          : '',
    declared: form.declared,
    ...(trade && !locked.value
      ? {
          time: form.time,
          operation: {
            side: form.side,
            units: form.units,
            unitPrice: form.unitPrice,
            fee: form.fee,
            ...money.exchangeInput(),
          },
        }
      : {}),
  })
  if (saved) editing.value = false
}

const fieldClass =
  'bg-panel border-ctrl-line text-text outline-accent rounded-field min-h-[46px] w-full min-w-0 border px-3.5 font-bold focus-visible:outline-2 focus-visible:outline-offset-2'
const labelClass = 'text-muted grid min-w-0 gap-1.5 text-[13px] font-bold'
</script>

<template>
  <NeonDetailPanel
    v-model:open="open"
    :title="detail?.title ?? ''"
    :kicker="detail?.kicker"
    data-movement-detail
  >
    <template v-if="detail && movement">
      <div
        v-if="provenance"
        class="flex flex-wrap items-center gap-2"
        aria-label="Procedencia"
        data-movement-provenance
      >
        <button
          v-if="provenance.recurring && provenance.ruleId"
          type="button"
          class="bg-panel2 text-soft outline-accent rounded-pill text-meta relative inline-flex min-h-7 items-center px-2.5 font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2 pointer-coarse:after:absolute pointer-coarse:after:-inset-2 pointer-coarse:after:content-['']"
          data-provenance-badge="recurring"
          @click="historyOpen = true"
        >
          Recurrente
        </button>
        <span
          v-else-if="provenance.recurring"
          class="bg-panel2 text-soft rounded-pill text-meta inline-flex min-h-7 items-center px-2.5 font-extrabold"
          data-provenance-badge="recurring"
          >Recurrente</span
        >
        <span
          v-if="provenance.providerName"
          class="bg-panel2 text-soft rounded-pill text-meta inline-flex min-h-7 items-center px-2.5 font-extrabold"
          data-provenance-badge="provider"
          >{{ provenance.providerName }}</span
        >
      </div>

      <form
        v-if="editing"
        id="neon-movement-edit"
        class="grid gap-[18px]"
        novalidate
        @submit.prevent="save"
      >
        <template v-if="locked">
          <p class="text-muted text-note" data-movement-locked-fields>
            Importe, fecha y operación los gobierna
            {{ provenance?.providerName ?? 'la integración' }}. Puedes editar la descripción, la
            categoría, si está declarado y el mes contable.
          </p>
          <dl class="text-note grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt class="text-muted">Importe</dt>
            <dd class="font-display font-semibold tabular-nums">{{ detail.amount }}</dd>
            <dt class="text-muted">Fecha</dt>
            <dd class="font-bold">{{ formatLongDate(movement.date) }}</dd>
          </dl>
        </template>
        <template v-else-if="isTradeMovement">
          <div class="grid gap-2">
            <span id="neon-movement-side" class="text-muted text-[13px] font-bold">Operación</span>
            <div
              class="bg-bg rounded-field flex gap-1 p-1"
              role="radiogroup"
              aria-labelledby="neon-movement-side"
            >
              <button
                v-for="option in SIDES"
                :key="option.value"
                type="button"
                role="radio"
                :aria-checked="form.side === option.value"
                class="outline-accent min-h-11 flex-1 rounded-lg px-2 text-[14px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-colors motion-safe:duration-160"
                :class="form.side === option.value ? 'bg-accent/12 text-text' : 'text-soft'"
                @click="form.side = option.value"
              >
                {{ option.label }}
              </button>
            </div>
          </div>
          <label :class="labelClass">
            Moneda
            <select v-model="form.currency" name="currency" :class="fieldClass">
              <option v-for="code in currencies" :key="code">{{ code }}</option>
            </select>
          </label>
          <div class="grid grid-cols-3 gap-2">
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
            class="bg-bg rounded-field flex flex-wrap items-center justify-between gap-x-3 px-3 py-2.5"
          >
            <span class="text-muted min-w-0 text-[13px] font-bold">
              {{ operationTotalLabel }}
            </span>
            <output
              class="font-display shrink-0 text-[24px] leading-tight font-bold tracking-tight tabular-nums"
              aria-live="polite"
              data-investment-edit-total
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
          <div class="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3">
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
                <option v-for="account in investmentAccounts" :key="account.id" :value="account.id">
                  {{ account.name }}
                </option>
              </select>
            </label>
          </div>
          <NeonEntryDatePicker
            ref="datePicker"
            v-model:accounting-month="form.month"
            :months="MONTH_OPTIONS"
            :model-value="form.date"
            @update:model-value="pickDate"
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
        </template>
        <label v-else :class="labelClass">
          Importe
          <input
            v-model="form.amount"
            name="amount"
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
        <div class="grid gap-2">
          <span id="neon-movement-category" class="text-muted text-[13px] font-bold"
            >Categoría</span
          >
          <div class="flex flex-wrap gap-2" role="group" aria-labelledby="neon-movement-category">
            <button
              v-for="category in categories"
              :key="category.id"
              type="button"
              :aria-pressed="form.categoryId === category.id"
              class="outline-accent rounded-pill min-h-[38px] border px-3.5 text-[13px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2 pointer-coarse:min-h-11"
              :class="
                form.categoryId === category.id
                  ? 'bg-sel-bg border-sel-border text-sel-text'
                  : 'border-ctrl-line text-soft'
              "
              @click="form.categoryId = category.id"
            >
              {{ category.name }}
            </button>
          </div>
        </div>
        <div class="flex min-h-11 items-center justify-between gap-3">
          <span class="text-[15px] font-bold">Declarado</span>
          <NeonSwitch v-model="form.declared" label="Declarado" />
        </div>
        <NeonEntryDatePicker
          v-if="!locked && !isTradeMovement"
          ref="datePicker"
          v-model:accounting-month="form.month"
          :months="MONTH_OPTIONS"
          :model-value="form.date"
          @update:model-value="pickDate"
        />
        <label v-else-if="locked" :class="labelClass">
          Cuenta en el mes
          <select v-model="form.month" name="month" :class="fieldClass">
            <option v-for="option in MONTH_OPTIONS" :key="option.value" :value="option.value">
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
        >
          {{ detail.amount }}
        </p>
        <dl class="grid text-[14px]">
          <div
            v-for="field in detail.fields"
            :key="field.label"
            class="border-line flex justify-between gap-3 border-t py-[9px]"
          >
            <dt class="text-muted">{{ field.label }}</dt>
            <dd class="text-end font-bold">{{ field.value }}</dd>
          </div>
        </dl>
        <p class="text-muted text-note" data-movement-declared>
          Declarado: <span class="text-soft font-bold">{{ movement.declared ? 'Sí' : 'No' }}</span>
        </p>
        <div v-if="detail.budget" class="border-line grid gap-2 border-t pbs-[9px]">
          <div class="flex items-baseline justify-between gap-3 text-[14px]">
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
        <div v-if="detail.same.length" class="border-line grid gap-0.5 border-t pbs-[9px]">
          <h3 class="mbe-1 text-[14px] font-extrabold">{{ detail.sameTitle }}</h3>
          <div
            v-for="item in detail.same"
            :key="item.label + item.value"
            class="text-soft flex justify-between gap-3 py-[3px] text-[14px] tabular-nums"
          >
            <span>{{ item.label }}</span>
            <span class="font-display font-semibold whitespace-nowrap">{{ item.value }}</span>
          </div>
        </div>

        <section
          v-if="provenance?.recurring"
          class="border-line grid gap-2 border-t pbs-3"
          aria-label="Recurrente"
          data-movement-recurring
        >
          <div class="flex flex-wrap items-baseline justify-between gap-2">
            <h3 class="text-[15px] font-extrabold">Recurrente</h3>
            <span class="text-muted text-note" data-occurrence-rule>{{
              provenance.ruleName ?? 'Regla recurrente'
            }}</span>
          </div>
          <p v-if="provenance.occurrenceDate" class="text-soft text-note">
            Ocurrencia del {{ formatLongDate(provenance.occurrenceDate) }} ·
            <span class="font-bold" data-occurrence-status>{{ provenance.occurrenceStatus }}</span>
          </p>
          <NeonButton
            v-if="provenance.ruleId"
            class="justify-self-start"
            data-movement-rule-history
            @click="historyOpen = true"
          >
            Ver ocurrencia y regla
          </NeonButton>
        </section>

        <section
          v-if="provenance?.comparison.length"
          class="border-line grid gap-2 border-t pbs-3"
          aria-label="Planificado y ejecutado"
          data-provenance-comparison
        >
          <h3 class="text-[15px] font-extrabold">Planificado y ejecutado</h3>
          <dl class="grid gap-1 text-[13px]">
            <div
              v-for="row in provenance.comparison"
              :key="row.label"
              class="grid grid-cols-[minmax(64px,0.8fr)_minmax(0,1fr)_minmax(0,1fr)] items-baseline gap-2"
              :data-comparison-row="row.label"
            >
              <dt class="text-muted font-bold">{{ row.label }}</dt>
              <dd class="text-soft tabular-nums">{{ row.planned }}</dd>
              <dd class="text-text text-end font-bold tabular-nums">{{ row.executed }}</dd>
            </div>
            <div
              class="text-muted grid grid-cols-[minmax(64px,0.8fr)_minmax(0,1fr)_minmax(0,1fr)] gap-2 text-[11px] font-extrabold uppercase"
              aria-hidden="true"
            >
              <span />
              <span>Plan</span>
              <span class="text-end">Real</span>
            </div>
          </dl>
        </section>

        <section
          v-if="provenance?.remote"
          class="border-line grid gap-2 border-t pbs-3"
          aria-label="Operación remota"
          data-remote-operation
        >
          <h3 class="text-[15px] font-extrabold">Operación remota</h3>
          <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px]">
            <dt class="text-muted">Proveedor</dt>
            <dd class="text-end font-bold">{{ provenance.providerName }}</dd>
            <template v-if="provenance.remote.externalId">
              <dt class="text-muted">Identificador</dt>
              <dd class="text-end font-mono break-all">{{ provenance.remote.externalId }}</dd>
            </template>
            <template v-if="provenance.remote.side">
              <dt class="text-muted">Lado</dt>
              <dd class="text-end font-bold">{{ provenance.remote.side }}</dd>
            </template>
            <dt class="text-muted">Títulos</dt>
            <dd class="font-display text-end font-semibold tabular-nums">
              {{ provenance.remote.units }}
            </dd>
            <dt class="text-muted">Precio unitario</dt>
            <dd class="font-display text-end font-semibold tabular-nums">
              {{ provenance.remote.unitPrice }}
            </dd>
            <dt class="text-muted">Comisión</dt>
            <dd class="font-display text-end font-semibold tabular-nums">
              {{ provenance.remote.fee }}
            </dd>
            <dt class="text-muted">Total</dt>
            <dd class="font-display text-end font-semibold tabular-nums">
              {{ provenance.remote.total }}
            </dd>
            <template v-if="provenance.remote.reason">
              <dt class="text-muted">Vínculo</dt>
              <dd class="text-end font-bold">{{ provenance.remote.reason }}</dd>
            </template>
            <template v-if="provenance.remote.linkedAt">
              <dt class="text-muted">Vinculado</dt>
              <dd class="text-end font-bold">{{ formatStamp(provenance.remote.linkedAt) }}</dd>
            </template>
          </dl>
        </section>

        <p v-if="locked" class="text-muted text-[14px]" data-movement-locked-hint>
          Los campos financieros los gobierna
          {{ provenance?.providerName ?? 'la integración' }}; descripción, categoría, declarado y
          mes siguen editables.
        </p>
      </template>
    </template>

    <template v-if="movement" #footer>
      <template v-if="editing">
        <NeonButton @click="editing = false">Descartar</NeonButton>
        <NeonButton variant="primary" type="submit" form="neon-movement-edit">Guardar</NeonButton>
      </template>
      <template v-else>
        <NeonButton v-if="!locked" danger class="me-auto" @click="emit('delete', movement)"
          >Eliminar</NeonButton
        >
        <NeonButton @click="startEdit">Editar</NeonButton>
      </template>
    </template>
  </NeonDetailPanel>

  <NeonRuleHistoryPanel
    v-if="provenance?.ruleId"
    v-model:open="historyOpen"
    :rule-id="provenance.ruleId"
  />
</template>
