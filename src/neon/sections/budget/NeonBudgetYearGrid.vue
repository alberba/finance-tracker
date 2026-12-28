<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'

import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { recoverFocus } from '../../../lib/client/focus'
import type { Month } from '../../../lib/month'
import type { BudgetType } from '../../../scripts/types'
import NeonBudgetPlanEditor from './NeonBudgetPlanEditor.vue'
import NeonBudgetYearBar from './NeonBudgetYearBar.vue'
import {
  gridAria,
  gridFigureEms,
  excessTone,
  saveLabel,
  shortMonth,
  signed,
  whole,
  type Grid,
  type GridCell,
  type YearView,
} from './year-view-model'
import NeonScrollArea from '../../ui/NeonScrollArea.vue'

// The categories × months grid of «El año» (year or quarter): per cell what
// was recorded and, under it, the plan, which a click turns into a field.
const props = defineProps<{
  type: BudgetType
  view: Exclude<YearView, 'month'>
  grid: Grid
  /** Saves one month of a category; false when it was not saved. */
  update: (categoryId: string, month: Month, value: number) => Promise<boolean>
}>()
const emit = defineEmits<{ plan: [categoryId: string] }>()

const { currency, formatMoney } = useMoneyFormatter()

// Every month is as wide as the longest figure and the gap to its neighbour. In the year, a figure
// too long for its column is first set smaller, down to 13px; past that, the grid scrolls.
const layout = computed(() => {
  const ems = gridFigureEms(props.grid)
  const year = props.view === 'year'
  const totalWidth = Math.max(year ? 140 : 190, Math.ceil(ems.total * 16) + 16)
  const rest = 230 + totalWidth
  const months = props.grid.months.length
  const least = Math.ceil(ems.month * (year ? 13 : 16)) + (year ? 8 : 16)
  const minWidth = Math.max(year ? 1180 : 720, rest + months * least)
  return {
    totalWidth: `${totalWidth}px`,
    minWidth: `${minWidth}px`,
    figure: year
      ? `clamp(13px, ((max(100cqi, ${minWidth}px) - ${rest}px) / ${months} - 8px) / ${ems.month}, 16px)`
      : '16px',
  }
})
const editing = ref<string | null>(null)
let editedCell: HTMLElement | null = null

function keyOf(categoryId: string, month: Month): string {
  return `${categoryId}|${month}`
}

function open(event: MouseEvent, key: string): void {
  editedCell = (event.currentTarget as HTMLElement).closest('td')
  editing.value = key
}

/** The field leaves with the focus: it goes back to the cell's button. */
async function close(): Promise<void> {
  editing.value = null
  await nextTick()
  recoverFocus(editedCell?.querySelector('button'))
}

async function save(categoryId: string, cell: GridCell, value: number): Promise<boolean> {
  const saved = await props.update(categoryId, cell.month, value)
  if (saved && editing.value === keyOf(categoryId, cell.month)) void close()
  return saved
}

/** Twelve months repeat the same plan: the year shows it where it changes, the rest on demand. */
function onDemand(planChanged: boolean): string {
  return props.view === 'year' && !planChanged ? 'on-demand' : ''
}

const TONE_TEXT = { gain: 'text-gain', loss: 'text-loss' } as const

function figureClass(tone: 'gain' | 'loss' | null, actual: number | null): string {
  if (actual === null) return 'text-muted'
  return tone ? TONE_TEXT[tone] : 'text-text'
}
</script>

<template>
  <section
    :aria-label="gridAria(type)"
    class="bg-panel border-line rounded-card gap-group p-card grid min-w-0 border"
    data-budget-grid
  >
    <NeonScrollArea axis="x" class="@container">
      <table
        class="w-full table-fixed border-collapse text-left"
        :style="{ minWidth: layout.minWidth, '--month-figure': layout.figure }"
      >
        <colgroup>
          <col class="w-[230px]" />
          <col v-for="month in grid.months" :key="month" />
          <col :style="{ width: layout.totalWidth }" />
        </colgroup>
        <thead>
          <tr>
            <th
              scope="col"
              class="text-soft text-label tracking-label px-item pb-sibling ps-0 text-left font-extrabold uppercase"
            >
              Categoría
            </th>
            <th
              v-for="total in grid.monthTotals"
              :key="total.month"
              scope="col"
              class="text-label tracking-label px-item pb-sibling text-right font-extrabold uppercase"
              :class="total.current ? 'bg-panel2 text-text' : 'text-soft'"
            >
              {{ shortMonth(total.month) }}
              <span
                v-if="view === 'quarter'"
                class="text-muted text-label block font-semibold tracking-normal normal-case"
                >{{ grid.statuses[total.month] }}</span
              >
            </th>
            <th
              scope="col"
              class="text-soft text-label tracking-label px-item pb-sibling text-right font-extrabold uppercase"
            >
              Total
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in grid.rows" :key="row.categoryId" class="border-line border-t">
            <th
              scope="row"
              class="py-sibling pe-sibling ps-0 text-left font-bold"
              :class="view === 'year' && 'align-top'"
            >
              <button
                type="button"
                class="text-text outline-accent gap-item flex min-h-10 min-w-0 items-center text-left text-[16px] font-bold focus-visible:outline-2 focus-visible:outline-offset-2"
                :class="view === 'year' && '-my-item'"
                :aria-label="`Plan de ${row.category} para el año`"
                @click="emit('plan', row.categoryId)"
              >
                <span class="truncate">{{ row.category }}</span>
                <svg
                  class="text-faint size-3.5 shrink-0"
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
            </th>
            <td
              v-for="cell in row.cells"
              :key="cell.month"
              :title="cell.title"
              data-demand
              class="px-item py-sibling align-top"
              :class="cell.current ? 'bg-panel2' : ''"
            >
              <div
                class="gap-x-item gap-y-bond flex min-w-0 flex-wrap"
                :class="
                  view === 'quarter'
                    ? 'items-baseline justify-between'
                    : 'flex-col items-end justify-center'
                "
              >
                <span
                  class="font-display text-[length:var(--month-figure)] leading-[1.2] font-semibold tabular-nums"
                  :class="figureClass(cell.tone, cell.actual)"
                  >{{ cell.actual === null ? '—' : whole(cell.actual) }}</span
                >
                <span
                  v-if="editing === keyOf(row.categoryId, cell.month)"
                  :class="view === 'year' ? 'relative block min-h-8 w-full' : 'contents'"
                >
                  <!-- Wider than a month's column: it lies over its neighbour instead of cutting the amount. -->
                  <span :class="view === 'year' ? 'absolute end-0 top-0 z-10 w-36' : 'contents'">
                    <NeonBudgetPlanEditor
                      :plan="cell.plan"
                      :label="cell.editLabel"
                      :save-label="saveLabel(row.category, cell.month)"
                      :save="(value) => save(row.categoryId, cell, value)"
                      @cancel="close"
                    />
                  </span>
                </span>
                <template v-else>
                  <span class="sr-only">de {{ formatMoney(cell.plan) }} presupuestados</span>
                  <button
                    type="button"
                    class="text-muted outline-accent min-h-8 cursor-text text-[length:min(14px,var(--month-figure))] font-semibold whitespace-nowrap underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2"
                    :class="onDemand(cell.planChanged)"
                    :aria-label="cell.editLabel"
                    @click="open($event, keyOf(row.categoryId, cell.month))"
                  >
                    de {{ whole(cell.plan) }}
                  </button>
                </template>
                <NeonBudgetYearBar
                  v-if="view === 'quarter'"
                  class="basis-full"
                  :bar="cell.bar"
                  :excess="excessTone(type)"
                />
              </div>
            </td>
            <td class="px-item py-sibling align-top">
              <div class="gap-x-item gap-y-bond flex min-w-0 flex-wrap items-baseline justify-end">
                <span
                  class="font-display text-[16px] leading-[1.2] font-bold tabular-nums"
                  :class="figureClass(row.total.tone, row.total.actual)"
                  :title="
                    row.total.actual === null
                      ? undefined
                      : signed(row.total.actual - row.total.planDone, currency)
                  "
                  >{{ row.total.actual === null ? '—' : whole(row.total.actual) }}</span
                >
                <span class="text-muted text-[14px] font-semibold whitespace-nowrap"
                  >de {{ whole(row.total.planDone) }}</span
                >
              </div>
            </td>
          </tr>
        </tbody>
        <tfoot>
          <tr class="border-grid bg-panel border-t">
            <th
              scope="row"
              class="py-sibling pe-sibling ps-0 text-left text-[16px] font-extrabold"
              :class="view === 'year' && 'align-top'"
            >
              Total
            </th>
            <td
              v-for="total in grid.monthTotals"
              :key="total.month"
              data-demand
              class="px-item py-sibling align-top"
              :class="total.current ? 'bg-panel2' : ''"
            >
              <div class="gap-x-item gap-y-bond flex min-w-0 flex-wrap items-baseline justify-end">
                <span
                  class="font-display text-[length:var(--month-figure)] leading-[1.2] font-bold tabular-nums"
                  :class="figureClass(total.tone, total.actual)"
                  >{{ total.actual === null ? '—' : whole(total.actual) }}</span
                >
                <span
                  class="text-muted text-[length:min(14px,var(--month-figure))] font-semibold whitespace-nowrap"
                  :class="onDemand(total.planChanged)"
                  >de {{ whole(total.planAll) }}</span
                >
              </div>
            </td>
            <td class="px-item py-sibling align-top">
              <div class="gap-x-item gap-y-bond flex min-w-0 flex-wrap items-baseline justify-end">
                <span
                  class="font-display text-[16px] leading-[1.2] font-bold tabular-nums"
                  :class="figureClass(grid.total.tone, grid.total.actual)"
                  >{{ grid.total.actual === null ? '—' : whole(grid.total.actual) }}</span
                >
                <span class="text-muted text-[14px] font-semibold whitespace-nowrap"
                  >de {{ whole(grid.total.planDone) }}</span
                >
              </div>
            </td>
          </tr>
        </tfoot>
      </table>
    </NeonScrollArea>
  </section>
</template>
