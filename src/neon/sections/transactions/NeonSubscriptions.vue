<script setup lang="ts">
import { computed, reactive, ref, shallowRef } from 'vue'

import { useMediaQuery } from '../../../composables/useMediaQuery'
import { useToday } from '../../../composables/useToday'
import { parseMoneyInput } from '../../../lib/number'
import type { Subscription, SubscriptionFrequency } from '../../../domain/model'
import { categoryNameOf } from '../../../domain/categories/categories'
import { keepUntouched } from '../../../lib/changed-fields'
import { todayISO } from '../../../lib/dates'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useMovementsStore } from '../../../stores/movements'
import NeonButton from '../../ui/NeonButton.vue'
import { swapView } from '../../ui/view-swap'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'
import NeonEmptyState from '../../ui/NeonEmptyState.vue'
import NeonFigure from '../../ui/NeonFigure.vue'
import { FRAME_QUERY } from '../../ui/sheet-drag'
import {
  FREQUENCY_OPTIONS,
  subscriptionFields,
  subscriptionRows,
  subscriptionsSummary,
} from './subscriptions-view-model'

// «Suscripciones» of Movimientos: a table ordered by next charge that
// compares what each costs per month (the active ones, then the paused ones
// with what they save) and, in the aside, what they commit each month and, when
// it changes, the charges of the next 12 months as bars.
// A row opens its detail in the shared panel, where it is paused, resumed,
// edited or deleted; «Nueva suscripción» opens the same panel as a form. All
// changes go through the movements store, with its validations and toasts.
//
// On the mobile frame (artboard «Movimientos · móvil», #432) the monthly figure
// leads with the yearly one under it, and the table folds each row into
// two lines (per month on the right, with non-monthly charges under it).
const movementsStore = useMovementsStore()
const financialStateStore = useFinancialStateStore()
const currency = computed(() => financialStateStore.currency || 'EUR')
const desktopFrame = useMediaQuery(FRAME_QUERY)
const day = useToday()
const today = computed(() => todayISO(day.value))

const rows = computed(() =>
  subscriptionRows(
    movementsStore.subscriptions,
    movementsStore.getAccountName,
    today.value,
    currency.value,
    financialStateStore.state.categories,
  ),
)
const groups = computed(() =>
  [
    { key: 'active', rows: rows.value.filter((row) => row.active) },
    { key: 'paused', rows: rows.value.filter((row) => !row.active) },
  ].filter((group) => group.rows.length),
)
// When all are monthly, each charge is already what it costs per month.
const allMonthly = computed(() => rows.value.every((row) => !row.periodicCharge))
const hasActive = computed(() => rows.value.some((row) => row.active))
const summary = computed(() =>
  subscriptionsSummary(movementsStore.subscriptions, today.value, currency.value),
)
const peakAmount = computed(() => summary.value.months.find((month) => month.height === 1)?.amount)

type Mode = 'view' | 'edit' | 'new' | 'confirm-delete'
const panelOpen = ref(false)
const mode = ref<Mode>('view')
const selected = shallowRef<Subscription | null>(null)
const form = reactive({
  name: '',
  amount: '',
  accountId: '',
  categoryId: '',
  frequency: 'monthly' as SubscriptionFrequency,
  firstChargeDate: '',
  nextChargeDate: '',
})

const fields = computed(() =>
  selected.value
    ? subscriptionFields(
        selected.value,
        movementsStore.getAccountName,
        today.value,
        currency.value,
        financialStateStore.state.categories,
      )
    : [],
)
const panelTitle = computed(() => {
  if (mode.value === 'new') return 'Nueva suscripción'
  if (mode.value === 'edit') return 'Editar suscripción'
  return selected.value?.name ?? ''
})
const categoryOptions = computed(() => {
  const ordered = movementsStore.orderedCategories('expense')
  return form.categoryId && !ordered.some((category) => category.id === form.categoryId)
    ? [
        {
          id: form.categoryId,
          kind: 'expense' as const,
          name: categoryNameOf(financialStateStore.state.categories, form.categoryId),
          sortOrder: -1,
        },
        ...ordered,
      ]
    : ordered
})

function openDetail(id: string): void {
  const subscription = movementsStore.subscriptions.find((item) => item.id === id)
  if (!subscription) return
  selected.value = { ...subscription }
  mode.value = 'view'
  panelOpen.value = true
}

function openNew(): void {
  selected.value = null
  form.name = ''
  form.amount = ''
  form.accountId = financialStateStore.cashAccounts[0]?.id ?? ''
  form.categoryId = movementsStore.orderedCategories('expense')[0]?.id ?? ''
  form.frequency = 'monthly'
  form.firstChargeDate = todayISO()
  form.nextChargeDate = ''
  mode.value = 'new'
  panelOpen.value = true
}

/** The form a saved subscription fills. */
function formOf(subscription: Subscription) {
  return {
    name: subscription.name,
    amount: String(subscription.amount).replace('.', ','),
    accountId: subscription.accountId,
    categoryId: subscription.categoryId ?? '',
    frequency: subscription.frequency,
    nextChargeDate: subscription.nextChargeDate,
  }
}

function startEdit(): void {
  const subscription = selected.value
  if (!subscription) return
  Object.assign(form, formOf(subscription))
  setMode('edit')
}

/** The open panel turns from one view into the other. */
function setMode(next: Mode): void {
  void swapView(() => (mode.value = next), 'sheet')
}

function parsedAmount(text: string): number {
  const value = parseMoneyInput(text)
  return Number.isFinite(value) ? value : 0
}

const saving = ref(false)

async function save(): Promise<void> {
  if (saving.value) return
  saving.value = true
  await submit().finally(() => (saving.value = false))
}

async function submit(): Promise<void> {
  if (mode.value === 'new') {
    const added = await movementsStore.addSubscription({
      name: form.name,
      amount: parsedAmount(form.amount),
      accountId: form.accountId,
      categoryId: form.categoryId || null,
      frequency: form.frequency,
      firstChargeDate: form.firstChargeDate,
    })
    if (added) panelOpen.value = false
    return
  }
  const subscription = selected.value
  if (!subscription) return
  const current = movementsStore.subscriptions.find((item) => item.id === subscription.id)
  const { firstChargeDate: _onlyWhenNew, ...typed } = form
  // The charge dates follow from the frequency, so they are kept together.
  const edited = keepUntouched(typed, formOf(subscription), formOf(current ?? subscription), [
    ['frequency', 'nextChargeDate'],
  ])
  const updated = await movementsStore.updateSubscription(
    subscription.id,
    {
      ...edited,
      amount: parsedAmount(edited.amount),
      categoryId: edited.categoryId || null,
    },
    subscription,
  )
  if (!updated) return
  refreshSelected(subscription.id)
  setMode('view')
}

function refreshSelected(id: string): void {
  const fresh = movementsStore.subscriptions.find((item) => item.id === id)
  if (fresh) selected.value = { ...fresh }
}

async function toggleActive(): Promise<void> {
  const subscription = selected.value
  if (!subscription || saving.value) return
  saving.value = true
  await movementsStore
    .setSubscriptionActive(subscription.id, !subscription.active)
    .finally(() => (saving.value = false))
  refreshSelected(subscription.id)
}

async function confirmDelete(): Promise<void> {
  const subscription = selected.value
  if (!subscription) return
  if (await movementsStore.deleteSubscription(subscription.id)) panelOpen.value = false
}

defineExpose({ openNew })

const fieldClass =
  'bg-panel border-ctrl-line text-text outline-accent rounded-field min-h-[46px] w-full min-w-0 border px-group text-[16px] font-bold focus-visible:outline-2 focus-visible:outline-offset-2'
const labelClass = 'text-muted grid min-w-0 gap-item text-[13px] font-bold'
</script>

<template>
  <div class="subscriptions @container/subscriptions grid min-w-0">
    <div class="subscriptions-body gap-card grid min-w-0 items-start">
      <div v-if="!desktopFrame && hasActive" class="gap-bond grid">
        <p
          class="font-display text-[22px] leading-[1.2] font-semibold tracking-[-0.02em] tabular-nums"
        >
          {{ summary.monthly }}
          <span class="text-muted font-sans text-[14px] font-bold tracking-normal">al mes</span>
        </p>
        <p class="text-muted text-[14px] tabular-nums">{{ summary.annual }} al año</p>
      </div>
      <section
        v-if="rows.length"
        data-report-block="transactions-subscriptions"
        aria-label="Tus suscripciones"
        :class="allMonthly && 'all-monthly'"
        class="subscriptions-table bg-panel border-line rounded-card min-w-0 overflow-hidden border"
        data-subscription-list
      >
        <div
          class="sub-grid text-muted text-label border-line px-card hidden min-h-[46px] items-center border-b font-extrabold tracking-[0.08em] uppercase @min-[720px]/subscriptions:grid"
          aria-hidden="true"
        >
          <span>Suscripción</span>
          <template v-if="!allMonthly">
            <span class="text-end">Cada</span>
            <span class="text-end">Cobro</span>
          </template>
          <span class="text-end">Al mes</span>
          <span class="text-end">Próximo</span>
        </div>
        <template v-for="(group, index) in groups" :key="group.key">
          <div
            v-if="group.key === 'paused'"
            class="border-line gap-x-sibling gap-y-bond px-group pbs-card pbe-item @min-[560px]/subscriptions:px-card flex flex-wrap items-baseline justify-between"
            :class="index > 0 && 'border-t'"
          >
            <h3 class="text-muted text-label font-extrabold tracking-[0.08em] uppercase">
              En pausa
            </h3>
            <p class="text-muted text-[14px] font-bold">{{ summary.paused }}</p>
          </div>
          <button
            v-for="row in group.rows"
            :key="row.id"
            type="button"
            class="sub-row border-line text-text outline-accent hover:bg-panel2/60 gap-x-sibling gap-y-bond px-group py-item @min-[560px]/subscriptions:px-card grid min-h-16 w-full min-w-0 items-center border-t text-start focus-visible:outline-2 focus-visible:-outline-offset-2"
            :class="[
              group.key === 'active' && 'first-of-type:border-t-0',
              !row.active && 'text-muted',
            ]"
            aria-haspopup="dialog"
            :data-subscription-id="row.id"
            @click="openDetail(row.id)"
          >
            <span class="sub-name gap-bond grid min-w-0">
              <span class="truncate text-[16px] font-bold" :class="row.active ? '' : 'text-soft'">
                {{ row.name }}
              </span>
              <span class="text-muted truncate text-[13px]">
                <span class="hidden @min-[720px]/subscriptions:inline">{{ row.meta }}</span>
                <span class="@min-[720px]/subscriptions:hidden">
                  {{ row.active ? `Próximo ${row.next}` : row.meta }}
                </span>
              </span>
            </span>
            <span
              v-if="!allMonthly"
              class="sub-freq text-soft hidden text-end text-[14px] font-bold @min-[720px]/subscriptions:block"
            >
              {{ row.frequency }}
            </span>
            <span
              v-if="!allMonthly"
              class="sub-amount font-display hidden text-end text-[16px] font-semibold whitespace-nowrap tabular-nums @min-[720px]/subscriptions:block"
            >
              {{ row.amount }}
            </span>
            <span class="sub-monthly gap-bond grid justify-items-end">
              <span class="font-display text-[16px] font-semibold whitespace-nowrap tabular-nums">
                {{ row.monthly }}
                <span
                  v-if="!allMonthly"
                  class="text-muted font-sans text-[13px] font-bold @min-[720px]/subscriptions:hidden"
                >
                  al mes
                </span>
              </span>
              <span
                v-if="row.periodicCharge"
                class="text-muted text-[13px] font-bold whitespace-nowrap @min-[720px]/subscriptions:hidden"
              >
                {{ row.periodicCharge }}
              </span>
            </span>
            <span
              class="sub-next hidden text-end text-[14px] font-bold whitespace-nowrap @min-[720px]/subscriptions:grid"
            >
              {{ row.next }}
              <span v-if="row.when" class="text-muted text-[13px] font-semibold">{{
                row.when
              }}</span>
            </span>
          </button>
        </template>
      </section>
      <NeonEmptyState v-else role="status">
        Aún no tienes suscripciones. Apunta las que pagas cada mes para ver lo que comprometen.
      </NeonEmptyState>

      <aside
        v-if="hasActive && (desktopFrame || summary.months.length)"
        data-report-block="transactions-subscriptions-summary"
        aria-label="Resumen de suscripciones"
        class="subscriptions-aside bg-panel border-line rounded-card gap-group p-group @min-[560px]/subscriptions:gap-card @min-[560px]/subscriptions:p-card grid self-start border"
      >
        <div v-if="desktopFrame" class="gap-item grid">
          <p class="text-muted text-[14px] font-bold">Comprometido al mes</p>
          <p class="text-figure-lg font-semibold" data-subscriptions-monthly>
            <NeonFigure :value="summary.monthly" />
          </p>
          <p class="text-soft text-[15px]">{{ summary.line }}</p>
        </div>
        <section
          v-if="summary.months.length"
          aria-labelledby="subscriptions-months-title"
          class="gap-item grid"
          :class="desktopFrame && 'border-line pbs-card border-t'"
        >
          <div class="gap-x-sibling gap-y-bond flex flex-wrap items-baseline justify-between">
            <h3 id="subscriptions-months-title" class="text-[18px] font-extrabold">
              Próximos 12 meses
            </h3>
            <p v-if="peakAmount" class="text-muted text-[13px] font-bold">
              Máximo
              <span class="font-display text-text whitespace-nowrap tabular-nums">{{
                peakAmount
              }}</span>
            </p>
          </div>
          <ol
            class="gap-item grid h-28 grid-cols-[repeat(12,minmax(0,1fr))] items-end"
            aria-label="Cobros de cada mes"
            data-subscription-months
          >
            <li
              v-for="month in summary.months"
              :key="month.key"
              class="gap-item flex h-full flex-col items-center justify-end"
              :aria-label="month.title"
            >
              <span
                class="w-full rounded-t-[6px] rounded-b-[2px]"
                :class="month.peak ? 'bg-text' : 'bg-neutral-bar'"
                :style="{ blockSize: month.height ? `max(4px, ${month.height * 76}%)` : '2px' }"
                aria-hidden="true"
              ></span>
              <span class="text-muted text-label font-extrabold uppercase" aria-hidden="true">
                <span class="@min-[560px]/subscriptions:hidden">{{ month.label[0] }}</span>
                <span class="hidden @min-[560px]/subscriptions:inline">{{ month.label }}</span>
              </span>
            </li>
          </ol>
        </section>
      </aside>
    </div>

    <NeonDetailPanel
      v-model:open="panelOpen"
      :title="panelTitle"
      :kicker="mode === 'view' || mode === 'confirm-delete' ? 'Suscripción' : undefined"
    >
      <form
        v-if="mode === 'new' || mode === 'edit'"
        id="neon-subscription-form"
        class="gap-group grid"
        novalidate
        @submit.prevent="save"
      >
        <label :class="labelClass">
          Nombre
          <input v-model="form.name" name="name" maxlength="80" :class="fieldClass" />
        </label>
        <div class="gap-sibling grid grid-cols-[repeat(2,minmax(0,1fr))]">
          <label :class="labelClass">
            Importe
            <input
              v-model="form.amount"
              name="amount"
              data-swap-figure
              inputmode="decimal"
              placeholder="0,00"
              :class="[fieldClass, 'font-display tabular-nums']"
            />
          </label>
          <label :class="labelClass">
            Frecuencia
            <select v-model="form.frequency" name="frequency" :class="fieldClass">
              <option v-for="option in FREQUENCY_OPTIONS" :key="option.value" :value="option.value">
                {{ option.label }}
              </option>
            </select>
          </label>
          <label :class="labelClass">
            Cuenta
            <select v-model="form.accountId" name="accountId" :class="fieldClass">
              <option
                v-for="account in financialStateStore.cashAccounts"
                :key="account.id"
                :value="account.id"
              >
                {{ account.name }}
              </option>
            </select>
          </label>
          <label :class="labelClass">
            Categoría
            <select v-model="form.categoryId" name="category" :class="fieldClass">
              <option v-for="category in categoryOptions" :key="category.id" :value="category.id">
                {{ category.name }}
              </option>
            </select>
          </label>
          <label v-if="mode === 'new'" :class="[labelClass, 'col-span-full']">
            Primer cobro
            <input
              v-model="form.firstChargeDate"
              name="firstChargeDate"
              type="date"
              :class="fieldClass"
            />
          </label>
          <label v-else :class="[labelClass, 'col-span-full']">
            Próximo cobro
            <input
              v-model="form.nextChargeDate"
              name="nextChargeDate"
              type="date"
              :class="fieldClass"
            />
          </label>
        </div>
      </form>

      <template v-else-if="selected">
        <dl class="grid text-[14px]">
          <div
            v-for="field in fields"
            :key="field.label"
            class="border-line gap-sibling py-item flex justify-between border-t"
          >
            <dt class="text-muted">{{ field.label }}</dt>
            <dd
              class="text-end font-bold"
              :data-swap-figure="field.label === 'Importe' || undefined"
            >
              {{ field.value }}
            </dd>
          </div>
        </dl>
        <p v-if="!selected.active" class="text-soft text-[14px]">En pausa</p>
        <p v-if="mode === 'confirm-delete'" class="text-[14px] font-bold" role="alert">
          ¿Eliminar {{ selected.name }}? Los gastos que ya generó se conservan.
        </p>
      </template>

      <template #footer>
        <template v-if="mode === 'new' || mode === 'edit'">
          <NeonButton @click="mode === 'new' ? (panelOpen = false) : setMode('view')">
            Descartar
          </NeonButton>
          <NeonButton variant="primary" type="submit" form="neon-subscription-form">
            Guardar
          </NeonButton>
        </template>
        <template v-else-if="mode === 'confirm-delete'">
          <NeonButton @click="setMode('view')">Cancelar</NeonButton>
          <NeonButton danger @click="confirmDelete">Eliminar suscripción</NeonButton>
        </template>
        <template v-else-if="selected">
          <NeonButton danger class="me-auto" @click="setMode('confirm-delete')"
            >Eliminar</NeonButton
          >
          <NeonButton @click="startEdit">Editar</NeonButton>
          <NeonButton @click="toggleActive">{{
            selected.active ? 'Pausar' : 'Reactivar'
          }}</NeonButton>
        </template>
      </template>
    </NeonDetailPanel>
  </div>
</template>

<style scoped>
.sub-row {
  grid-template-columns: minmax(0, 1fr) auto;
}

@container subscriptions (min-width: 720px) {
  .sub-grid,
  .sub-row {
    grid-template-columns: minmax(0, 1fr) 96px 112px 112px 120px;
    column-gap: var(--spacing-group);
  }

  .all-monthly :is(.sub-grid, .sub-row) {
    grid-template-columns: minmax(0, 1fr) 112px 120px;
  }
}

@container subscriptions (min-width: 1040px) {
  .subscriptions-body {
    grid-template-columns: minmax(0, 1fr) 400px;
  }

  .subscriptions-aside {
    position: sticky;
    inset-block-start: var(--spacing-card);
  }
}
</style>
