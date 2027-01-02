<script setup lang="ts">
import { getCategoriesForType } from '../../../domain/categories/categories'
import { useScreenDiagnostic } from '../../reports/use-report-diagnostic'
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from 'vue'

import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { useMediaQuery } from '../../../composables/useMediaQuery'
import { useToday } from '../../../composables/useToday'
import { formatWholeMoney } from '../../../lib/format'
import { savingGoals } from '../../../domain/goals/goals'
import type { Goal } from '../../../domain/model'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useGoalsStore } from '../../../stores/goals'
import NeonButton from '../../ui/NeonButton.vue'
import NeonConfirmDialog from '../../ui/NeonConfirmDialog.vue'
import NeonEmptyState from '../../ui/NeonEmptyState.vue'
import { FRAME_QUERY } from '../../ui/sheet-drag'
import NeonGoalColumn from './NeonGoalColumn.vue'
import NeonGoalFormPanel from './NeonGoalFormPanel.vue'
import NeonGoalSelected from './NeonGoalSelected.vue'
import NeonGoalSplitPanel from './NeonGoalSplitPanel.vue'
import {
  freeSaving,
  goalColumns,
  goalPlans,
  monthLabel,
  monthlySaving,
  monthNumber,
  monthOf,
  yearMonth,
  selectedGoal,
  type GoalPlan,
} from './view-model'

// Objetivos (artboard «Objetivos · 2560 px», #441): one
// column per savings goal, the most urgent first, and under them (below the desktop frame,
// under its own card) the selected goal with the monthly amount it gets. «Repartir el ahorro» shares the
// monthly saving among the goals; «Nuevo objetivo» adds one.
withDefaults(defineProps<{ isActive?: boolean }>(), { isActive: false })

const financialStateStore = useFinancialStateStore()
const goalsStore = useGoalsStore()
const { currency } = useMoneyFormatter()

const today = useToday()
const now = computed(() => monthOf(today.value))

const plans = computed(() => goalPlans(financialStateStore.state))
const columns = computed(() => goalColumns(plans.value, today.value))
const saving = computed(() =>
  monthlySaving(financialStateStore.state, financialStateStore.year, today.value),
)

const selectedId = ref<string | null>(null)
const selectedPlan = computed(
  () => plans.value.find((plan) => plan.id === selectedId.value) ?? null,
)
// The first column until one is chosen, and again when the chosen one is gone.
watch(
  columns,
  (list) => {
    if (!list.some((column) => column.id === selectedId.value)) {
      selectedId.value = list[0]?.id ?? null
    }
  },
  { immediate: true },
)

const desktopFrame = useMediaQuery(FRAME_QUERY)
/** The card the panel of the selected goal goes after. */
const panelAfter = computed(() =>
  desktopFrame.value ? columns.value.at(-1)?.id : selectedId.value,
)

const root = useTemplateRef<HTMLElement>('root')

/** Once the change is on screen: what had the focus may have moved or gone. */
function focusAfterUpdate(selector: string): void {
  void nextTick(() => root.value?.querySelector<HTMLElement>(selector)?.focus())
}

/** The amount on the slider while it moves; null once let go. */
useScreenDiagnostic('goals', () => {
  const plan = selectedPlan.value
  if (!plan) return { subview: 'home', checks: ['insufficient'] }
  const start = plan.start !== null ? yearMonth(plan.start) : null
  const due = plan.due !== null ? yearMonth(plan.due) : null
  const linked = getCategoriesForType(financialStateStore.state, 'saving').some(
    (category) => category.id === plan.categoryId,
  )
  return {
    subview: 'detail',
    year: due?.year,
    month: due?.month,
    fromYear: start?.year,
    fromMonth: start?.month,
    checks: [
      linked ? 'goals-linked' : 'goals-unlinked',
      ...(!start || !due ? ['goals-no-period' as const] : []),
    ],
  }
})

const sliding = ref<number | null>(null)
watch(selectedId, () => (sliding.value = null))
const amount = computed(() => sliding.value ?? selectedPlan.value?.monthly ?? 0)
const selected = computed(() =>
  selectedPlan.value
    ? selectedGoal(selectedPlan.value, amount.value, today.value, currency.value)
    : null,
)

function saveAmount(value: number): void {
  const plan = selectedPlan.value
  sliding.value = null
  if (!plan || value === plan.monthly) return
  void goalsStore.setSavingGoalMonthlyAmounts(
    { [plan.id]: value },
    `${plan.name}: ${formatWholeMoney(value, currency.value)} al mes.`,
  )
  // The new amount can reorder the goals and take the panel along with its card.
  focusAfterUpdate('[data-goal-selected] input')
}

const splitOpen = ref(false)

async function saveSplit(amounts: Record<string, number>): Promise<void> {
  const saved = await goalsStore.setSavingGoalMonthlyAmounts(
    amounts,
    'Reparto guardado. Las fechas de llegada ya están recalculadas.',
  )
  if (saved) splitOpen.value = false
}

// The form panel shows the goal as it was on opening, also while it slides out
// after the goal is deleted.
const formOpen = ref(false)
const formPlan = shallowRef<GoalPlan | null>(null)
const formFree = computed(() =>
  saving.value > 0
    ? freeSaving(
        saving.value,
        plans.value.filter((plan) => plan.id !== formPlan.value?.id),
      )
    : null,
)

function openForm(id: string | null): void {
  formPlan.value = plans.value.find((plan) => plan.id === id) ?? null
  formOpen.value = true
}

const submitting = ref(false)

async function create(
  input: Omit<Goal, 'id' | 'key'> & { newCategoryName?: string },
): Promise<void> {
  if (submitting.value) return
  submitting.value = true
  const due = monthNumber(input.targetYear ?? 0, input.targetMonth ?? 1)
  const message = `Creado «${input.name}»: ${formatWholeMoney(input.monthlyAmount ?? 0, currency.value)} al mes hasta ${monthLabel(due)}.`
  const saved = goalsStore.addSavingGoal(input, { message })
  const id = savingGoals(financialStateStore.state.goals).at(-1)?.id ?? null
  const created = await saved.finally(() => (submitting.value = false))
  if (!created) return
  selectedId.value = id
  formOpen.value = false
}

async function update(id: string, input: Omit<Goal, 'id' | 'key'>): Promise<void> {
  if (submitting.value) return
  submitting.value = true
  const saved = await goalsStore
    .updateSavingGoal(id, input)
    .finally(() => (submitting.value = false))
  if (saved) formOpen.value = false
}

const removeOpen = ref(false)

async function remove(): Promise<void> {
  const id = formPlan.value?.id
  // Another tab may have deleted it meanwhile.
  const live = plans.value.some((plan) => plan.id === id)
  if (!id || !live || (await goalsStore.removeSavingGoal(id))) formOpen.value = false
}

/** Editing or deleting a goal can take away the button that opened its panel. */
function onFormClosed(): void {
  if (!formPlan.value) return
  focusAfterUpdate(plans.value.length ? '[data-goal-edit]' : '[data-goal-new]')
}
</script>

<template>
  <section
    v-show="isActive"
    id="goals"
    ref="root"
    class="gap-card @container mx-auto grid w-full max-w-[1480px] min-w-0 content-start"
    aria-labelledby="goals-title"
  >
    <header class="gap-x-card gap-y-group flex flex-wrap items-center justify-between">
      <h1
        id="goals-title"
        tabindex="-1"
        class="font-display text-[clamp(30px,3.2cqi,44px)] leading-[1.1] font-bold tracking-[-0.03em] outline-none"
      >
        Objetivos
      </h1>
      <div class="gap-sibling flex flex-wrap">
        <NeonButton v-if="plans.length > 1" class="max-frame:hidden" @click="splitOpen = true">
          Repartir el ahorro
        </NeonButton>
        <NeonButton variant="primary" data-goal-new @click="openForm(null)">
          <svg
            class="size-5 @max-[16rem]:hidden"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
          Nuevo objetivo
        </NeonButton>
      </div>
    </header>

    <NeonEmptyState v-if="!columns.length">
      Aún no tienes objetivos. Crea uno con lo que necesitas y para cuándo, y verás cuándo llegas.
    </NeonEmptyState>

    <template v-else>
      <!-- Never more tracks than goals, so the columns fill the row and the
           selected goal can span it. -->
      <ul
        data-report-block="goals-columns"
        class="gap-card max-frame:grid-cols-[minmax(0,1fr)] grid grid-cols-[repeat(auto-fill,minmax(max(220px,calc((100%+var(--spacing-card))/var(--goals)-var(--spacing-card)-1px)),1fr))]"
        :style="{ '--goals': columns.length }"
        aria-label="Objetivos"
      >
        <template v-for="column in columns" :key="column.id">
          <li>
            <NeonGoalColumn
              :column="column"
              :selected="column.id === selectedId"
              @select="selectedId = column.id"
            />
          </li>
          <li v-if="selected && selectedPlan && column.id === panelAfter" class="col-span-full">
            <NeonGoalSelected
              :name="selectedPlan.name"
              :goal="selected"
              :amount="amount"
              :changed="amount !== selectedPlan.monthly"
              @slide="sliding = $event"
              @save="saveAmount"
              @edit="openForm(selectedPlan.id)"
            />
          </li>
        </template>
      </ul>
      <div v-if="plans.length > 1" class="frame:hidden flex justify-center">
        <NeonButton @click="splitOpen = true">Repartir el ahorro</NeonButton>
      </div>
    </template>

    <NeonGoalSplitPanel
      v-model:open="splitOpen"
      :plans="plans"
      :saving="saving"
      :today="today"
      @save="saveSplit"
    />
    <NeonGoalFormPanel
      v-model:open="formOpen"
      :goal="formPlan"
      :current="plans.find((plan) => plan.id === formPlan?.id) ?? null"
      :categories="getCategoriesForType(financialStateStore.state, 'saving')"
      :free="formFree"
      :now="now"
      @create="create"
      @update="update"
      @remove="removeOpen = true"
      @closed="onFormClosed"
    />
    <NeonConfirmDialog
      v-model:open="removeOpen"
      title="¿Eliminar este objetivo?"
      confirm-label="Eliminar objetivo"
      @confirm="remove"
    >
      {{ formPlan?.name }}. Se pierden su meta, su fecha y su aportación prevista. Los movimientos,
      la categoría y su presupuesto se conservan.
    </NeonConfirmDialog>
  </section>
</template>
