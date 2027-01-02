<script setup lang="ts">
import { ref } from 'vue'

import { sliderStep } from '../ui/arrow-keys'
import NeonCard from '../ui/NeonCard.vue'
import NeonFigure from '../ui/NeonFigure.vue'
import NeonFitList from '../ui/NeonFitList.vue'
import type { NeonDashboardViewModel } from './view-model'

// «Te quedan»: the hero figure of the month, how the income split, the three
// month rows with their last six months, and the spending pace. Each month
// bar can be read: the pointer over it, or the arrow keys on the row's bars (one
// slider), swap the row's amount for that month's, and leaving brings the
// current month back. The three rows are
// the month itself, so they always show; the pace is what gives way when the
// box is short (DESIGN.md, «Inicio en escritorio»).
type MonthRow = NeonDashboardViewModel['month']['rows'][number]
defineProps<{ month: NeonDashboardViewModel['month'] }>()

/** The bar being read: its row and its place among the six months. */
const reading = ref<{ kind: string; index: number } | null>(null)

function readIndex(row: MonthRow): number {
  return reading.value?.kind === row.kind ? reading.value.index : row.bars.length - 1
}

function step(row: MonthRow, event: KeyboardEvent): void {
  const index = sliderStep(event, readIndex(row), row.bars.length - 1)
  if (index === null) return
  event.preventDefault()
  reading.value = { kind: row.kind, index }
}

// The month columns rise one by one, row after row, as the split bar draws.
const COLUMNS_START = 300
const SEGMENT_FILL = { expense: 'bg-text', investment: 'bg-lilac', unspent: 'bg-line' } as const
const ROW_DOT = { income: 'bg-gain', expense: 'bg-text', investment: 'bg-lilac' } as const
const ROW_TEXT = { income: 'text-gain', expense: 'text-text', investment: 'text-text' } as const
const TONE_TEXT = { gain: 'text-gain', loss: 'text-loss', neutral: 'text-text' } as const
</script>

<template>
  <NeonCard
    data-report-block="dashboard-month"
    :title="month.leftLabel"
    title-id="dashboard-month-title"
    class="@container/month"
    data-dashboard-month
  >
    <template #actions>
      <span v-if="month.status" class="text-muted text-meta font-bold">{{ month.status }}</span>
    </template>

    <div class="gap-item flex flex-col">
      <NeonFigure
        :value="month.left.text"
        class="text-figure-hero @max-sm/month:text-figure-lg font-bold"
        :class="TONE_TEXT[month.left.tone]"
        data-dashboard-left
      />
      <span class="text-muted text-note text-pretty">
        de los {{ month.income }} que han entrado<template v-if="month.pendingNote">
          · {{ month.pendingNote }}</template
        >
      </span>
    </div>

    <div
      v-if="month.split"
      role="img"
      :aria-label="month.split.label"
      class="rounded-pill motion-safe:animate-stretch gap-bond flex h-1.5 origin-left overflow-hidden"
      style="animation-delay: 220ms"
    >
      <span
        v-for="segment in month.split.segments"
        :key="segment.key"
        :class="SEGMENT_FILL[segment.key]"
        :style="{ flex: `${segment.weight} 1 0px` }"
      />
    </div>

    <ul class="grid">
      <li
        v-for="(row, rowIndex) in month.rows"
        :key="row.kind"
        class="border-line gap-sibling py-item @max-xs/month:gap-y-bond flex min-h-16 items-center border-t @max-xs/month:grid @max-xs/month:grid-cols-[minmax(0,1fr)_auto]"
      >
        <span class="text-row gap-sibling flex min-w-0 flex-1 items-center font-bold">
          <span
            class="size-2.5 shrink-0 rounded-[3px]"
            :class="ROW_DOT[row.kind]"
            aria-hidden="true"
          />
          {{ row.label }}
        </span>
        <span
          class="outline-accent flex h-8 shrink-0 items-end rounded-xs focus-visible:outline-2 @max-xs/month:col-span-2 @max-xs/month:row-start-2 @max-xs/month:h-5"
          tabindex="0"
          role="slider"
          :aria-label="`${row.label}, últimos seis meses`"
          aria-valuemin="0"
          :aria-valuemax="row.bars.length - 1"
          :aria-valuenow="readIndex(row)"
          :aria-valuetext="`${row.bars[readIndex(row)].month}: ${row.bars[readIndex(row)].value}`"
          @keydown="step(row, $event)"
          @blur="reading = null"
          @pointerleave="reading = null"
        >
          <!-- The click keeps the month read after a tap: the finger has already left. -->
          <span
            v-for="(bar, index) in row.bars"
            :key="bar.month"
            class="flex h-full w-2.25 items-end justify-center"
            @pointerenter="reading = { kind: row.kind, index }"
            @click="reading = { kind: row.kind, index }"
          >
            <span
              class="motion-safe:animate-grow block min-h-0.75 w-1.5 origin-bottom rounded-xs motion-safe:transition-opacity motion-safe:duration-160"
              :class="[
                ROW_DOT[row.kind],
                reading?.kind === row.kind
                  ? reading.index === index
                    ? 'opacity-100'
                    : 'opacity-30'
                  : bar.current
                    ? 'opacity-100'
                    : 'opacity-30',
              ]"
              :style="{
                height: `${bar.height}%`,
                animationDelay: `${COLUMNS_START + rowIndex * 90 + index * 45}ms`,
              }"
            />
          </span>
        </span>
        <span
          class="font-display text-figure-row min-w-31 shrink-0 text-end font-semibold whitespace-nowrap tabular-nums @max-xs/month:col-start-2 @max-xs/month:row-start-1 @max-xs/month:min-w-0"
          :class="ROW_TEXT[row.kind]"
        >
          {{ reading?.kind === row.kind ? row.bars[reading.index].value : row.amount }}
        </span>
      </li>
    </ul>

    <NeonFitList v-if="month.pace" class="flex flex-col">
      <li
        class="bg-panel2 text-muted text-note rounded-field px-group py-sibling mt-auto"
        data-dashboard-pace
      >
        {{ month.pace.lead
        }}<b class="font-extrabold" :class="TONE_TEXT[month.pace.tone]">{{ month.pace.emphasis }}</b
        >{{ month.pace.tail }}
      </li>
    </NeonFitList>
  </NeonCard>
</template>
