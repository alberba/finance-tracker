<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'

import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { categoryNamed } from '../../../lib/categories'
import { formatNumber, formatWholeMoney } from '../../../lib/format'
import { keepUntouched } from '../../../lib/changed-fields'
import { roundMoney } from '../../../lib/money'
import { parseMoneyInput, round2 } from '../../../lib/number'

import type { Category, Goal } from '../../../scripts/types'
import NeonButton from '../../ui/NeonButton.vue'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'
import {
  MAX_MONTHLY,
  MAX_TARGET,
  monthLabel,
  monthsToSave,
  newGoalFit,
  WHEN_OPTIONS,
  yearMonth,
  type GoalPlan,
} from './view-model'

// «Nuevo objetivo» and its edit: a name, how much it needs, for when, and the
// saving category whose savings it adds up (a new one named like the goal, by
// default), folded; an edited one, also what goes into it a month. Below, once there is an amount, what it needs a month to
// arrive on time and whether the monthly saving still free covers it. A new goal starts with that amount.
const props = defineProps<{
  /** The goal being edited, as it was on opening; null for a new one. */
  goal: GoalPlan | null
  /** That goal as it is now; null once deleted. */
  current: GoalPlan | null
  categories: Category[]
  /** The monthly saving the other goals leave free; null when the budget sets none aside. */
  free: number | null
  /** This month, as a month number. */
  now: number
}>()
const emit = defineEmits<{
  create: [input: Omit<Goal, 'id' | 'key'> & { newCategoryName?: string }]
  update: [id: string, input: Omit<Goal, 'id' | 'key'>]
  remove: []
  /** The panel is out of the screen. */
  closed: []
}>()

const open = defineModel<boolean>('open', { required: true })
const { currency, currencySymbol } = useMoneyFormatter()

const FORM_ID = 'neon-goal-form'
const NEW_CATEGORY = ''
const DEFAULT_MONTHS = 18

const form = reactive({ name: '', amount: '', monthly: '', due: 0, categoryId: NEW_CATEGORY })
const categoryOpen = ref(false)

function moneyText(value: number): string {
  return formatNumber(round2(value), Number.isInteger(value) ? 0 : 2)
}

/** The form a saved goal fills. */
function formOf(goal: GoalPlan) {
  return {
    name: goal.name,
    amount: moneyText(goal.target),
    monthly: moneyText(goal.monthly),
    due: goal.due ?? props.now + DEFAULT_MONTHS,
    categoryId: goal.categoryId ?? NEW_CATEGORY,
  }
}

watch(
  open,
  (isOpen) => {
    if (!isOpen) return
    const goal = props.goal
    categoryOpen.value = false
    Object.assign(
      form,
      goal
        ? formOf(goal)
        : {
            name: '',
            amount: '',
            monthly: '',
            due: props.now + DEFAULT_MONTHS,
            categoryId: NEW_CATEGORY,
          },
    )
  },
  { immediate: true },
)

const target = computed(() => parseMoneyInput(form.amount))
const monthly = computed(() => parseMoneyInput(form.monthly))
const name = computed(() => form.name.trim())
// A new category takes the goal's name; one by that name already is the same category.
const existingByName = computed(() =>
  form.categoryId === NEW_CATEGORY
    ? categoryNamed(props.categories, 'saving', name.value)
    : undefined,
)
const categoryId = computed(() =>
  form.categoryId === NEW_CATEGORY ? (existingByName.value?.id ?? null) : form.categoryId,
)
const categoryLabel = computed(
  () => props.categories.find((category) => category.id === categoryId.value)?.name ?? 'una nueva',
)
const newCategoryName = computed(() =>
  form.categoryId === NEW_CATEGORY && !existingByName.value ? name.value : undefined,
)

const whens = computed(() => {
  const options = WHEN_OPTIONS.map((option) => ({
    label: option.label,
    due: props.now + option.months,
  }))
  // An edited goal keeps a deadline that none of the options gives.
  return options.some((option) => option.due === form.due)
    ? options
    : [{ label: monthLabel(form.due), due: form.due }, ...options]
})

const remaining = computed(() =>
  Math.max((Number.isFinite(target.value) ? target.value : 0) - (props.goal?.saved ?? 0), 0),
)
const fit = computed(() =>
  newGoalFit(
    remaining.value,
    props.goal ? monthsToSave(props.goal, form.due, props.now) : form.due - props.now,
    props.free,
    currency.value,
  ),
)
const valid = computed(
  () =>
    Boolean(name.value) &&
    Number.isFinite(target.value) &&
    roundMoney(target.value, currency.value) > 0 &&
    target.value <= MAX_TARGET &&
    (!props.goal || (monthly.value >= 0 && monthly.value <= MAX_MONTHLY)),
)

function save(): void {
  if (!valid.value) return
  const { goal, current } = props
  const edited = goal ? keepUntouched(form, formOf(goal), formOf(current ?? goal)) : form
  const { year, month } = yearMonth(edited.due)
  const input = {
    name: edited.name.trim(),
    targetAmount: parseMoneyInput(edited.amount),
    categoryId: edited.categoryId || categoryId.value,
    targetYear: year,
    targetMonth: month,
  }
  if (goal) emit('update', goal.id, { ...input, monthlyAmount: parseMoneyInput(edited.monthly) })
  else
    emit('create', {
      ...input,
      monthlyAmount: fit.value?.needed ?? 0,
      ...(newCategoryName.value ? { newCategoryName: newCategoryName.value } : {}),
    })
}

const fieldClass =
  'min-w-0 bg-panel border-ctrl-line text-text outline-accent rounded-field min-h-[46px] w-full border px-group text-[16px] font-bold focus-visible:outline-2 focus-visible:outline-offset-2'
const labelClass = 'text-muted grid min-w-0 gap-item text-[13px] font-bold'
</script>

<template>
  <NeonDetailPanel
    v-model:open="open"
    :title="goal ? goal.name : 'Nuevo objetivo'"
    @closed="emit('closed')"
  >
    <form
      :id="FORM_ID"
      class="gap-group frame:gap-card grid grid-cols-[minmax(0,1fr)]"
      autocomplete="off"
      @submit.prevent="save"
    >
      <label :class="labelClass">
        Nombre
        <input
          v-model="form.name"
          name="goalName"
          maxlength="80"
          placeholder="Viaje a…"
          :class="fieldClass"
        />
      </label>

      <label
        class="text-muted gap-item grid min-w-0 grid-cols-[minmax(0,1fr)] text-[13px] font-bold"
      >
        Cuánto necesitas
        <span class="border-ctrl-line gap-item flex items-baseline border-b-2">
          <input
            v-model="form.amount"
            name="goalAmount"
            inputmode="decimal"
            placeholder="0"
            class="font-display text-text placeholder:text-faint py-bond min-w-0 flex-1 bg-transparent text-[32px] font-bold tracking-[-0.02em] outline-none"
          />
          <span class="font-display text-muted text-[20px] font-bold" aria-hidden="true">{{
            currencySymbol
          }}</span>
        </span>
      </label>

      <div class="gap-item grid">
        <span id="neon-goal-when" class="text-muted text-[13px] font-bold">Para cuándo</span>
        <div class="gap-item flex flex-wrap" role="group" aria-labelledby="neon-goal-when">
          <button
            v-for="when in whens"
            :key="when.due"
            type="button"
            :aria-pressed="form.due === when.due"
            class="rounded-pill outline-accent px-group min-h-[38px] border text-[13px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2 pointer-coarse:min-h-11"
            :class="
              form.due === when.due
                ? 'bg-sel-bg text-sel-text border-sel-border'
                : 'border-ctrl-line text-soft'
            "
            @click="form.due = when.due"
          >
            {{ when.label }}
          </button>
        </div>
      </div>

      <label v-if="goal" :class="labelClass">
        Aportas al mes
        <span class="relative">
          <input
            v-model="form.monthly"
            name="goalMonthly"
            inputmode="decimal"
            class="tabular-nums"
            :class="fieldClass"
          />
          <span
            class="text-muted inset-e-group pointer-events-none absolute inset-bs-1/2 -translate-y-1/2 text-[16px]"
            aria-hidden="true"
            >{{ currencySymbol }}</span
          >
        </span>
      </label>

      <details
        class="group text-[13px]"
        :open="categoryOpen"
        @toggle="categoryOpen = ($event.target as HTMLDetailsElement).open"
      >
        <summary
          class="text-muted outline-accent gap-bond flex min-h-11 cursor-pointer list-none items-center rounded-xs font-bold focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden"
        >
          <span class="min-w-0 truncate">
            Categoría de ahorro · <span class="text-text">{{ categoryLabel }}</span>
          </span>
          <svg
            class="size-4 shrink-0 group-open:rotate-180 motion-safe:transition-transform motion-safe:duration-160"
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
        <div class="gap-item pbs-item grid">
          <select
            v-model="form.categoryId"
            name="goalCategory"
            aria-label="Categoría de ahorro"
            :aria-describedby="categoryId ? 'neon-goal-category-note' : undefined"
            :class="fieldClass"
          >
            <option v-if="!goal" :value="NEW_CATEGORY">
              {{ name ? `Una nueva: «${name}»` : 'Una nueva, con el nombre del objetivo' }}
            </option>
            <option v-for="option in categories" :key="option.id" :value="option.id">
              {{ option.name }}
            </option>
          </select>
          <p v-if="categoryId" id="neon-goal-category-note" class="text-muted">
            Suma también lo que ya ahorraste en ella.
          </p>
        </div>
      </details>

      <div aria-live="polite">
        <div v-if="fit" class="border-line gap-item pbs-group grid border-t">
          <p class="font-display text-[20px] leading-[1.3] font-semibold">
            Apartar
            <span class="font-extrabold whitespace-nowrap">{{
              formatWholeMoney(fit.needed, currency)
            }}</span>
            al mes
          </p>
          <p class="text-[15px] font-bold" :class="fit.fits ? 'text-text' : 'text-loss'">
            {{ fit.text }}
          </p>
        </div>
      </div>
    </form>

    <template #footer>
      <NeonButton v-if="goal" danger class="me-auto" @click="emit('remove')"> Eliminar </NeonButton>
      <NeonButton @click="open = false">Cancelar</NeonButton>
      <NeonButton variant="primary" type="submit" :form="FORM_ID" :disabled="!valid">
        {{ goal ? 'Guardar objetivo' : 'Crear objetivo' }}
      </NeonButton>
    </template>
  </NeonDetailPanel>
</template>
