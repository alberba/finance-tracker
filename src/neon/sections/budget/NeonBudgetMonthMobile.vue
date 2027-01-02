<script setup lang="ts">
import { computed, nextTick } from 'vue'

import { useToday } from '../../../composables/useToday'
import { recoverFocus } from '../../../lib/client/focus'
import { formatMonthOfYear } from '../../../lib/format'
import NeonButton from '../../ui/NeonButton.vue'
import NeonEmptyState from '../../ui/NeonEmptyState.vue'
import NeonBudgetCategoryDetail from './NeonBudgetCategoryDetail.vue'
import NeonBudgetSpendChart from './NeonBudgetSpendChart.vue'
import NeonCents from './NeonCents.vue'
import { ICON_PREPARE, ICON_REVIEW, useMonthCover } from './month-session'
import { categoryAria, figureEms, isWarning, STATUS_LABEL } from './month-view-model'
import { closeVerdict, SKIPS_MONTHS_NOTE, suggestionLine } from './review-view-model'
import { useReviewSession } from './review-session'

// «Este mes» in the mobile frame (artboard «Presupuesto · móvil · Pixel 10»,
// #434): the month's spending first, then what to do about the months around
// it (the close card, the review, the next month and the year as round
// actions), what is left and each category as a row with its ring. The same
// data as the desktop cover; only the composition changes.
const {
  viewModel,
  position,
  categories,
  unbudgeted,
  hero,
  chart,
  monthName,
  inMonth,
  reviewable,
  entries,
  copyLabel,
  copyPlan,
  openCategory,
  detailOpen,
  showCategory,
  detail,
  formatMoney,
  currency,
  screens,
} = useMonthCover()
const review = useReviewSession()
const today = useToday()
const closedName = computed(() => {
  const closed = review.position.value
  return closed ? formatMonthOfYear(closed.closed, closed.year, today.value) : ''
})

const RING = 2 * Math.PI * 21
const ICON_YEAR = 'M4 5h16v14H4zM4 10h16M4 14.5h16M9.3 5v14M14.6 5v14'

// The close card offers the suggestions of the closed month still to accept. Without a plan in
// some month of the new year, accepting them would also copy last year's: «Revisar» says so before.
const closing = computed(() =>
  reviewable.value &&
  review.position.value &&
  !review.applied.value &&
  review.acceptable.value.length
    ? {
        kicker: `${closedName.value} cerrado`,
        verdict: closeVerdict(review.categories.value, review.monthName.value, currency.value),
        line: suggestionLine(review.acceptable.value, currency.value),
        skipsMonths: review.acceptable.value.some((category) => category.skipsMonths),
      }
    : null,
)
// Accepting and undoing swap the card for the other one, and its button goes with it.
async function settle(act: () => Promise<void>): Promise<void> {
  await act()
  void nextTick(() => recoverFocus())
}
const reviewed = computed(() => (review.applied.value ? screens.reviewed : null))

const actions = computed(() => [
  ...entries.value.map((entry) => ({
    key: entry.key,
    label: entry.title,
    icon: entry.key === 'review' ? ICON_REVIEW : ICON_PREPARE,
    pending: entry.pending,
    done: entry.done,
    open: entry.open,
  })),
  {
    key: 'year',
    label: 'Ver el año',
    icon: ICON_YEAR,
    pending: false,
    done: false,
    open: () => screens.go('year'),
  },
])

function dash(fill: number): string {
  return `${(fill / 100) * RING} ${RING}`
}
</script>

<template>
  <h1 id="budget-title" tabindex="-1" class="sr-only">Presupuesto</h1>

  <NeonBudgetSpendChart bare :chart="chart" :month="monthName" :day="position.day" />

  <section
    v-if="closing"
    data-report-block="budget-review"
    aria-label="Cierre del mes"
    class="bg-panel border-line gap-group p-group grid min-w-0 grid-cols-[minmax(0,1fr)] rounded-[22px] border"
  >
    <div class="gap-item grid">
      <span
        class="text-accent-text text-label tracking-label gap-item flex items-center font-extrabold uppercase"
      >
        <span class="bg-accent size-[7px] rounded-full" aria-hidden="true"></span>
        {{ closing.kicker }}
      </span>
      <span class="font-display text-[20px] leading-[1.25] font-semibold tracking-[-0.02em]">
        {{ closing.verdict }}
      </span>
      <span class="text-soft text-[15px]">{{ closing.line }}</span>
      <span v-if="closing.skipsMonths" class="text-muted text-[13px]">{{ SKIPS_MONTHS_NOTE }}</span>
    </div>
    <div class="gap-sibling flex flex-wrap">
      <NeonButton class="flex-1" @click="screens.go('review')">Revisar</NeonButton>
      <NeonButton
        v-if="review.from.value && !review.copied.value.length"
        class="flex-1"
        variant="primary"
        @click="settle(review.acceptAll)"
        >Aceptar</NeonButton
      >
    </div>
  </section>
  <div
    v-else-if="reviewed"
    role="status"
    class="bg-panel border-line gap-sibling p-group flex items-center justify-between rounded-[22px] border"
  >
    <span class="gap-bond grid min-w-0">
      <span class="text-[15px] font-extrabold">{{ review.monthName.value }} revisado</span>
      <span class="text-muted text-[13px]">{{ reviewed.summary }}</span>
    </span>
    <button
      type="button"
      class="text-muted outline-accent px-item min-h-11 flex-none text-[14px] font-bold underline underline-offset-4 focus-visible:outline-2"
      :aria-label="`Deshacer la revisión de ${review.monthName.value.toLowerCase()}`"
      @click="settle(review.undo)"
    >
      Deshacer
    </button>
  </div>

  <div role="group" :aria-label="`Para hacer ${inMonth}`" class="gap-item grid grid-cols-3">
    <button
      v-for="action in actions"
      :key="action.key"
      type="button"
      class="text-text outline-accent gap-item py-bond grid min-h-11 justify-items-center rounded-2xl focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-140 motion-safe:active:scale-[0.97]"
      @click="action.open"
    >
      <span
        class="bg-panel border-line relative grid size-[56px] place-items-center rounded-full border"
        :class="action.done ? 'text-muted' : 'text-text'"
      >
        <svg
          class="size-[22px]"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path :d="action.icon" />
        </svg>
        <span
          v-if="action.pending"
          class="bg-accent ring-bg absolute top-[4px] right-[4px] size-[12px] rounded-full ring-[3px]"
          aria-hidden="true"
        ></span>
      </span>
      <span v-if="action.pending" class="sr-only">Pendiente:</span>
      <span
        class="text-center text-[13px] leading-[1.2] font-extrabold"
        :class="action.done ? 'text-soft' : 'text-text'"
        >{{ action.label }}</span
      >
    </button>
  </div>

  <section
    data-report-block="budget-remaining"
    :aria-label="`Lo que queda ${inMonth}`"
    class="grid min-w-0 grid-cols-2"
  >
    <!-- An amount too long for its column is set smaller, not over the one beside it. -->
    <div class="gap-bond pe-sibling @container grid min-w-0">
      <span class="text-muted text-[14px]">Libre hasta el {{ position.days }}</span>
      <span
        class="font-display text-[length:min(38px,(100cqi+var(--spacing-sibling))/var(--figure-ems))] leading-[1.05] font-bold tracking-[-0.035em]"
        :style="{ '--figure-ems': figureEms(formatMoney(hero.free), 0.42) }"
        data-budget-free
      >
        <NeonCents :text="formatMoney(hero.free)" />
      </span>
    </div>
    <div class="border-line gap-item ps-group @container grid min-w-0 content-center border-s">
      <span class="text-muted text-[14px]">Gastado {{ inMonth }}</span>
      <span
        class="font-display text-[length:min(22px,100cqi/var(--figure-ems))] font-semibold tracking-[-0.02em]"
        :style="{ '--figure-ems': figureEms(formatMoney(chart.total)) }"
      >
        {{ formatMoney(chart.total) }}
      </span>
      <span class="text-muted text-[13px]">de {{ formatMoney(hero.planned) }} previstos</span>
    </div>
  </section>

  <section
    data-report-block="budget-categories"
    aria-labelledby="budget-categories-title"
    class="gap-group grid min-w-0"
  >
    <h2 id="budget-categories-title" class="text-[18px] font-extrabold">Por categoría</h2>

    <NeonEmptyState v-if="!categories.length">
      Aún no hay presupuesto de gastos para {{ monthName }}.
      <template v-if="!copyLabel">Fija el límite de cada categoría en el año.</template>
      <template #action>
        <NeonButton v-if="copyLabel" @click="copyPlan">{{ copyLabel }}</NeonButton>
        <NeonButton v-else @click="screens.go('year')">Ver el año</NeonButton>
      </template>
    </NeonEmptyState>

    <ul v-else class="grid">
      <li v-for="category in categories" :key="category.categoryId" class="border-line border-t">
        <button
          type="button"
          class="text-text outline-accent gap-sibling py-item grid min-h-16 w-full grid-cols-[40px_minmax(0,1fr)_auto] items-center text-start focus-visible:outline-2 focus-visible:-outline-offset-2 motion-safe:transition-transform motion-safe:duration-140 motion-safe:active:scale-[0.99] @max-[16rem]:grid-cols-[40px_minmax(0,1fr)]"
          aria-haspopup="dialog"
          :aria-expanded="openCategory === category.categoryId"
          :aria-label="categoryAria(category, currency)"
          :data-budget-category="category.category"
          @click="showCategory(category.categoryId)"
        >
          <span class="relative grid size-[40px] place-items-center" aria-hidden="true">
            <svg
              class="absolute inset-0 -rotate-90"
              width="40"
              height="40"
              viewBox="0 0 48 48"
              fill="none"
            >
              <circle class="stroke-grid" cx="24" cy="24" r="21" stroke-width="4" />
              <circle
                :class="category.status === 'over' ? 'stroke-loss' : 'stroke-neutral-bar'"
                cx="24"
                cy="24"
                r="21"
                stroke-width="4"
                stroke-linecap="round"
                :stroke-dasharray="dash(category.fill)"
              />
            </svg>
            <span class="font-display text-soft text-[15px] font-semibold">{{
              category.category.charAt(0).toUpperCase()
            }}</span>
          </span>
          <span class="gap-bond grid min-w-0">
            <span
              class="truncate text-[16px] font-bold @max-[16rem]:wrap-anywhere @max-[16rem]:whitespace-normal"
              >{{ category.category }}</span
            >
            <span
              class="text-[13px] font-bold"
              :class="isWarning(category.status) ? 'text-loss' : 'text-muted'"
              data-budget-status
            >
              {{ STATUS_LABEL[category.status] }}
            </span>
          </span>
          <span class="gap-bond grid justify-items-end @max-[16rem]:col-start-2">
            <span
              class="font-display text-[16px] font-semibold"
              :class="category.left < 0 ? 'text-loss' : 'text-text'"
              data-budget-left
            >
              {{ formatMoney(Math.abs(category.left)) }}
            </span>
            <span class="text-muted text-[12px]">
              {{ category.left < 0 ? 'por encima' : 'libres' }} de {{ formatMoney(category.plan) }}
            </span>
          </span>
        </button>
      </li>
    </ul>

    <p v-if="unbudgeted.length" class="text-muted text-[14px]">
      Sin presupuesto {{ inMonth }}: {{ unbudgeted.join(', ') }}.
    </p>
  </section>

  <NeonBudgetCategoryDetail v-model:open="detailOpen" :detail="detail" :year="viewModel.year" />
</template>
