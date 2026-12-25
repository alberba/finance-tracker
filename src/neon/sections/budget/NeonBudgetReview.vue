<script setup lang="ts">
import { computed } from 'vue'

import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { monthIndex } from '../../../lib/month'
import NeonButton from '../../ui/NeonButton.vue'
import NeonEmptyState from '../../ui/NeonEmptyState.vue'
import { useNeonBudgetScreens } from './budget-screens'
import { MONTH_INITIALS } from './month-view-model'
import {
  applyRange,
  applyRangeProse,
  barsLabel,
  decisionOptions,
  SKIPS_MONTHS_NOTE,
} from './review-view-model'
import { useReviewSession } from './review-session'

// «Revisar {mes}» in Presupuesto (artboard «Presupuesto · 2560 px»,
// #433): the month that just closed, category by category, with a suggestion
// and a decision (keep, raise or lower) for each, and the summary of the
// changes that «Aplicar cambios» writes from the current month through December.
const screens = useNeonBudgetScreens()
const { formatMoney, currency, currencySymbol } = useMoneyFormatter()
const {
  position,
  categories,
  inOrder,
  showInOrder,
  inOrderShown,
  monthLower,
  from,
  copied,
  totals,
  changes,
  summary,
  skipsMonths,
  applied,
  canApply,
  pick,
  draftOf,
  setDraft,
  isPressed,
  showAmount,
  apply,
  undo,
} = useReviewSession()

// The categories with nothing to decide fold away at the end, unless they went over this month.
const lists = computed(() => [
  {
    key: 'pending',
    folds: false,
    categories: categories.value.filter((c) => !inOrder.value.includes(c)),
  },
  { key: 'in-order', folds: true, categories: inOrderShown.value },
])

function barClass(kind: 'over' | 'closed' | 'normal'): string {
  return kind === 'over' ? 'bg-loss' : kind === 'closed' ? 'bg-soft' : 'bg-neutral-bar'
}
</script>

<template>
  <div class="gap-card grid min-w-0">
    <button
      type="button"
      class="text-text rounded-pill outline-accent -ms-sibling gap-item ps-sibling pe-group inline-flex min-h-11 items-center self-start text-sm font-extrabold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2"
      @click="screens.go('month')"
    >
      <svg
        width="18"
        height="18"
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
      Este mes
    </button>

    <header class="gap-item grid min-w-0">
      <h1
        id="budget-title"
        tabindex="-1"
        class="font-display text-[clamp(30px,3.2cqi,44px)] leading-[1.1] font-bold tracking-[-0.03em] outline-none"
      >
        {{ position ? `Revisar ${monthLower}` : 'Revisar el mes' }}
      </h1>
      <p v-if="categories.length" class="text-soft text-base">
        <b class="text-text font-display font-semibold">{{ formatMoney(summary.spent) }}</b> de
        {{ formatMoney(summary.planned) }} ·
        <span :class="summary.overBudget && 'text-loss'">{{ summary.gap }}</span>
        <template v-if="summary.over.length">
          · Se {{ summary.over.length === 1 ? 'pasó' : 'pasaron' }}: {{ summary.over.join(', ') }}
        </template>
      </p>
      <p v-if="position && !from" class="text-soft text-base">
        Es un año ya cerrado: no queda ningún mes al que aplicar cambios.
      </p>
    </header>

    <NeonEmptyState v-if="!position || !categories.length">
      {{
        position
          ? `No hay categorías con presupuesto en ${monthLower}: no hay nada que revisar.`
          : 'Aún no ha cerrado ningún mes de este año: no hay nada que revisar.'
      }}
    </NeonEmptyState>

    <template v-else>
      <div class="gap-card grid min-w-0 grid-cols-[minmax(0,1fr)_400px] items-start">
        <div class="gap-sibling grid min-w-0">
          <template v-for="list in lists" :key="list.key">
            <button
              v-if="list.folds && inOrder.length"
              type="button"
              class="text-text outline-accent gap-sibling px-card flex min-h-14 items-center justify-between text-[16px] font-extrabold focus-visible:outline-2 focus-visible:-outline-offset-2"
              :aria-expanded="showInOrder"
              @click="showInOrder = !showInOrder"
            >
              <span>{{ inOrder.length }} en orden</span>
              <span class="text-muted text-[14px] font-bold">{{
                showInOrder ? 'Ocultar' : 'Ver'
              }}</span>
            </button>
            <ol v-if="list.categories.length" class="gap-sibling m-0 grid min-w-0 list-none p-0">
              <li
                v-for="category in list.categories"
                :key="category.categoryId"
                class="bg-panel border-line rounded-card gap-x-card gap-y-group p-card grid min-w-0 grid-cols-[minmax(200px,260px)_minmax(0,1fr)_minmax(300px,340px)] items-center border"
              >
                <div class="gap-bond grid min-w-0">
                  <h2 class="text-lg font-extrabold">{{ category.category }}</h2>
                  <span class="gap-x-item gap-y-bond flex flex-wrap items-baseline">
                    <span class="font-display text-[22px] font-semibold tracking-[-0.02em]">{{
                      formatMoney(category.actual)
                    }}</span>
                    <span class="text-muted text-sm">de {{ formatMoney(category.plan) }}</span>
                  </span>
                  <span
                    class="text-sm font-extrabold"
                    :class="category.overBudget ? 'text-loss' : 'text-muted'"
                    >{{ category.deviation }}</span
                  >
                </div>

                <div
                  role="img"
                  :aria-label="barsLabel(category, monthLower, currency)"
                  class="gap-item grid min-w-0"
                >
                  <div class="gap-bond relative flex h-[52px] items-end" aria-hidden="true">
                    <span
                      v-for="bar in category.bars"
                      :key="bar.month"
                      class="min-h-0.5 flex-1 rounded-t-[3px]"
                      :class="barClass(bar.kind)"
                      :style="{ height: `${bar.height}%` }"
                    />
                    <span
                      class="border-faint absolute inset-x-0 border-t border-dashed"
                      :style="{ bottom: `${category.planLine}%` }"
                    />
                  </div>
                  <div class="text-faint gap-bond flex text-[11px] font-bold" aria-hidden="true">
                    <span
                      v-for="bar in category.bars"
                      :key="bar.month"
                      class="flex-1 text-center"
                      >{{ MONTH_INITIALS[monthIndex(bar.month)] }}</span
                    >
                  </div>
                </div>

                <div class="gap-sibling grid min-w-0">
                  <div
                    role="group"
                    :aria-label="`Qué hacer con el presupuesto de ${category.category}`"
                    class="bg-panel2 rounded-pill gap-bond p-bond flex"
                  >
                    <button
                      v-for="option in decisionOptions(category)"
                      :key="option.mode"
                      type="button"
                      :aria-pressed="isPressed(category, option.mode)"
                      class="rounded-pill outline-accent px-item min-h-9 min-w-0 flex-1 text-sm font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2"
                      :class="
                        isPressed(category, option.mode) ? 'bg-sel-bg text-sel-text' : 'text-soft'
                      "
                      @click="pick(category, option.mode)"
                    >
                      {{ option.label }}
                    </button>
                  </div>
                  <label
                    v-if="showAmount(category)"
                    class="text-muted gap-item grid text-[13px] font-bold"
                  >
                    <span>Nuevo presupuesto</span>
                    <span class="gap-item flex items-center">
                      <input
                        type="text"
                        inputmode="decimal"
                        :value="draftOf(category)"
                        class="border-ctrl-line bg-panel text-text font-display outline-accent px-group min-h-[46px] w-full min-w-0 flex-1 rounded-[14px] border text-end text-base font-semibold tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2"
                        @input="setDraft(category, ($event.target as HTMLInputElement).value)"
                      />
                      <span aria-hidden="true" class="text-muted text-base">{{
                        currencySymbol
                      }}</span>
                    </span>
                  </label>
                  <span v-if="category.suggestion.text" class="text-muted text-[13px]">{{
                    category.suggestion.text
                  }}</span>
                </div>
              </li>
            </ol>
          </template>
        </div>

        <aside
          aria-labelledby="review-summary-title"
          class="bg-panel border-line rounded-card top-card gap-group p-card sticky grid min-w-0 border"
        >
          <h2 id="review-summary-title" class="text-lg font-extrabold">
            <template v-if="from">Cambios para {{ applyRange(position) }}</template>
            <template v-else>Cambios</template>
          </h2>
          <p class="text-muted text-sm" aria-live="polite">
            {{ totals.reviewed }} de {{ totals.total }} revisadas<template v-if="!changes.length">
              · sin cambios</template
            >
          </p>
          <ul v-if="changes.length" class="m-0 list-none p-0">
            <li
              v-for="change in changes"
              :key="change.categoryId"
              class="border-line gap-sibling py-sibling flex min-h-11 items-baseline justify-between border-t"
            >
              <span class="min-w-0 text-[15px] font-bold">{{ change.category }}</span>
              <span class="text-soft shrink-0 text-sm">{{ change.text }}</span>
            </li>
          </ul>
          <div
            v-if="changes.length"
            class="bg-panel2 gap-item px-group py-sibling grid rounded-[18px]"
          >
            <div class="gap-sibling flex items-baseline justify-between">
              <span class="text-soft text-sm">Presupuesto mensual</span>
              <span class="text-muted text-sm">{{ formatMoney(totals.planBefore) }} →</span>
            </div>
            <span class="font-display text-end text-[30px] font-semibold tracking-[-0.02em]">{{
              formatMoney(totals.planAfter)
            }}</span>
          </div>
          <p v-if="skipsMonths" class="text-muted text-sm">{{ SKIPS_MONTHS_NOTE }}</p>
          <p v-if="copied.length" class="text-muted text-sm">
            Al aplicar, se copia también el plan de {{ position.year }}.
          </p>
          <NeonButton v-if="from" variant="primary" :disabled="!canApply" @click="apply">
            Aplicar cambios
          </NeonButton>
          <div
            v-if="applied && from"
            role="status"
            class="gap-sibling flex items-center justify-between"
          >
            <span class="text-sm font-bold">Aplicado {{ applyRangeProse(position) }}.</span>
            <NeonButton @click="undo">Deshacer</NeonButton>
          </div>
        </aside>
      </div>
    </template>
  </div>
</template>
