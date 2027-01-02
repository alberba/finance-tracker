<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'

import { useToday } from '../../../composables/useToday'
import NeonButton from '../../ui/NeonButton.vue'
import NeonEmptyState from '../../ui/NeonEmptyState.vue'
import NeonBudgetCategoryPopover from './NeonBudgetCategoryPopover.vue'
import NeonBudgetSpendChart from './NeonBudgetSpendChart.vue'
import NeonCents from './NeonCents.vue'
import { ICON_PREPARE, ICON_REVIEW, useMonthCover } from './month-session'
import {
  categoryAria,
  daysText,
  isWarning,
  monthKicker,
  paceMarkLabel,
  STATUS_LABEL,
} from './month-view-model'

// «Este mes», the cover of Presupuesto: every category's budget in one
// ledger, tightest first, with today's pace marked; beside it, what is left to
// spend, the two things to do this month (review the month just closed, prepare
// the next one) and the month's spending day by day. A category opens its
// detail, month by month.
const {
  viewModel,
  position,
  categories,
  unbudgeted,
  hero,
  chart,
  monthName,
  inMonth,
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
const today = useToday()

// A category opens its detail in a popover beside its row; the same row closes it.
const cover = useTemplateRef<HTMLElement>('cover')
const anchor = computed(() => {
  const category = categories.value.find((candidate) => candidate.categoryId === openCategory.value)
  return category
    ? (cover.value?.querySelector<HTMLElement>(
        `[data-budget-category="${CSS.escape(category.category)}"]`,
      ) ?? null)
    : null
})
function toggleCategory(categoryId: string): void {
  if (openCategory.value === categoryId) detailOpen.value = false
  else showCategory(categoryId)
}

// Tightest first: over, out of budget, then by the share of the budget still free.
const sortedCategories = computed(() =>
  categories.value.toSorted((a, b) => a.left / a.plan - b.left / b.plan),
)
</script>

<template>
  <header
    class="motion-safe:animate-rise gap-x-card gap-y-sibling flex flex-wrap items-end justify-between"
  >
    <div class="gap-item grid min-w-0">
      <p class="text-muted text-label tracking-label font-extrabold uppercase">
        {{ monthKicker(position) }}
      </p>
      <h1
        id="budget-title"
        tabindex="-1"
        class="font-display text-[clamp(30px,3.2cqi,44px)] leading-[1.1] font-bold tracking-[-0.03em] outline-none"
      >
        Presupuesto
      </h1>
    </div>
    <NeonButton @click="screens.go('year')">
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
        <path d="M4 5h16v14H4zM4 10h16M4 14.5h16M9.3 5v14M14.6 5v14" />
      </svg>
      Ver el año
    </NeonButton>
  </header>

  <div
    ref="cover"
    class="gap-card relative grid min-w-0 items-start @min-[1100px]:grid-cols-[minmax(0,1fr)_minmax(340px,420px)]"
  >
    <section
      data-report-block="budget-categories"
      aria-labelledby="budget-categories-title"
      class="bg-panel border-line motion-safe:animate-rise gap-group p-card @container grid min-w-0 rounded-[22px] border motion-safe:[animation-delay:70ms]"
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

      <div
        v-else
        class="grid min-w-0 grid-cols-[minmax(0,1.1fr)_auto_minmax(0,1fr)_auto] @max-[640px]:grid-cols-[minmax(0,1fr)_auto]"
      >
        <div
          class="text-muted text-label tracking-label px-sibling pbe-sibling col-span-full grid grid-cols-subgrid font-extrabold uppercase"
          aria-hidden="true"
        >
          <span>Categoría</span>
          <span class="@max-[640px]:hidden">Gastado</span>
          <span class="@max-[640px]:hidden">Raya: {{ paceMarkLabel(position, today) }}</span>
          <span class="text-end">Queda</span>
        </div>
        <ul class="col-span-full grid grid-cols-subgrid">
          <li
            v-for="category in sortedCategories"
            :key="category.categoryId"
            class="border-line col-span-full grid grid-cols-subgrid border-t"
          >
            <button
              type="button"
              class="text-text outline-accent hover:bg-panel2 -mx-sibling px-card py-item col-span-full my-px grid min-h-16 grid-cols-subgrid items-center rounded-[14px] text-start focus-visible:outline-2 focus-visible:-outline-offset-2 motion-safe:transition-[scale,background-color] motion-safe:duration-140 motion-safe:active:scale-[0.985]"
              :class="openCategory === category.categoryId && 'bg-panel2'"
              aria-haspopup="dialog"
              :aria-expanded="openCategory === category.categoryId"
              :aria-label="categoryAria(category, currency)"
              :data-budget-category="category.category"
              @click="toggleCategory(category.categoryId)"
            >
              <span class="grid min-w-0">
                <span class="truncate text-[16px] font-bold">{{ category.category }}</span>
                <span
                  v-if="isWarning(category.status)"
                  class="text-loss text-[13px] font-bold"
                  data-budget-status
                  >{{ STATUS_LABEL[category.status] }}</span
                >
              </span>
              <span class="text-muted pe-card text-[14px] whitespace-nowrap @max-[640px]:hidden">
                <b
                  class="font-display text-[15px] font-semibold"
                  :class="category.spent > 0 ? 'text-soft' : 'text-muted'"
                  >{{ formatMoney(category.spent) }}</b
                >
                de {{ formatMoney(category.plan) }}
              </span>
              <span
                class="bg-line rounded-pill me-card relative block h-1.5 @max-[640px]:hidden"
                aria-hidden="true"
              >
                <span
                  class="rounded-pill absolute inset-y-0 start-0"
                  :class="category.status === 'over' ? 'bg-loss' : 'bg-neutral-bar'"
                  :style="{ width: `${category.fill}%` }"
                ></span>
                <span
                  class="bg-text -inset-y-bond absolute -ms-px w-0.5 rounded-[1px]"
                  :style="{ insetInlineStart: `${category.tick}%` }"
                ></span>
              </span>
              <span
                class="font-display text-end text-[18px] font-semibold tracking-[-0.02em] whitespace-nowrap"
                :class="category.left < 0 ? 'text-loss' : 'text-text'"
                data-budget-left
                >{{ formatMoney(category.left) }}</span
              >
            </button>
          </li>
        </ul>
      </div>

      <p v-if="unbudgeted.length" class="text-muted text-[14px]">
        Sin presupuesto {{ inMonth }}: {{ unbudgeted.join(', ') }}.
      </p>
    </section>

    <div class="gap-card grid min-w-0">
      <section
        data-report-block="budget-remaining"
        :aria-label="`Lo que queda ${inMonth}`"
        class="bg-panel border-line motion-safe:animate-rise gap-group p-card grid min-w-0 rounded-[22px] border motion-safe:[animation-delay:140ms]"
      >
        <div class="gap-bond grid min-w-0">
          <span class="text-muted text-[14px]">Libre para gastar hasta el {{ position.days }}</span>
          <span
            class="font-display text-[56px] leading-[1.05] font-bold tracking-[-0.035em]"
            data-budget-free
          >
            <NeonCents :text="formatMoney(hero.free)" />
          </span>
          <span v-if="hero.perDay !== null" class="text-soft text-[15px]">
            ≈ <b class="text-text font-extrabold">{{ formatMoney(hero.perDay) }}</b> al día en
            {{ daysText(hero.daysLeft) }}
          </span>
          <span class="text-muted text-[14px]">de {{ formatMoney(hero.planned) }} previstos</span>
        </div>
      </section>

      <div
        v-if="entries.length"
        role="group"
        aria-label="Para hacer este mes"
        class="bg-panel border-line motion-safe:animate-rise gap-bond p-item grid min-w-0 rounded-[22px] border motion-safe:[animation-delay:210ms]"
      >
        <div v-for="entry in entries" :key="entry.key" class="gap-bond flex min-w-0 items-center">
          <button
            type="button"
            class="text-text outline-accent hover:bg-panel2 gap-group px-sibling py-item grid min-h-16 min-w-0 flex-auto grid-cols-[auto_minmax(0,1fr)_auto] items-center rounded-2xl text-start focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-140 motion-safe:active:scale-[0.97]"
            @click="entry.open"
          >
            <span
              class="bg-panel2 grid size-10 place-items-center rounded-full"
              :class="entry.done ? 'text-muted' : 'text-text'"
              aria-hidden="true"
            >
              <svg
                class="size-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path :d="entry.key === 'review' ? ICON_REVIEW : ICON_PREPARE" />
              </svg>
            </span>
            <span class="gap-bond grid min-w-0">
              <span
                class="gap-item flex min-w-0 items-center text-[17px] font-extrabold"
                :class="entry.done ? 'text-soft' : 'text-text'"
              >
                <template v-if="entry.pending">
                  <span
                    class="bg-accent size-[7px] flex-none rounded-full"
                    aria-hidden="true"
                  ></span>
                  <span class="sr-only">Pendiente:</span>
                </template>
                <span class="truncate">{{ entry.title }}</span>
              </span>
              <span v-if="entry.teaser" class="text-muted text-[14px]">
                {{ entry.teaser }}
              </span>
            </span>
            <svg
              class="text-faint size-[18px]"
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
          <button
            v-if="entry.undo"
            type="button"
            class="text-muted outline-accent px-item min-h-11 flex-none text-[13px] font-bold underline underline-offset-4 focus-visible:outline-2"
            :aria-label="entry.undoLabel"
            @click="entry.undo"
          >
            Deshacer
          </button>
        </div>
      </div>

      <NeonBudgetSpendChart
        :chart="chart"
        :month="monthName"
        :day="position.day"
        class="motion-safe:animate-rise motion-safe:[animation-delay:280ms]"
      />
    </div>

    <NeonBudgetCategoryPopover
      v-model:open="detailOpen"
      :detail="detail"
      :year="viewModel.year"
      :anchor="anchor"
    />
  </div>
</template>
