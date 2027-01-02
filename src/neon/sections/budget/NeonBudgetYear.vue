<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, ref } from 'vue'

import { useSetupNavigation } from '../../../composables/useSetupNavigation'
import { useToday } from '../../../composables/useToday'
import { BUDGET_TYPES } from '../../../domain/budget/view-model'
import { atMonth, type Month } from '../../../lib/month'
import type { BudgetType } from '../../../scripts/types'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useScreenDiagnostic } from '../../reports/use-report-diagnostic'
import { diagnoseBudget } from './budget-diagnostic'
import { useBudgetStore } from '../../../stores/budget'
import NeonButton from '../../ui/NeonButton.vue'
import NeonEmptyState from '../../ui/NeonEmptyState.vue'
import NeonPopover from '../../ui/NeonPopover.vue'
import { useNeonBudgetScreens } from './budget-screens'
import { coverName, monthPosition } from './month-view-model'
import NeonBudgetPlanPanel from './NeonBudgetPlanPanel.vue'
import NeonBudgetYearGrid from './NeonBudgetYearGrid.vue'
import NeonBudgetYearMonth from './NeonBudgetYearMonth.vue'
import {
  buildGrid,
  buildMonthList,
  defaultCursor,
  gridLegend,
  hasPlan,
  isChange,
  moveCursor,
  navigation,
  TYPE_LABEL,
  VIEW_LABEL,
  VIEWS,
  windowMonths,
  yearSummary,
  monthlyPlan,
  type YearView,
} from './year-view-model'

// «El año» (artboard «Presupuesto · 2560 px», #433): the
// plan against what was recorded, by category and month. Type tabs, the view
// (year, quarter or month), the summary of the year and the grid or list, with
// the per-category year plan in a detail panel.
const budgetStore = useBudgetStore()
const { viewModel } = storeToRefs(budgetStore)
const screens = useNeonBudgetScreens()
const { editCategories } = useSetupNavigation()
const today = useToday()
const backLabel = computed(() =>
  coverName(monthPosition(viewModel.value, today.value), today.value),
)

const type = ref<BudgetType>('expense')
const view = ref<YearView>('year')
const cursor = ref(defaultCursor(viewModel.value.currentMonth))
const planOpen = ref(false)
const planCategoryId = ref<string | null>(null)

const current = computed(() => viewModel.value.types[type.value])
const needsCategories = computed(() => budgetStore.getCategoriesForType(type.value).length === 0)
const summary = computed(() =>
  yearSummary(
    type.value,
    current.value,
    viewModel.value.year,
    viewModel.value.currentMonth,
    viewModel.value.currency,
  ),
)
const nav = computed(() =>
  view.value === 'year' ? null : navigation(view.value, cursor.value, viewModel.value.year),
)
const months = computed(() => windowMonths(view.value, cursor.value))
const grid = computed(() =>
  buildGrid(
    type.value,
    current.value,
    months.value,
    viewModel.value.currentMonth,
    viewModel.value.currency,
  ),
)
const monthList = computed(() =>
  buildMonthList(
    type.value,
    current.value,
    cursor.value.month,
    viewModel.value.currentMonth,
    viewModel.value.currency,
  ),
)
const planRow = computed(
  () => current.value.rows.find((row) => row.categoryId === planCategoryId.value) ?? null,
)

const financial = useFinancialStateStore()
useScreenDiagnostic('budget', () =>
  diagnoseBudget(viewModel.value, financial.transactions, {
    subview:
      view.value === 'year' ? 'year' : view.value === 'quarter' ? 'year-quarter' : 'year-month',
    months: view.value === 'year' && !planOpen.value ? undefined : months.value,
    type: type.value,
    categoryId: planOpen.value ? planCategoryId.value : null,
  }),
)

const TONE_TEXT = { gain: 'text-gain', loss: 'text-loss' } as const

function pickType(id: BudgetType): void {
  type.value = id
  planOpen.value = false
}

function onTypeKey(event: KeyboardEvent): void {
  const ids = BUDGET_TYPES
  const at = ids.indexOf(type.value)
  const next =
    event.key === 'ArrowRight'
      ? (at + 1) % ids.length
      : event.key === 'ArrowLeft'
        ? (at + ids.length - 1) % ids.length
        : event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? ids.length - 1
            : -1
  if (next < 0) return
  event.preventDefault()
  pickType(ids[next])
  void Promise.resolve().then(() =>
    document.getElementById(`budget-tab-${ids[next]}-button`)?.focus(),
  )
}

function move(direction: -1 | 1): void {
  cursor.value = moveCursor(view.value, cursor.value, direction)
}

async function updateCell(categoryId: string, month: Month, value: number): Promise<boolean> {
  if (needsCategories.value) return true
  const row = current.value.rows.find((candidate) => candidate.categoryId === categoryId)
  if (row && !isChange(atMonth(row.cells, month).planned, value)) return true
  return budgetStore.updateBudgetValue(categoryId, viewModel.value.year, month, value)
}

function openPlan(categoryId: string): void {
  if (needsCategories.value) return
  planCategoryId.value = categoryId
  planOpen.value = true
}

async function savePlan(plan: number[]): Promise<boolean> {
  if (!planCategoryId.value || needsCategories.value) return true
  return budgetStore.saveBudgetPlan(planCategoryId.value, viewModel.value.year, plan)
}
</script>

<template>
  <div class="gap-card @container grid min-w-0 content-start">
    <NeonButton class="-ms-sibling ps-sibling justify-self-start" @click="screens.go('month')">
      <svg
        class="size-[18px]"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M19 12H5M11 6l-6 6 6 6" />
      </svg>
      {{ backLabel }}
    </NeonButton>

    <header class="gap-item grid min-w-0">
      <h1
        id="budget-title"
        tabindex="-1"
        class="font-display text-[clamp(30px,3.2cqi,44px)] leading-[1.1] font-bold tracking-[-0.03em] outline-none"
      >
        El año
      </h1>
    </header>

    <div class="gap-x-group gap-y-sibling flex flex-wrap items-center">
      <div
        role="tablist"
        aria-label="Tipo de presupuesto"
        class="bg-panel2 rounded-pill gap-bond p-bond inline-flex max-w-full"
        @keydown="onTypeKey"
      >
        <button
          v-for="id in BUDGET_TYPES"
          :id="`budget-tab-${id}-button`"
          :key="id"
          type="button"
          role="tab"
          :aria-selected="type === id"
          :aria-controls="`budget-panel-${id}`"
          :tabindex="type === id ? 0 : -1"
          class="outline-accent rounded-pill px-group min-h-[38px] text-[14px] font-extrabold whitespace-nowrap focus-visible:outline-2 focus-visible:-outline-offset-2"
          :class="type === id ? 'bg-sel-bg text-sel-text' : 'text-soft'"
          @click="pickType(id)"
        >
          {{ TYPE_LABEL[id] }}
        </button>
      </div>

      <div
        role="group"
        aria-label="Vista"
        class="bg-panel2 rounded-pill gap-bond p-bond inline-flex"
      >
        <button
          v-for="id in VIEWS"
          :key="id"
          type="button"
          :aria-pressed="view === id"
          class="outline-accent rounded-pill px-group min-h-[38px] text-[14px] font-extrabold focus-visible:outline-2 focus-visible:-outline-offset-2"
          :class="view === id ? 'bg-sel-bg text-sel-text' : 'text-soft'"
          @click="view = id"
        >
          {{ VIEW_LABEL[id] }}
        </button>
      </div>

      <div class="gap-sibling ms-auto flex items-center">
        <div v-if="nav" class="gap-item flex items-center">
          <button
            type="button"
            class="border-ctrl-line text-text outline-accent grid size-11 place-items-center rounded-full border focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-35"
            :aria-label="nav.prevLabel"
            :disabled="!nav.canPrev"
            @click="move(-1)"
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
              <path d="M15 6l-6 6 6 6" />
            </svg>
          </button>
          <button
            type="button"
            class="border-ctrl-line text-text outline-accent grid size-11 place-items-center rounded-full border focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-35"
            :aria-label="nav.nextLabel"
            :disabled="!nav.canNext"
            @click="move(1)"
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
              <path d="M9 6l6 6-6 6" />
            </svg>
          </button>
        </div>
        <span
          v-if="nav"
          class="font-display min-w-40 text-right text-[16px] font-semibold"
          aria-live="polite"
          >{{ nav.label }}</span
        >
        <NeonPopover v-if="view !== 'month' && !needsCategories" label="Cómo se lee">
          <template #trigger="{ toggle, expanded, panelId }">
            <NeonButton :aria-expanded="expanded" :aria-controls="panelId" @click="toggle">
              Cómo se lee
            </NeonButton>
          </template>
          <p class="text-soft text-[14px]">{{ gridLegend(type, view) }}</p>
          <p class="text-soft mbs-item text-[14px]">
            El presupuesto del año sale a {{ monthlyPlan(current, viewModel.currency) }} al mes.
          </p>
        </NeonPopover>
      </div>
    </div>

    <div
      :id="`budget-panel-${type}`"
      data-report-block="budget-year"
      role="tabpanel"
      :aria-labelledby="`budget-tab-${type}-button`"
      class="gap-card grid min-w-0"
    >
      <NeonEmptyState v-if="needsCategories" role="status">
        Añade categorías de {{ TYPE_LABEL[type].toLowerCase() }} para planificar este presupuesto.
        <template #action>
          <NeonButton @click="editCategories">Editar categorías</NeonButton>
        </template>
      </NeonEmptyState>

      <template v-else>
        <div role="group" aria-label="Resumen del año" class="grid grid-cols-4" data-budget-summary>
          <div
            v-for="(figure, index) in summary"
            :key="figure.label"
            class="border-line gap-item px-card grid min-w-0 content-start"
            :class="index === 0 ? 'ps-0' : 'border-s'"
          >
            <span class="text-muted text-[14px]">{{ figure.label }}</span>
            <span
              class="font-display text-[22px] font-semibold tracking-[-0.02em] tabular-nums"
              :class="figure.tone ? TONE_TEXT[figure.tone] : 'text-text'"
              >{{ figure.value }}</span
            >
            <span v-if="figure.note" class="text-muted text-[14px]">{{ figure.note }}</span>
          </div>
        </div>

        <p v-if="!hasPlan(current)" class="text-muted text-note">
          Pulsa una categoría para poner su límite.
        </p>

        <NeonBudgetYearMonth
          v-if="view === 'month'"
          :key="`month-${type}-${cursor.month}`"
          :type="type"
          :month="cursor.month"
          :list="monthList"
          :update="updateCell"
          @plan="openPlan"
        />
        <NeonBudgetYearGrid
          v-else
          :key="`grid-${type}-${view}`"
          :type="type"
          :view="view"
          :grid="grid"
          :update="updateCell"
          @plan="openPlan"
        />
      </template>
    </div>

    <NeonBudgetPlanPanel
      v-model:open="planOpen"
      :type="type"
      :row="planRow"
      :year="viewModel.year"
      :current-month="viewModel.currentMonth"
      :save="savePlan"
    />
  </div>
</template>
