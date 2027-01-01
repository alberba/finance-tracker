<script setup lang="ts">
import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { useMovementDetailRequest } from '../../../composables/useMovementDetailRequest'
import { useSectionNavigation } from '../../../composables/useSectionNavigation'
import { computed, reactive, ref, watch } from 'vue'

import { instrumentOptions } from '../../../domain/investment/instrument-labels'
import { addISODays } from '../../../domain/reconciliation/dates'
import { latestFirst } from '../../../domain/transactions/order'
import { hasCashDestination, isTrade } from '../../../domain/transactions/movement-types'
import { keepUntouched } from '../../../lib/changed-fields'
import type { RecurringFrequency, RecurringRule } from '../../../scripts/types'
import { todayISO } from '../../../scripts/utils'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useMovementsStore } from '../../../stores/movements'
import { useRecurringStore } from '../../../stores/recurring'
import { decimalField } from '../../entry/use-operation-money'
import NeonButton from '../../ui/NeonButton.vue'
import NeonConfirmDialog from '../../ui/NeonConfirmDialog.vue'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'
import { ruleDeletion, type PendingDeletion } from './deletion'
import { useFormDraft } from './form-draft'
import NeonRuleOccurrences from './NeonRuleOccurrences.vue'
import { parseAmount, ruleHistoryView } from './view-model'

// «Nueva regla»: the income, expense or saving that repeats, and every date it
// falls due becomes a pending movement in Movimientos. An investment is a
// purchase by amount: its units are typed when it is confirmed.
//
// With `ruleId` it edits that rule, from its next date on, and under the form
// is what it has generated. Its type and what it buys stay: another purchase is
// another rule. It is removed here too.
type RuleType = 'income' | 'expense' | 'saving' | 'investment'

const props = defineProps<{
  /** The rule to edit; without it, a new one. */
  ruleId?: string | null
  /** A new rule of this type, without asking. */
  fixedType?: RuleType
}>()
const open = defineModel<boolean>('open', { required: true })
/** `left`: it went to a movement in Movimientos, so whatever opened this closes too. */
const emit = defineEmits<{ left: [] }>()

const financialStateStore = useFinancialStateStore()
const movementsStore = useMovementsStore()
const recurringStore = useRecurringStore()
const { request: requestMovementDetail } = useMovementDetailRequest()
const { navigateTo } = useSectionNavigation()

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

const rule = computed(() =>
  props.ruleId ? recurringStore.rules.find(({ id }) => id === props.ruleId) : undefined,
)

function formOf(saved: RecurringRule): typeof form {
  return {
    type: saved.type as RuleType,
    description: saved.description,
    categoryId: saved.categoryId ?? '',
    accountId: saved.accountId,
    destinationAccountId: saved.destinationAccountId ?? '',
    instrumentId: saved.instrumentId ?? '',
    amount: decimalField(saved.amount),
    frequency: saved.frequency,
    interval: String(saved.interval || 1),
    startDate: saved.nextOccurrenceDate ?? '',
  }
}

/** In a rule already saved, what is missing is asked for, not guessed. */
function settle(): void {
  // A rule on an account that no longer exists would be refused after closing the panel.
  if (!accounts.value.some((account) => account.id === form.accountId)) form.accountId = ''
  if (props.ruleId) {
    if (!categories.value.some(({ id }) => id === form.categoryId)) form.categoryId = ''
    if (!destinations.value.some(({ id }) => id === form.destinationAccountId)) {
      form.destinationAccountId = ''
    }
    return
  }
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
/** The rule as the form last took it. */
let opened: typeof form | null = null

watch(
  open,
  (isOpen) => {
    if (!isOpen) return
    opened = rule.value ? formOf(rule.value) : null
    const fresh: typeof form = opened ?? {
      type: props.fixedType ?? 'expense',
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
    Object.assign(form, draft.open(`rule:${props.ruleId ?? props.fixedType ?? ''}`, { ...fresh }))
    settle()
  },
  { immediate: true },
)

// The rule also changes with the panel open: its calendar moves on, or another device edits it.
// What was not typed over here follows it.
watch(rule, (saved) => {
  if (!open.value || !opened || !saved) return
  const current = formOf(saved)
  Object.assign(form, keepUntouched({ ...form }, opened, current))
  opened = current
  settle()
})

const amount = computed(() => financialStateStore.roundAmount(parseAmount(form.amount) ?? 0))
const interval = computed(() => Math.max(1, Math.floor(Number(form.interval)) || 1))
/** What it has already generated stays: the next date comes after the last one. */
const minDate = computed(() => {
  const last = rule.value?.lastExecutionDate
  return last ? addISODays(last, 1) : undefined
})
const valid = computed(
  () =>
    Boolean(form.description.trim() && form.accountId && form.startDate) &&
    Boolean(form.categoryId || (!props.ruleId && !categories.value.length)) &&
    (!minDate.value || form.startDate >= minDate.value) &&
    amount.value > 0 &&
    (!needsDestination.value || Boolean(form.destinationAccountId)) &&
    (!isPurchase.value || Boolean(form.instrumentId)),
)

const { currencySymbol } = useMoneyFormatter()
const saving = ref(false)

async function save(): Promise<void> {
  if (!valid.value || saving.value) return
  saving.value = true
  const saved = await (props.ruleId ? saveEdit(props.ruleId) : create())
  saving.value = false
  if (saved) open.value = false
}

function saveEdit(id: string): Promise<boolean> {
  return recurringStore.editRule(id, {
    description: form.description,
    amount: amount.value,
    categoryId: form.categoryId,
    accountId: form.accountId,
    destinationAccountId: needsDestination.value ? form.destinationAccountId : undefined,
    frequency: form.frequency,
    interval: interval.value,
    nextOccurrenceDate: form.startDate,
  })
}

function create(): Promise<boolean> {
  return recurringStore.addRule({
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
}

const history = computed(() => {
  const { state, currency } = financialStateStore
  return rule.value
    ? ruleHistoryView(
        rule.value,
        state.pendingMovements,
        state.transactions,
        state.accounts,
        state.categories,
        currency || 'EUR',
      ).occurrences
    : []
})
const instrumentLabel = computed(
  () => instruments.value.find(({ value }) => value === form.instrumentId)?.label,
)

function openMovement(transactionId: string): void {
  open.value = false
  emit('left')
  requestMovementDetail(transactionId)
  navigateTo('transactions')
}

// The panel stays open under the question: cancelling goes back to it.
const deletion = ref<PendingDeletion | null>(null)
const asking = ref(false)
function askDelete(): void {
  if (!rule.value) return
  const { id, description } = rule.value
  deletion.value = ruleDeletion(description, () => {
    void recurringStore.removeRule(id)
    open.value = false
  })
  asking.value = true
}
function confirmDelete(): void {
  asking.value = false
  deletion.value?.run?.()
}

const fieldClass =
  'min-w-0 bg-panel border-ctrl-line text-text outline-accent rounded-field min-h-[46px] w-full border px-group text-[16px] font-bold focus-visible:outline-2 focus-visible:outline-offset-2'
const labelClass = 'text-muted grid min-w-0 gap-item text-[13px] font-bold'
</script>

<template>
  <NeonDetailPanel
    v-model:open="open"
    :title="
      rule?.description ??
      (fixedType && isTrade(fixedType) ? 'Nueva compra recurrente' : 'Nueva regla')
    "
    :kicker="
      instrumentLabel && rule ? `Compra recurrente · ${instrumentLabel}` : 'Regla recurrente'
    "
    :typed="recovered"
  >
    <form
      :id="FORM_ID"
      class="gap-group frame:gap-card grid grid-cols-[minmax(0,1fr)]"
      autocomplete="off"
      @submit.prevent="save"
    >
      <div
        v-if="!ruleId && !fixedType"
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

      <label v-if="isPurchase && !ruleId" :class="labelClass">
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
          <option v-if="ruleId && !form.categoryId" value="">Elige una categoría</option>
          <option v-else-if="!categories.length" value="">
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
          <option v-if="ruleId && !form.accountId" value="">Elige una cuenta</option>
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
          <option v-else-if="!form.destinationAccountId" value="">Elige una cuenta</option>
          <option v-for="account in destinations" :key="account.id" :value="account.id">
            {{ account.name }}
          </option>
        </select>
        <span
          v-if="rule && isPurchase && !rule.destinationAccountId"
          class="text-peach text-note font-bold"
          data-rule-incomplete
          >Sin ella, esta regla no se enlaza con lo que se importa.</span
        >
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
        {{ ruleId ? 'Próxima fecha' : 'Fecha inicial' }}
        <input
          v-model="form.startDate"
          name="startDate"
          type="date"
          :min="minDate"
          :class="fieldClass"
        />
      </label>

      <p v-if="ruleId" class="text-muted text-note">
        Los cambios valen desde la próxima fecha. Lo que ya está en «Por confirmar» no cambia.
      </p>
      <p v-else-if="isPurchase" class="text-muted text-note" data-rule-purchase-note>
        El día de la compra saldrá en «Por confirmar»: solo tendrás que escribir los títulos.
      </p>
    </form>

    <section v-if="history.length" class="gap-item grid" aria-labelledby="neon-rule-history">
      <h3
        id="neon-rule-history"
        class="text-label tracking-label text-muted font-extrabold uppercase"
      >
        Historial
      </h3>
      <NeonRuleOccurrences :occurrences="history" @open-movement="openMovement" />
    </section>

    <template #footer>
      <NeonButton v-if="ruleId" danger class="me-auto" @click="askDelete">
        Eliminar regla
      </NeonButton>
      <NeonButton v-else @click="open = false">Cancelar</NeonButton>
      <NeonButton variant="primary" type="submit" :form="FORM_ID" :disabled="!valid || saving">
        {{ ruleId ? 'Guardar' : 'Crear regla' }}
      </NeonButton>
    </template>
  </NeonDetailPanel>
  <NeonConfirmDialog
    v-if="deletion"
    v-model:open="asking"
    :title="deletion.title"
    :confirm-label="deletion.confirmLabel"
    @confirm="confirmDelete"
  >
    {{ deletion.message }}
  </NeonConfirmDialog>
</template>
