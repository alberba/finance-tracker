<script setup lang="ts">
import { computed, ref } from 'vue'

import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { monthIndex } from '../../../lib/month'
import NeonButton from '../../ui/NeonButton.vue'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'
import NeonEmptyState from '../../ui/NeonEmptyState.vue'
import { useNeonBudgetScreens } from './budget-screens'
import { MONTH_INITIALS } from './month-view-model'
import { useReviewSession } from './review-session'
import {
  applyRangeProse,
  barsLabel,
  decisionOptions,
  SKIPS_MONTHS_NOTE,
  decisionAmount,
  suggestionChange,
  type ReviewCategory,
} from './review-view-model'

// «Revisar {mes}» in the mobile frame (artboard «Presupuesto · móvil · Pixel
// 10», #434): how the closed month ended, one card per category whose budget
// the suggestions would change (leave it or accept it, or open it to choose),
// the ones that went over anyway as rows, the ones in order folded away, and «Aplicar» docked at the bottom.
// The decisions and what applying writes are the desktop screen's.
const screens = useNeonBudgetScreens()
const { formatMoney, currency, currencySymbol } = useMoneyFormatter()
const review = useReviewSession()
const {
  position,
  categories,
  exceptions,
  overspent,
  inOrder,
  showInOrder,
  inOrderShown,
  monthName,
  monthLower,
  from,
  copied,
  totals,
  canApply,
  decisions,
} = review

const rowLists = computed(() => [
  { key: 'overspent', folds: false, categories: overspent.value },
  { key: 'in-order', folds: true, categories: inOrderShown.value },
])
const sheetCategoryId = ref<string | null>(null)
const sheetOpen = computed({
  get: () => sheetCategoryId.value !== null,
  set: (open) => {
    if (!open) sheetCategoryId.value = null
  },
})
// The sheet keeps the last category while it slides out.
const shown = ref<ReviewCategory | null>(null)

function openSheet(category: ReviewCategory): void {
  shown.value = category
  sheetCategoryId.value = category.categoryId
}

const verdict = computed(() => {
  const plan = categories.value.reduce((sum, category) => sum + category.plan, 0)
  const diff = categories.value.reduce((sum, category) => sum + category.diff, 0)
  const under = diff < -0.005
  const over = diff > 0.005
  return {
    figure: formatMoney(Math.abs(diff)),
    note: `${under ? 'por debajo de' : over ? 'por encima de' : 'en'} los ${formatMoney(plan)} presupuestados`,
    tone: over ? 'text-loss' : under ? 'text-gain' : 'text-text',
  }
})

function decided(category: ReviewCategory): string | null {
  const decision = decisions[category.categoryId]
  if (!decision) return null
  if (decision.mode === 'keep') return `Se queda en ${formatMoney(category.plan)}`
  return `${formatMoney(category.plan)} → ${formatMoney(decisionAmount(category, decision))}`
}

function barClass(kind: 'over' | 'closed' | 'normal'): string {
  return kind === 'over' ? 'bg-loss' : kind === 'closed' ? 'bg-soft' : 'bg-neutral-bar'
}

async function apply(): Promise<void> {
  if (await review.apply()) screens.go('month')
}

function accept(category: ReviewCategory): void {
  review.pick(category, category.suggestion.mode)
}

const segment =
  'rounded-pill outline-accent pointer-coarse:min-h-11 min-h-9 min-w-0 flex-1 px-item text-sm font-extrabold focus-visible:outline-2 focus-visible:-outline-offset-2'
</script>

<template>
  <div class="gap-group grid min-w-0">
    <div class="gap-sibling flex min-w-0 items-center">
      <button
        type="button"
        class="border-ctrl-line text-text outline-accent grid size-11 flex-none place-items-center rounded-full border focus-visible:outline-2 focus-visible:outline-offset-2"
        aria-label="Volver a este mes"
        @click="screens.go('month')"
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
          <path d="M19 12H5M11 6l-6 6 6 6" />
        </svg>
      </button>
      <h1
        id="budget-title"
        tabindex="-1"
        class="font-display text-[22px] leading-[1.15] font-bold tracking-[-0.03em] outline-none"
      >
        {{ position ? `Revisar ${monthLower}` : 'Revisar el mes' }}
      </h1>
    </div>

    <NeonEmptyState v-if="!position || !categories.length">
      {{
        position
          ? `No hay categorías con presupuesto en ${monthLower}: no hay nada que revisar.`
          : 'Aún no ha cerrado ningún mes de este año: no hay nada que revisar.'
      }}
    </NeonEmptyState>

    <template v-else>
      <div class="gap-bond ps-bond grid">
        <span
          class="font-display text-[38px] leading-[1.05] font-bold tracking-[-0.035em]"
          :class="verdict.tone"
          >{{ verdict.figure }}</span
        >
        <span class="text-muted text-[15px]">{{ verdict.note }}</span>
        <p v-if="!from" class="text-muted mbs-bond text-[14px]">
          Es un año ya cerrado: no queda ningún mes al que aplicar cambios.
        </p>
        <p v-else class="text-muted mbs-bond text-[14px]">
          <template v-if="copied.length">
            {{ position.applyYear }} empezará con el plan de {{ position.year }} y estos cambios.
          </template>
          <template v-else>Los cambios se aplican {{ applyRangeProse(position) }}.</template>
        </p>
      </div>

      <ul class="gap-sibling grid">
        <li
          v-for="category in exceptions"
          :key="category.categoryId"
          class="bg-panel border-line p-group grid rounded-[22px] border"
        >
          <button
            type="button"
            class="text-text outline-accent gap-bond grid min-h-11 rounded-2xl text-start focus-visible:outline-2 focus-visible:outline-offset-4"
            aria-haspopup="dialog"
            @click="openSheet(category)"
          >
            <span class="gap-item flex items-center justify-between text-[18px] font-extrabold">
              <span>{{ category.category }}</span>
              <svg
                class="text-muted size-[18px] flex-none"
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
            </span>
            <span class="font-display text-[22px] font-semibold tracking-[-0.02em]">
              {{ suggestionChange(category, currency) }}
            </span>
            <span class="text-muted text-[14px]">
              {{ monthName }}: {{ formatMoney(category.actual) }}
            </span>
          </button>

          <div
            v-if="!decided(category)"
            role="group"
            :aria-label="`Qué hacer con el presupuesto de ${category.category}`"
            class="bg-panel2 rounded-pill gap-bond p-bond mbs-sibling flex"
          >
            <button
              type="button"
              :class="[segment, 'text-soft']"
              :aria-label="`Dejar el presupuesto de ${category.category}`"
              @click="review.pick(category, 'keep')"
            >
              Dejar
            </button>
            <button
              type="button"
              :class="[segment, 'text-soft']"
              :aria-label="`Aceptar la sugerencia para ${category.category}`"
              @click="accept(category)"
            >
              Aceptar
            </button>
          </div>
          <div
            v-else
            role="status"
            class="border-line mbs-sibling gap-sibling pbs-item flex items-center justify-between border-t"
          >
            <span class="text-accent-text text-[15px] font-extrabold">{{ decided(category) }}</span>
            <button
              type="button"
              class="text-muted outline-accent px-bond min-h-11 flex-none text-[14px] font-bold underline underline-offset-4 focus-visible:outline-2"
              :aria-label="`Cambiar la decisión sobre ${category.category}`"
              @click="review.reopen(category)"
            >
              Cambiar
            </button>
          </div>
          <p
            v-if="category.skipsMonths && review.showAmount(category)"
            class="text-muted text-[13px]"
          >
            {{ SKIPS_MONTHS_NOTE }}
          </p>
        </li>
      </ul>

      <section v-for="list in rowLists" :key="list.key" class="grid empty:hidden">
        <button
          v-if="list.folds && inOrder.length"
          type="button"
          class="text-text outline-accent gap-sibling flex min-h-14 items-center justify-between text-[16px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2"
          :aria-expanded="showInOrder"
          @click="showInOrder = !showInOrder"
        >
          <span>{{ inOrder.length }} en orden</span>
          <span class="text-muted text-[14px] font-bold">{{
            showInOrder ? 'Ocultar' : 'Ver'
          }}</span>
        </button>
        <ol v-if="list.categories.length" class="grid">
          <li
            v-for="category in list.categories"
            :key="category.categoryId"
            class="border-line border-t"
          >
            <button
              type="button"
              class="text-text outline-accent gap-sibling py-item grid min-h-15 w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center text-start focus-visible:outline-2 focus-visible:-outline-offset-2"
              aria-haspopup="dialog"
              @click="openSheet(category)"
            >
              <span class="gap-bond grid min-w-0">
                <span class="text-[15px] font-bold">{{ category.category }}</span>
                <span
                  class="text-[13px] font-bold"
                  :class="category.overBudget ? 'text-loss' : 'text-muted'"
                  >{{ category.deviation }}</span
                >
              </span>
              <span class="text-muted text-[13px] font-extrabold">
                {{ decided(category) ?? 'Por revisar' }}
              </span>
              <svg
                class="text-muted size-[18px] flex-none"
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
          </li>
        </ol>
      </section>

      <div
        data-bottom-dock
        class="bg-panel border-line shadow-float gap-sibling py-sibling ps-group pe-sibling sticky bottom-[calc(96px+env(safe-area-inset-bottom,0px))] z-20 flex items-center rounded-[20px] border"
      >
        <div class="grid min-w-0 flex-1">
          <span class="text-muted text-[12px] font-bold">Presupuesto mensual</span>
          <span class="font-display text-[20px] font-semibold tracking-[-0.02em]">
            {{ formatMoney(totals.planAfter) }}
          </span>
        </div>
        <NeonButton variant="primary" :disabled="!canApply" @click="apply">Aplicar</NeonButton>
      </div>
    </template>
  </div>

  <NeonDetailPanel v-model:open="sheetOpen" :title="shown?.category ?? ''" :kicker="monthName">
    <template v-if="shown">
      <p class="text-muted text-[15px]">
        {{ formatMoney(shown.actual) }} de {{ formatMoney(shown.plan) }} ·
        <b class="font-extrabold" :class="shown.overBudget ? 'text-loss' : 'text-text'">{{
          shown.deviation
        }}</b>
      </p>
      <div role="img" :aria-label="barsLabel(shown, monthLower, currency)" class="gap-item grid">
        <div class="gap-bond relative flex h-[104px] items-end" aria-hidden="true">
          <span
            v-for="bar in shown.bars"
            :key="bar.month"
            class="min-h-0.5 flex-1 rounded-t-[6px]"
            :class="barClass(bar.kind)"
            :style="{ height: `${bar.height}%` }"
          ></span>
          <span
            class="border-faint absolute inset-x-0 border-t border-dashed"
            :style="{ bottom: `${shown.planLine}%` }"
          ></span>
        </div>
        <div class="text-faint gap-bond flex text-[11px] font-bold" aria-hidden="true">
          <span v-for="bar in shown.bars" :key="bar.month" class="flex-1 text-center">{{
            MONTH_INITIALS[monthIndex(bar.month)]
          }}</span>
        </div>
      </div>
      <div
        role="group"
        :aria-label="`Qué hacer con el presupuesto de ${shown.category}`"
        class="bg-panel2 rounded-pill gap-bond p-bond flex"
      >
        <button
          v-for="option in decisionOptions(shown)"
          :key="option.mode"
          type="button"
          :aria-pressed="review.isPressed(shown, option.mode)"
          :class="[
            segment,
            review.isPressed(shown, option.mode) ? 'bg-sel-bg text-sel-text' : 'text-soft',
          ]"
          @click="review.pick(shown, option.mode)"
        >
          {{ option.label }}
        </button>
      </div>
      <label v-if="review.showAmount(shown)" class="text-muted gap-item grid text-[13px] font-bold">
        <span>Nuevo presupuesto</span>
        <span class="gap-item flex items-center">
          <input
            type="text"
            inputmode="decimal"
            :value="review.draftOf(shown)"
            class="border-ctrl-line bg-panel text-text font-display outline-accent px-group min-h-[46px] w-full min-w-0 flex-1 rounded-[14px] border text-end text-base font-semibold tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2"
            @input="review.setDraft(shown, ($event.target as HTMLInputElement).value)"
          />
          <span aria-hidden="true" class="text-muted text-base">{{ currencySymbol }}</span>
        </span>
      </label>
      <p v-if="shown.skipsMonths && review.showAmount(shown)" class="text-muted text-[13px]">
        {{ SKIPS_MONTHS_NOTE }}
      </p>
      <p v-if="shown.suggestion.text" class="text-muted text-[13px]">
        {{ shown.suggestion.text }}
      </p>
    </template>
    <template #footer>
      <NeonButton variant="primary" class="flex-1" @click="sheetOpen = false">Listo</NeonButton>
    </template>
  </NeonDetailPanel>
</template>
