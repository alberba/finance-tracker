<script setup lang="ts">
import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { computed, reactive, ref, watch } from 'vue'

import { instrumentOptions } from '../../../domain/investment/instrument-labels'
import { latestFirst } from '../../../domain/transactions/order'
import { hasCashDestination, isTrade } from '../../../domain/transactions/movement-types'
import type { RecurringFrequency } from '../../../scripts/types'
import { todayISO } from '../../../scripts/utils'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useMovementsStore } from '../../../stores/movements'
import { useRecurringStore } from '../../../stores/recurring'
import NeonButton from '../../ui/NeonButton.vue'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'
import { useFormDraft } from './form-draft'
import { parseAmount } from './view-model'

// «Nueva regla»: the income, expense or saving that repeats, and every date it
// falls due becomes a pending movement in Movimientos. An investment is a
// purchase by amount: its units are typed when it is confirmed.
type RuleType = 'income' | 'expense' | 'saving' | 'investment'

const open = defineModel<boolean>('open', { required: true })

const financialStateStore = useFinancialStateStore()
const movementsStore = useMovementsStore()
const recurringStore = useRecurringStore()

const FORM_ID = 'neon-rule-form'
const TYPES: ReadonlyArray<{ value: RuleType; label: string }> = [
  { value: 'income', label: 'Ingreso' },
  { value: 'expense', label: 'Gasto' },
  { value: 'saving', label: 'Ahorro' },
  { value: 'investment', label: 'Inversión' },
]
const FREQUENCIES: ReadonlyArray<{ value: RecurringFrequency; label: string }> = [
  { value: 'daily', label: 'Diaria' },
  { value: 'weekly', label: 'Semanal' },
  { value: 'monthly', label: 'Mensual' },
  { value: 'monthEnd', label: 'Fin de mes' },
  { value: 'yearly', label: 'Anual' },
]

const form = reactive({
  type: 'expense' as RuleType,
  description: '',
  categoryId: '',
  accountId: '',
  destinationAccountId: '',
  instrumentId: '',
  amount: '',
  frequency: 'monthly' as RecurringFrequency,
  interval: '1',
  startDate: '',
})

const accounts = computed(() => financialStateStore.cashAccounts)
const categories = computed(() => movementsStore.orderedCategories(form.type))
const isPurchase = computed(() => isTrade(form.type))
// A saving never lands in the account it leaves.
const destinations = computed(() =>
  isPurchase.value
    ? financialStateStore.activeInvestmentAccounts
    : accounts.value.filter((a) => a.id !== form.accountId),
)
const needsDestination = computed(() => hasCashDestination(form.type) || isPurchase.value)
const instruments = computed(() => instrumentOptions(financialStateStore.state.instruments))

function settle(): void {
  // A rule on an account that no longer exists would be refused after closing the panel.
  if (!accounts.value.some((account) => account.id === form.accountId)) form.accountId = ''
  if (!categories.value.some((category) => category.id === form.categoryId)) {
    form.categoryId = categories.value[0]?.id ?? ''
  }
  if (
    needsDestination.value &&
    !destinations.value.some((a) => a.id === form.destinationAccountId)
  ) {
    form.destinationAccountId = destinations.value[0]?.id ?? ''
  }
  if (isPurchase.value && !instruments.value.some(({ value }) => value === form.instrumentId)) {
    form.instrumentId = instruments.value[0]?.value ?? ''
    followLastPurchase()
  }
}

/** A plan goes where the last purchase of its instrument went, unless the person says otherwise. */
function followLastPurchase(): void {
  const last = latestFirst(financialStateStore.transactions).find(
    (tx) => tx.instrumentId === form.instrumentId && tx.side === 'buy',
  )
  if (!last) return
  if (accounts.value.some(({ id }) => id === last.accountId)) form.accountId = last.accountId
  if (destinations.value.some(({ id }) => id === last.destinationAccountId)) {
    form.destinationAccountId = last.destinationAccountId ?? ''
  }
  if (categories.value.some(({ id }) => id === last.categoryId)) {
    form.categoryId = last.categoryId ?? ''
  }
}
// The lists also change with the panel open: another tab adds a category, or
// this one when the rule could not be saved after its new category.
watch([() => form.type, () => form.accountId, categories, destinations, instruments], settle)

const draft = useFormDraft(() => (open.value ? form : null))
const { recovered } = draft

watch(
  open,
  (isOpen) => {
    if (!isOpen) return
    const fresh: typeof form = {
      type: 'expense',
      description: '',
      categoryId: '',
      accountId: accounts.value[0]?.id ?? '',
      destinationAccountId: '',
      instrumentId: '',
      amount: '',
      frequency: 'monthly',
      interval: '1',
      startDate: todayISO(),
    }
    Object.assign(form, draft.open('rule', fresh))
    settle()
  },
  { immediate: true },
)

const amount = computed(() => financialStateStore.roundAmount(parseAmount(form.amount) ?? 0))
const interval = computed(() => Math.max(1, Math.floor(Number(form.interval)) || 1))
const valid = computed(
  () =>
    Boolean(form.description.trim() && form.accountId && form.startDate) &&
    Boolean(form.categoryId || !categories.value.length) &&
    amount.value > 0 &&
    (!needsDestination.value || Boolean(form.destinationAccountId)) &&
    (!isPurchase.value || Boolean(form.instrumentId)),
)

const { currencySymbol } = useMoneyFormatter()
const saving = ref(false)

async function save(): Promise<void> {
  if (!valid.value || saving.value) return
  saving.value = true
  const created = await recurringStore.addRule({
    type: form.type,
    accountId: form.accountId,
    destinationAccountId: needsDestination.value ? form.destinationAccountId : undefined,
    categoryId: form.categoryId || null,
    newCategoryName: form.categoryId ? undefined : form.description,
    description: form.description.trim(),
    amount: amount.value,
    ...(isPurchase.value ? { instrumentId: form.instrumentId, side: 'buy' as const } : {}),
    frequency: form.frequency,
    interval: interval.value,
    startDate: form.startDate,
  })
  saving.value = false
  if (created) open.value = false
}

const fieldClass =
  'min-w-0 bg-panel border-ctrl-line text-text outline-accent rounded-field min-h-[46px] w-full border px-group text-[16px] font-bold focus-visible:outline-2 focus-visible:outline-offset-2'
const labelClass = 'text-muted grid min-w-0 gap-item text-[13px] font-bold'
</script>

<template>
  <NeonDetailPanel
    v-model:open="open"
    title="Nueva regla"
    kicker="Regla recurrente"
    :typed="recovered"
  >
    <form
      :id="FORM_ID"
      class="gap-group frame:gap-card grid grid-cols-[minmax(0,1fr)]"
      autocomplete="off"
      @submit.prevent="save"
    >
      <div
        class="rounded-pill bg-panel2 gap-bond p-bond flex"
        role="group"
        aria-label="Tipo de regla"
        data-form-kind
      >
        <button
          v-for="type in TYPES"
          :key="type.value"
          type="button"
          :aria-pressed="form.type === type.value"
          class="rounded-pill outline-accent px-item min-h-9 flex-1 text-[14px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2"
          :class="form.type === type.value ? 'bg-sel-bg text-sel-text' : 'text-soft'"
          @click="form.type = type.value"
        >
          {{ type.label }}
        </button>
      </div>

      <label :class="labelClass">
        Descripción
        <input
          v-model="form.description"
          name="description"
          :placeholder="isPurchase ? 'Plan mensual' : 'Alquiler'"
          :class="fieldClass"
        />
      </label>

      <label v-if="isPurchase" :class="labelClass">
        Qué compras
        <select
          v-model="form.instrumentId"
          name="instrumentId"
          :class="fieldClass"
          @change="followLastPurchase"
        >
          <option v-if="!instruments.length" value="">
            Añade antes un instrumento en Inversiones
          </option>
          <option
            v-for="instrument in instruments"
            :key="instrument.value"
            :value="instrument.value"
          >
            {{ instrument.label }}
          </option>
        </select>
      </label>

      <label
        class="text-muted gap-item grid min-w-0 grid-cols-[minmax(0,1fr)] text-[13px] font-bold"
      >
        Importe
        <span class="border-ctrl-line gap-item flex items-baseline border-b-2">
          <input
            v-model="form.amount"
            name="amount"
            inputmode="decimal"
            placeholder="0,00"
            class="font-display text-text placeholder:text-faint py-bond min-w-0 flex-1 bg-transparent text-[32px] font-bold tracking-[-0.02em] outline-none"
          />
          <span class="font-display text-muted text-[20px] font-bold" aria-hidden="true">{{
            currencySymbol
          }}</span>
        </span>
      </label>

      <label :class="labelClass">
        Categoría
        <select v-model="form.categoryId" name="category" :class="fieldClass">
          <option v-if="!categories.length" value="">
            {{
              form.description.trim()
                ? `Una nueva: «${form.description.trim()}»`
                : 'Una nueva, con el nombre de la regla'
            }}
          </option>
          <option v-for="category in categories" :key="category.id" :value="category.id">
            {{ category.name }}
          </option>
        </select>
      </label>

      <label :class="labelClass">
        {{ needsDestination ? 'Cuenta origen' : 'Cuenta' }}
        <select v-model="form.accountId" name="accountId" :class="fieldClass">
          <option v-for="account in accounts" :key="account.id" :value="account.id">
            {{ account.name }}
          </option>
        </select>
      </label>

      <label v-if="needsDestination" :class="labelClass">
        {{ isPurchase ? 'Cuenta de inversión' : 'Cuenta destino' }}
        <select v-model="form.destinationAccountId" name="destinationAccountId" :class="fieldClass">
          <option v-if="!destinations.length" value="">
            {{
              isPurchase ? 'Necesitas una cuenta de inversión' : 'Necesitas otra cuenta de efectivo'
            }}
          </option>
          <option v-for="account in destinations" :key="account.id" :value="account.id">
            {{ account.name }}
          </option>
        </select>
      </label>

      <div class="gap-group grid grid-cols-2">
        <label :class="labelClass">
          Frecuencia
          <select v-model="form.frequency" name="frequency" :class="fieldClass">
            <option
              v-for="frequency in FREQUENCIES"
              :key="frequency.value"
              :value="frequency.value"
            >
              {{ frequency.label }}
            </option>
          </select>
        </label>
        <label :class="labelClass">
          Cada
          <input
            v-model="form.interval"
            name="interval"
            type="number"
            min="1"
            step="1"
            :class="fieldClass"
          />
        </label>
      </div>

      <label :class="labelClass">
        Fecha inicial
        <input v-model="form.startDate" name="startDate" type="date" :class="fieldClass" />
      </label>

      <p v-if="isPurchase" class="text-muted text-note" data-rule-purchase-note>
        El día de la compra saldrá en «Por confirmar»: solo tendrás que escribir los títulos.
      </p>
    </form>

    <template #footer>
      <NeonButton @click="open = false">Cancelar</NeonButton>
      <NeonButton variant="primary" type="submit" :form="FORM_ID" :disabled="!valid || saving">
        Crear regla
      </NeonButton>
    </template>
  </NeonDetailPanel>
</template>
