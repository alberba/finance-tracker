<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'

import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { monthIndex } from '../../../lib/month'
import { useFieldError } from '../../ui/field-error'
import NeonButton from '../../ui/NeonButton.vue'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'
import NeonEmptyState from '../../ui/NeonEmptyState.vue'
import NeonFieldError from '../../ui/NeonFieldError.vue'
import { useNeonBudgetScreens } from './budget-screens'
import { MONTH_INITIALS } from './month-view-model'
import { useReviewSession } from './review-session'
import {
  AMOUNT_ERROR,
  applyRangeProse,
  barsLabel,
  decisionOptions,
  SKIPS_MONTHS_NOTE,
  decisionAmount,
  isDecided,
  isInvalidAmount,
  type DecisionMode,
  suggestionChange,
  type ReviewCategory,
} from './review-view-model'

// «Revisar {mes}» in the mobile frame (artboard «Presupuesto · móvil · Pixel
// 10», #434): how the closed month ended, one row per category whose budget the
// suggestions would change, open one at a time to leave it, accept it or set
// another amount, the ones that went over anyway as rows, the ones in order
// folded away, and «Aplicar» docked at the bottom with how many are left.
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

function openSheet(category: ReviewCategory, event: MouseEvent): void {
  if (event.detail > 1) return
  shown.value = category
  sheetCategoryId.value = category.categoryId
}

const panelId = useId()
const suggestions = ref<HTMLElement | null>(null)
const openId = ref<string | null>(null)

const isPending = (category: ReviewCategory) => !isDecided(decisions[category.categoryId])
/** The rows that ask for a look and have no decision: «Aplicar» leaves them as they are. */
const pendingCount = computed(
  () => [...exceptions.value, ...overspent.value].filter(isPending).length,
)

// The first one without a decision is already open, also when the month under review changes.
watch(
  [() => position.value?.closed, () => exceptions.value.length > 0],
  () => (openId.value = exceptions.value.find(isPending)?.categoryId ?? null),
  { immediate: true },
)

/** Once decided, its row closes and the next one without a decision opens, with the focus on it. */
async function advance(category: ReviewCategory): Promise<void> {
  const from = exceptions.value.indexOf(category)
  const next =
    exceptions.value.slice(from + 1).find(isPending) ?? exceptions.value.find(isPending) ?? null
  openId.value = next?.categoryId ?? null
  await nextTick()
  const row = suggestions.value?.querySelector<HTMLElement>(
    `[data-review-category="${CSS.escape((next ?? category).categoryId)}"]`,
  )
  row?.querySelector('button')?.focus({ preventScroll: true })
  row?.scrollIntoView?.({ block: 'nearest' })
}

/** Decides, or takes the decision back when that option was already the chosen one. */
function choose(
  category: ReviewCategory,
  mode: DecisionMode,
  chosen: boolean,
  event: MouseEvent,
): void {
  // Moving on to the next row can leave one of its buttons under the finger: the second tap of a
  // double tap would press it unseen. `openSheet` does the same.
  if (event.detail > 1) return
  if (chosen) {
    decisions[category.categoryId] = undefined
    return
  }
  review.pick(category, mode)
  void advance(category)
}

const amountText = computed(() => (shown.value ? review.draftOf(shown.value) : ''))
const amountError = useFieldError({ amount: amountText })

function invalidAmount(category: ReviewCategory): boolean {
  return isInvalidAmount(decisions[category.categoryId])
}

function closeSheet(): void {
  if (shown.value && invalidAmount(shown.value)) {
    amountError.refuse('amount', AMOUNT_ERROR)
    return
  }
  sheetOpen.value = false
}

function onSheetClosed(): void {
  // Closed with an amount that is not one: nothing was decided.
  if (shown.value && invalidAmount(shown.value)) decisions[shown.value.categoryId] = undefined
  const category = exceptions.value.find(({ categoryId }) => categoryId === shown.value?.categoryId)
  if (category && !isPending(category)) void advance(category)
}

function isAccepted(category: ReviewCategory): boolean {
  const decision = decisions[category.categoryId]
  return (
    decision?.mode === category.suggestion.mode &&
    decisionAmount(category, decision) === category.suggestion.amount
  )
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
  if (!isDecided(decision)) return null
  if (decision.mode === 'keep') return `Se queda en ${formatMoney(category.plan)}`
  return `${formatMoney(category.plan)} → ${formatMoney(decisionAmount(category, decision))}`
}

function barClass(kind: 'over' | 'closed' | 'normal'): string {
  return kind === 'over' ? 'bg-loss' : kind === 'closed' ? 'bg-soft' : 'bg-neutral-bar'
}

async function apply(): Promise<void> {
  if (await review.apply()) screens.go('month')
}

const segment =
  'rounded-pill outline-accent pointer-coarse:min-h-11 min-h-9 min-w-0 flex-1 px-bond text-sm font-extrabold focus-visible:outline-2 focus-visible:-outline-offset-2'
</script>

<template>
  <div class="gap-group grid min-w-0 grid-cols-[minmax(0,1fr)]">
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
        class="font-display min-w-0 text-[22px] leading-[1.15] font-bold tracking-[-0.03em] outline-none"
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
      <div class="gap-bond ps-bond grid grid-cols-[minmax(0,1fr)]">
        <span
          class="font-display leading-[1.05] font-bold tracking-[-0.035em] whitespace-nowrap"
          :class="[
            verdict.tone,
            verdict.figure.length > 10 ? 'text-[min(38px,10.7cqi)]' : 'text-[38px]',
          ]"
          data-review-figure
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

      <ul v-if="exceptions.length" ref="suggestions" class="grid">
        <li
          v-for="category in exceptions"
          :key="category.categoryId"
          class="border-line scroll-mbs-region grid scroll-mbe-[calc(12rem+env(safe-area-inset-bottom,0px))] grid-cols-[minmax(0,1fr)] border-t"
          :data-review-category="category.categoryId"
        >
          <button
            type="button"
            class="text-text outline-accent gap-sibling py-item grid min-h-15 w-full grid-cols-[minmax(0,1fr)_auto] items-center text-start focus-visible:outline-2 focus-visible:-outline-offset-2"
            :aria-expanded="openId === category.categoryId"
            :aria-controls="openId === category.categoryId ? panelId : undefined"
            @click="openId = openId === category.categoryId ? null : category.categoryId"
          >
            <span class="gap-x-sibling gap-y-bond flex min-w-0 flex-wrap items-center">
              <span class="flex-auto text-[15px] font-bold wrap-anywhere">{{
                category.category
              }}</span>
              <span class="gap-bond ms-auto grid justify-items-end text-end">
                <span
                  v-if="isPending(category)"
                  class="font-display text-[16px] font-semibold tracking-[-0.02em]"
                  >{{ suggestionChange(category, currency) }}</span
                >
                <span
                  class="gap-bond flex items-center text-[13px] font-extrabold"
                  :class="isPending(category) ? 'sr-only' : 'text-accent-text'"
                >
                  <svg
                    v-if="!isPending(category)"
                    class="size-4 flex-none"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2.5"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <path d="m5 12 5 5 9-10" />
                  </svg>
                  {{ decided(category) ?? 'Por revisar' }}
                </span>
              </span>
            </span>
            <svg
              class="text-muted size-[18px] flex-none motion-safe:transition-transform motion-safe:duration-160"
              :class="openId === category.categoryId && 'rotate-180'"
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
          </button>

          <div
            v-if="openId === category.categoryId"
            :id="panelId"
            class="motion-safe:animate-fade-in gap-item pbe-group grid grid-cols-[minmax(0,1fr)]"
          >
            <div class="gap-x-sibling flex flex-wrap items-center justify-between">
              <span class="text-muted text-[14px]">
                {{ monthName }}: {{ formatMoney(category.actual) }}
              </span>
              <button
                type="button"
                class="text-muted outline-accent min-h-11 text-[14px] font-bold underline underline-offset-4 focus-visible:outline-2"
                aria-haspopup="dialog"
                :aria-label="`Otro importe para ${category.category}`"
                @click="openSheet(category, $event)"
              >
                Otro importe
              </button>
            </div>
            <div
              role="group"
              :aria-label="`Qué hacer con el presupuesto de ${category.category}`"
              class="bg-panel2 rounded-pill gap-bond p-bond flex"
            >
              <button
                type="button"
                :class="[
                  segment,
                  review.isPressed(category, 'keep') ? 'bg-sel-bg text-sel-text' : 'text-soft',
                ]"
                :aria-pressed="review.isPressed(category, 'keep')"
                :aria-label="`Dejar el presupuesto de ${category.category}`"
                @click="choose(category, 'keep', review.isPressed(category, 'keep'), $event)"
              >
                Dejar
              </button>
              <button
                type="button"
                :class="[segment, isAccepted(category) ? 'bg-sel-bg text-sel-text' : 'text-soft']"
                :aria-pressed="isAccepted(category)"
                :aria-label="`Aceptar la sugerencia para ${category.category}`"
                @click="choose(category, category.suggestion.mode, isAccepted(category), $event)"
              >
                Aceptar
              </button>
            </div>
            <p v-if="category.skipsMonths" class="text-muted text-[13px]">
              {{ SKIPS_MONTHS_NOTE }}
            </p>
          </div>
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
              @click="openSheet(category, $event)"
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
                {{ decided(category) ?? (list.folds ? '' : 'Por revisar') }}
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
        class="bg-panel border-line shadow-float gap-sibling py-sibling ps-group pe-sibling sticky bottom-[calc(6rem+env(safe-area-inset-bottom,0px))] z-20 flex flex-wrap items-center rounded-[20px] border"
      >
        <div class="grid min-w-min flex-1 basis-32">
          <span class="text-muted text-[12px] font-bold">Presupuesto mensual</span>
          <span
            class="font-display text-[20px] font-semibold tracking-[-0.02em] whitespace-nowrap"
            data-review-total
          >
            {{ formatMoney(totals.planAfter) }}
          </span>
          <span class="text-muted text-[12px] font-bold" role="status">{{
            pendingCount ? `${pendingCount} por revisar, sin cambios` : 'Todo revisado'
          }}</span>
        </div>
        <NeonButton class="ms-auto" variant="primary" :disabled="!canApply" @click="apply"
          >Aplicar</NeonButton
        >
      </div>
    </template>
  </div>

  <NeonDetailPanel
    v-model:open="sheetOpen"
    :title="shown?.category ?? ''"
    :kicker="monthName"
    @closed="onSheetClosed"
  >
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
            :value="amountText"
            v-bind="amountError.attrs('amount')"
            class="border-ctrl-line aria-invalid:border-loss bg-panel text-text font-display outline-accent px-group min-h-[46px] w-full min-w-0 flex-1 rounded-[14px] border text-end text-base font-semibold tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2"
            @input="review.setDraft(shown, ($event.target as HTMLInputElement).value)"
          />
          <span aria-hidden="true" class="text-muted text-base">{{ currencySymbol }}</span>
        </span>
        <NeonFieldError v-bind="amountError.shown('amount')" />
      </label>
      <p v-if="shown.skipsMonths && review.showAmount(shown)" class="text-muted text-[13px]">
        {{ SKIPS_MONTHS_NOTE }}
      </p>
      <p v-if="shown.suggestion.text" class="text-muted text-[13px]">
        {{ shown.suggestion.text }}
      </p>
    </template>
    <template #footer>
      <NeonButton variant="primary" class="flex-1" @click="closeSheet">Listo</NeonButton>
    </template>
  </NeonDetailPanel>
</template>
