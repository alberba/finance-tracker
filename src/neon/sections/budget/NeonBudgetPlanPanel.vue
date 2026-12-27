<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'

import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { type BudgetRow } from '../../../domain/budget/view-model'
import { ALL_MONTHS, atMonth, monthIndex } from '../../../lib/month'
import { formatDecimalInput } from '../../../lib/number'
import type { BudgetType } from '../../../scripts/types'
import NeonButton from '../../ui/NeonButton.vue'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'
import {
  actualLabel,
  editLabel,
  monthName,
  parseDraft,
  planFigures,
  planKicker,
  planReference,
} from './year-view-model'

// The year plan of one category in a detail panel: the twelve months at once,
// each with what was recorded beside it. Saving commits the whole plan.
const props = defineProps<{
  type: BudgetType
  row: BudgetRow | null
  year: number
  currentMonth: number
  /** Saves the twelve months; false when they were not saved. */
  save: (plan: number[]) => Promise<boolean>
}>()

const open = defineModel<boolean>('open', { required: true })

const { currency, currencySymbol } = useMoneyFormatter()
const FORM_ID = 'budget-plan-form'
const drafts = ref<string[]>([])
/** The plan each draft started from: a month that still matches it was not changed here. */
let opened: string[] = []
let openedPlan = ''

// Opening a plan fills it in; while it is open, a month changed elsewhere takes its new amount
// unless it was edited here.
watch(
  () => [open.value, props.row] as const,
  ([isOpen, row]) => {
    if (!isOpen) openedPlan = ''
    if (!isOpen || !row) return
    const saved = row.cells.map((cell) => formatDecimalInput(cell.planned))
    const plan = `${props.year}:${row.categoryId}`
    const edited = (index: number) => openedPlan === plan && drafts.value[index] !== opened[index]
    const nextOpened = saved.map((text, index) => (edited(index) ? opened[index] : text))
    drafts.value = saved.map((text, index) => (edited(index) ? drafts.value[index] : text))
    opened = nextOpened
    openedPlan = plan
  },
  { immediate: true },
)

const values = computed(() => drafts.value.map(parseDraft))
const invalid = computed(() => values.value.map((value) => value === null))
const valid = computed(() => !!props.row && !invalid.value.some(Boolean))
const figures = computed(() =>
  props.row
    ? planFigures(props.type, props.row, drafts.value, props.currentMonth, currency.value)
    : null,
)

// Figures too long to sit side by side stack, as with enlarged text: beside each other, three of
// up to 33 characters fit a 390px phone; of up to 31, a 360px one; and of up to 27, a 320px one.
const figuresLayout = computed(() => {
  if (!figures.value) return ''
  const { planned, actual, deviation } = figures.value
  const length = planned.length + actual.length + deviation.length
  if (length > 33) return 'gap-y-item *:px-0'
  if (length > 31)
    return 'grid-cols-[repeat(3,auto)] divide-x @max-[22rem]:gap-y-item @max-[22rem]:grid-cols-1 @max-[22rem]:divide-x-0 @max-[22rem]:*:px-0'
  return length > 27
    ? 'grid-cols-[repeat(3,auto)] divide-x @max-[20rem]:gap-y-item @max-[20rem]:grid-cols-1 @max-[20rem]:divide-x-0 @max-[20rem]:*:px-0'
    : 'grid-cols-[repeat(3,auto)] divide-x @max-[16rem]:gap-y-item @max-[16rem]:grid-cols-1 @max-[16rem]:divide-x-0 @max-[16rem]:*:px-0'
})

/** Months of six digits or more need a wider field. */
const longMonths = computed(() => (figures.value?.planned.length ?? 0) > 11)

const TONE_TEXT = { gain: 'text-gain', loss: 'text-loss' } as const

// The month in progress is the one to set first, and it may be far down the twelve.
const months = useTemplateRef<HTMLElement[]>('months')
function showCurrentMonth(): void {
  months.value?.[props.currentMonth - 1]?.scrollIntoView({ block: 'center', behavior: 'instant' })
}

const saving = ref(false)

async function submit(): Promise<void> {
  if (!valid.value || saving.value) return
  saving.value = true
  const saved = await props
    .save(values.value.map((value) => value ?? 0))
    .finally(() => (saving.value = false))
  if (saved) open.value = false
}
</script>

<template>
  <NeonDetailPanel
    v-model:open="open"
    :title="row?.category ?? ''"
    :kicker="planKicker(year, type)"
    @opened="showCurrentMonth"
  >
    <template v-if="row && figures">
      <dl
        class="border-line divide-line py-sibling grid border-y"
        :class="figuresLayout"
        aria-label="Cifras del plan"
        data-budget-plan-figures
      >
        <div class="gap-bond pe-item grid min-w-0">
          <dt class="text-muted text-meta">Presupuestado</dt>
          <dd
            class="font-display text-[16px] font-semibold tracking-[-0.04em] whitespace-nowrap tabular-nums"
          >
            {{ figures.planned }}
          </dd>
        </div>
        <div class="gap-bond px-item grid min-w-0">
          <dt class="text-muted text-meta">{{ actualLabel(year, currentMonth) }}</dt>
          <dd
            class="font-display text-[16px] font-semibold tracking-[-0.04em] whitespace-nowrap tabular-nums"
          >
            {{ figures.actual }}
          </dd>
        </div>
        <div class="gap-bond ps-item grid min-w-0">
          <dt class="text-muted text-meta">{{ figures.deviationLabel }}</dt>
          <dd
            class="font-display text-[16px] font-semibold tracking-[-0.04em] whitespace-nowrap tabular-nums"
            :class="figures.tone ? TONE_TEXT[figures.tone] : 'text-text'"
          >
            {{ figures.deviation }}
          </dd>
        </div>
      </dl>

      <form :id="FORM_ID" autocomplete="off" @submit.prevent="submit">
        <ul>
          <li
            v-for="month in ALL_MONTHS"
            :key="month"
            ref="months"
            class="border-line gap-sibling grid min-h-[58px] items-center border-t"
            :class="
              longMonths ? 'grid-cols-[minmax(0,1fr)_168px]' : 'grid-cols-[minmax(0,1fr)_132px]'
            "
          >
            <span class="grid min-w-0">
              <span class="text-[16px] font-bold" aria-hidden="true">{{
                monthName(month).charAt(0).toUpperCase() + monthName(month).slice(1)
              }}</span>
              <span :id="`budget-plan-ref-${month}`" class="text-muted text-meta">{{
                planReference(atMonth(row.cells, month), currency)
              }}</span>
            </span>
            <span class="gap-item flex items-center">
              <input
                v-model="drafts[monthIndex(month)]"
                type="text"
                inputmode="decimal"
                :aria-label="editLabel(row.category, month)"
                :aria-describedby="`budget-plan-ref-${month}`"
                :aria-invalid="atMonth(invalid, month)"
                class="border-ctrl-line bg-panel text-text font-display rounded-field outline-accent aria-invalid:border-loss px-sibling min-h-[46px] w-full min-w-0 border text-right text-[16px] font-semibold tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2"
              />
              <span class="text-muted text-[14px]" aria-hidden="true">{{ currencySymbol }}</span>
            </span>
          </li>
        </ul>
      </form>
    </template>

    <template #footer>
      <NeonButton @click="open = false">Cancelar</NeonButton>
      <NeonButton variant="primary" type="submit" :form="FORM_ID" :disabled="!valid">
        Guardar plan
      </NeonButton>
    </template>
  </NeonDetailPanel>
</template>
