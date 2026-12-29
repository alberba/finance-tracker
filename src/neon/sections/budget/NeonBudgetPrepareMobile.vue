<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef } from 'vue'

import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { useInView } from '../../../composables/useInView'
import { formatDecimalInput } from '../../../lib/number'
import NeonButton from '../../ui/NeonButton.vue'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'
import NeonFigureField from '../../ui/NeonFigureField.vue'
import { swapView, type SwapKind } from '../../ui/view-swap'
import NeonEmptyState from '../../ui/NeonEmptyState.vue'
import { useNeonBudgetScreens } from './budget-screens'
import NeonBudgetSubscriptionLink from './NeonBudgetSubscriptionLink.vue'
import NeonCents from './NeonCents.vue'
import { usePrepareSession } from './prepare-session'
import {
  barLabel,
  rowNote,
  shareText,
  showUseAverage,
  type PrepareGroup,
  type PrepareRow,
} from './prepare-view-model'

// «Hacer el presupuesto» in the mobile frame (artboard «Presupuesto · móvil ·
// Pixel 10», #434): what is left unassigned on top, where the values start
// from and what comes in as two rows, a card per group of spending that opens
// a sheet with its categories, and «Guardar» docked at the bottom. The values
// and the saving are the desktop screen's.
const screens = useNeonBudgetScreens()
const { formatMoney, currency, currencySymbol } = useMoneyFormatter()
const {
  target,
  groups,
  figure,
  free,
  start,
  drafts,
  repeat,
  confirmation,
  values,
  currentName,
  targetName,
  options,
  repeatText,
  groupTotal,
  pickStart,
  setValue,
  typeValue,
  onBlur,
  save,
} = usePrepareSession()

const incomeGroup = computed(() => groups.value.find((group) => group.income) ?? null)
const spendGroups = computed(() => groups.value.filter((group) => !group.income))
// The dock repeats what is left only while the figure on top is out of sight.
const TOP_BAR = 64
const freeFigure = useTemplateRef<HTMLElement>('freeFigure')
const freeInView = useInView(freeFigure, TOP_BAR)
const startLabel = computed(
  () => options.value.find((option) => option.mode === start.value)?.label,
)
const freeTone = computed(() => (free.value.over ? 'text-loss' : 'text-text'))
const segments = computed(() => [
  ...spendGroups.value
    .map((group) => ({
      key: group.type,
      weight: groupTotal(group.type)?.total ?? 0,
      swatch: group.swatch,
    }))
    .filter((segment) => segment.weight > 0),
  ...(figure.value.free > 0.005
    ? [{ key: 'free', weight: figure.value.free, swatch: 'bg-grid' }]
    : []),
])

// The sheet keeps the last group while it slides out.
const sheetType = ref<string | null>(null)
const sheetGroup = ref<PrepareGroup | null>(null)
const groupOpen = computed({
  get: () => sheetType.value !== null,
  set: (open) => {
    if (open) return
    sheetType.value = null
    if (review.value) onBlur(review.value.key)
  },
})
const startOpen = ref(false)

function openGroup(group: PrepareGroup): void {
  sheetGroup.value = group
  sheetType.value = group.type
  review.value = null
  picked.value = null
}

// Pressing a category turns the sheet into its figure, typed large, and from it
// the next category of the group.
const review = ref<PrepareRow | null>(null)
/** The row whose figure turns into the large one, and back. */
const picked = ref<string | null>(null)
const groupBody = useTemplateRef<HTMLElement>('groupBody')
const following = computed(() => {
  const rows = sheetGroup.value?.rows ?? []
  const at = rows.findIndex(({ key }) => key === review.value?.key)
  return at < 0 ? null : (rows[at + 1] ?? null)
})

async function show(row: PrepareRow | null, kind: SwapKind): Promise<void> {
  if (review.value) onBlur(review.value.key)
  if (row) picked.value = row.key
  // The row's figure takes its name before the snapshot.
  await nextTick()
  await swapView(() => (review.value = row), kind)
  groupBody.value
    ?.querySelector<HTMLElement>(row ? 'input' : `[data-prepare-row="${picked.value}"]`)
    ?.focus({ preventScroll: true })
}

const advance = () => show(following.value, following.value ? 'next' : 'sheet')

function pickStartAndClose(mode: Parameters<typeof pickStart>[0]): void {
  pickStart(mode)
  startOpen.value = false
}
</script>

<template>
  <div class="gap-group grid min-w-0 content-start">
    <button
      type="button"
      class="text-text outline-accent rounded-pill gap-item pr-group pl-sibling inline-flex min-h-11 items-center self-start py-0 text-[14px] font-extrabold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2"
      @click="screens.go('month')"
    >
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
      Este mes
    </button>

    <template v-if="!target">
      <h1
        id="budget-title"
        tabindex="-1"
        class="font-display text-[22px] leading-[1.15] font-bold tracking-[-0.03em] outline-none"
      >
        Hacer el presupuesto
      </h1>
      <NeonEmptyState role="status">No hay un mes siguiente que preparar este año.</NeonEmptyState>
    </template>

    <template v-else>
      <h1
        id="budget-title"
        tabindex="-1"
        class="font-display text-[22px] leading-[1.15] font-bold tracking-[-0.03em] outline-none"
      >
        Presupuesto de {{ targetName }}
      </h1>

      <section aria-live="polite" class="gap-group grid">
        <div class="gap-bond grid">
          <span class="text-muted text-[14px] font-bold">{{ free.label }}</span>
          <span
            ref="freeFigure"
            class="font-display text-[38px] leading-[1.05] font-bold tracking-[-0.035em]"
            :class="freeTone"
          >
            <NeonCents :text="formatMoney(figure.free)" />
          </span>
          <span class="text-muted text-[14px]">de {{ formatMoney(figure.income) }} que entran</span>
        </div>
        <div
          role="img"
          :aria-label="barLabel(groups, figure)"
          class="bg-line rounded-pill gap-bond flex h-1.5 min-w-0 overflow-clip"
        >
          <span
            v-for="segment in segments"
            :key="segment.key"
            class="min-w-0"
            :class="segment.swatch"
            :style="{ flex: `${segment.weight} 1 0px` }"
          ></span>
        </div>
      </section>

      <div class="grid">
        <button
          type="button"
          class="text-text outline-accent border-line gap-sibling flex min-h-[52px] items-center justify-between border-t text-start text-[15px] font-bold focus-visible:outline-2 focus-visible:-outline-offset-2"
          aria-haspopup="dialog"
          @click="startOpen = true"
        >
          <span
            >Partiendo de <b class="font-extrabold">{{ startLabel?.toLowerCase() }}</b></span
          >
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
        <button
          v-if="incomeGroup"
          type="button"
          class="text-text outline-accent border-line gap-sibling flex min-h-[52px] items-center justify-between border-y text-start text-[15px] font-bold focus-visible:outline-2 focus-visible:-outline-offset-2"
          aria-haspopup="dialog"
          @click="openGroup(incomeGroup)"
        >
          <span>Entra este mes</span>
          <span class="gap-sibling flex items-center">
            <span class="font-display text-[15px] font-semibold">{{
              formatMoney(figure.income)
            }}</span>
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
        </button>
      </div>

      <ul class="gap-sibling grid">
        <li v-for="group in spendGroups" :key="group.type" class="grid">
          <button
            type="button"
            class="bg-panel border-line text-text outline-accent gap-sibling px-group pt-group pb-group grid min-w-0 rounded-[22px] border text-start focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-140 motion-safe:active:scale-[0.99]"
            aria-haspopup="dialog"
            :data-prepare-group="group.type"
            @click="openGroup(group)"
          >
            <span class="gap-sibling flex items-center justify-between">
              <span class="gap-sibling flex min-w-0 items-center text-[16px] font-extrabold">
                <span
                  class="size-2.5 flex-none rounded-[3px]"
                  :class="group.swatch"
                  aria-hidden="true"
                ></span>
                {{ group.label }}
              </span>
              <span class="gap-sibling flex flex-none items-center">
                <span class="text-muted text-[13px] font-bold">{{
                  shareText(groupTotal(group.type)?.share ?? null)
                }}</span>
                <svg
                  class="text-muted size-[18px]"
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
            </span>
            <span class="font-display text-[22px] leading-[1.1] font-semibold tracking-[-0.02em]">
              {{ formatMoney(groupTotal(group.type)?.total ?? 0) }}
            </span>
            <span class="bg-line rounded-pill block h-1.5" aria-hidden="true">
              <span
                class="rounded-pill block h-full"
                :class="group.swatch"
                :style="{ width: `${Math.min(groupTotal(group.type)?.share ?? 0, 100)}%` }"
              ></span>
            </span>
            <span class="text-muted truncate text-[13px]">
              {{
                group.rows.length
                  ? group.rows.map((row) => row.label).join(' · ')
                  : 'Sin categorías'
              }}
            </span>
          </button>
        </li>
      </ul>

      <label
        v-if="repeatText"
        class="text-soft border-line gap-sibling pbs-item flex min-h-14 cursor-pointer items-center border-t text-[15px] font-bold"
      >
        <input v-model="repeat" type="checkbox" class="accent-accent m-0 size-5" />
        {{ repeatText }}
      </label>

      <p v-if="confirmation" role="status" class="text-[14px] font-bold">{{ confirmation }}</p>

      <div
        data-bottom-dock
        class="bg-panel border-line shadow-float gap-sibling py-sibling ps-group pe-sibling sticky bottom-[calc(96px+env(safe-area-inset-bottom,0px))] z-20 flex items-center rounded-[20px] border"
      >
        <div v-if="!freeInView" class="grid min-w-0 flex-1">
          <span class="text-muted text-[12px] font-bold">{{ free.label }}</span>
          <span class="font-display text-[20px] font-semibold tracking-[-0.02em]" :class="freeTone">
            {{ formatMoney(figure.free) }}
          </span>
        </div>
        <NeonButton variant="primary" :class="freeInView && 'flex-1'" @click="save"
          >Guardar</NeonButton
        >
      </div>
    </template>
  </div>

  <NeonDetailPanel
    v-model:open="groupOpen"
    :title="review?.category ?? sheetGroup?.label ?? ''"
    :kicker="`${review ? `${sheetGroup?.label} · ` : ''}${formatMoney(groupTotal(sheetGroup?.type ?? 'expense')?.total ?? 0)} al mes`"
    :back-label="review ? `Volver a ${sheetGroup?.label}` : undefined"
    @back="show(null, 'sheet')"
  >
    <div v-if="sheetGroup" ref="groupBody">
      <NeonFigureField
        v-if="review"
        :key="review.key"
        :text="drafts[review.key] ?? formatDecimalInput(values[review.key] ?? 0)"
        :label="`${review.category} en ${targetName}`"
        caption="Al mes"
        :currency="currencySymbol"
        @input="typeValue(review.key, $event)"
        @submit="advance"
      >
        <button
          v-if="showUseAverage(review, values[review.key] ?? 0)"
          type="button"
          class="outline-accent rounded-pill min-h-11 text-[14px] font-extrabold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2"
          @mousedown.prevent
          @click="setValue(review.key, review.average ?? 0)"
        >
          Usar media · {{ formatMoney(review.average) }}
        </button>
        <p
          v-if="rowNote(review, values[review.key] ?? 0, currentName, currency)"
          class="text-muted text-meta"
        >
          {{ rowNote(review, values[review.key] ?? 0, currentName, currency) }}
        </p>
      </NeonFigureField>
      <ul v-else class="bg-panel2 rounded-card overflow-clip">
        <li
          v-for="row in sheetGroup.rows"
          :key="row.key"
          class="border-ctrl-line not-first:border-t"
        >
          <button
            type="button"
            class="outline-accent active:bg-line gap-sibling px-group py-item flex min-h-18 w-full items-center justify-between text-start focus-visible:outline-2 focus-visible:-outline-offset-2 motion-safe:transition-colors motion-safe:duration-160"
            :data-prepare-row="row.key"
            @click="show(row, 'sheet')"
          >
            <span class="grid min-w-0">
              <span class="text-row line-clamp-2 font-bold">{{ row.label }}</span>
              <span
                v-if="showUseAverage(row, values[row.key] ?? 0)"
                class="text-muted text-meta truncate"
                >Media {{ formatMoney(row.average) }}</span
              >
              <span
                v-else-if="rowNote(row, values[row.key] ?? 0, currentName, currency)"
                class="text-muted text-meta truncate"
                >{{ rowNote(row, values[row.key] ?? 0, currentName, currency) }}</span
              >
            </span>
            <span
              class="font-display shrink-0 text-[18px] font-semibold whitespace-nowrap tabular-nums"
              :data-swap-figure="picked === row.key || undefined"
              >{{ formatMoney(values[row.key] ?? 0) }}</span
            >
          </button>
        </li>
      </ul>
    </div>
    <NeonBudgetSubscriptionLink
      v-if="!review && sheetGroup?.subscriptions && target"
      :year="target.year"
      :month="target.month"
    />
    <template #footer>
      <span class="ps-bond me-auto grid">
        <span class="text-muted text-[12px] font-bold">{{ free.label }}</span>
        <span class="font-display text-[20px] font-semibold" :class="freeTone">{{
          formatMoney(figure.free)
        }}</span>
      </span>
      <NeonButton v-if="review" variant="primary" @click="advance">{{
        following ? 'Siguiente' : 'Listo'
      }}</NeonButton>
      <NeonButton v-else variant="primary" @click="groupOpen = false">Listo</NeonButton>
    </template>
  </NeonDetailPanel>

  <NeonDetailPanel v-model:open="startOpen" title="Partir de">
    <div class="grid">
      <button
        v-for="option in options"
        :key="option.mode"
        type="button"
        :aria-pressed="start === option.mode"
        class="text-text outline-accent border-line gap-sibling flex min-h-16 items-center justify-between border-t text-start text-[16px] font-bold focus-visible:outline-2 focus-visible:-outline-offset-2"
        @click="pickStartAndClose(option.mode)"
      >
        <span>{{ option.label }}</span>
        <svg
          v-if="start === option.mode"
          class="text-accent-text size-[22px]"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
      </button>
    </div>
  </NeonDetailPanel>
</template>
