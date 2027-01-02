<script setup lang="ts">
import { computed } from 'vue'

import type { InvestmentGrouping } from '../../../domain/investment/grouping-preference'
import NeonInvestmentInstrumentCells from './NeonInvestmentInstrumentCells.vue'
import NeonChartSeries from '../../ui/NeonChartSeries.vue'
import NeonProgressBar from '../../ui/NeonProgressBar.vue'
import NeonChoiceMenu, { type ChoiceGroup } from '../../ui/NeonChoiceMenu.vue'
import { groupingMenu, groupingTitle, type CoverList } from './cover-groups'
import {
  DIRECTION_OPTIONS,
  GAIN_SPARK,
  sortLabel,
  SORT_OPTIONS,
  type SortDirection,
  type SortKey,
  type Tone,
  TONE_STROKE,
  TONE_TEXT,
} from './view-model'

// The positions of the cover, one ledger row each, grouped by what the user
// chose (#562). By account (the default): name with what it holds, its
// weight as a bar, its value, and its gain over the period, also as a line from zero in its
// colour; an account carries no
// symbol (ADR 0011). By instrument: the instrument summed over its accounts.
// By type: the same, under a heading per instrument type, which has no detail
// of its own and sums its instruments when there are several. The whole row opens its detail (the account's or the
// instrument's); the name is the button keyboards and screen readers use.
const props = defineProps<{
  list: CoverList
  sortKey: SortKey
  sortDirection: SortDirection
  /** «último año»: what the gain and the evolution are of. */
  period: string
  /** The cover is coming in: the rows follow its blocks (see the section). */
  entering: boolean
}>()

const emit = defineEmits<{
  open: [id: string]
  sort: [key: SortKey, direction: SortDirection]
  group: [grouping: InvestmentGrouping]
}>()

// The table comes in with its head, at 200ms, its rows close behind one
// another (`anim-row`, 25ms apart up to the ninth): the cover is done in about
// a second. Only while the cover comes in: a row that moves later just moves.
const LIST_START = 200
const rowAt = (index: number) => LIST_START + Math.min(index, 8) * 25
const rowIn = (index: number) =>
  props.entering ? { animationDelay: `${rowAt(index)}ms` } : undefined
// The same five columns for every grouping, so changing it doesn't move the figures. They are as
// wide as what they hold, side by side: the name takes the room that is left.
const COLUMNS = 'grid-cols-[minmax(0,1fr)_8rem_10.5rem_10rem_8.75rem] gap-x-card @6xl:gap-x-page'
// A row goes past the column by its own padding, so its text keeps the page's edge and the
// background under the pointer has room around it. Its rule gives way to that background.
const BLEED = '-mx-group px-group'
const ROW = `${COLUMNS} ${BLEED} rounded-tile before:bg-line before:inset-x-group py-group relative grid cursor-pointer items-center before:absolute before:inset-bs-0 before:h-px pointer-fine:hover:bg-panel pointer-fine:hover:before:opacity-0 pointer-fine:[&:hover+li]:before:opacity-0 motion-safe:transition-colors motion-safe:duration-160`
const SORT_ICON = 'M4 7h16M7 12h10M10 17h4'
const GROUP_ICON = 'M4 5h7v7H4zM13 5h7v4h-7zM13 11h7v8h-7zM4 14h7v5H4z'

const menu = computed(() => groupingMenu(props.list.grouping))

function sortGroups(): ChoiceGroup<SortKey | SortDirection>[] {
  return [
    { key: 'by', options: SORT_OPTIONS, value: props.sortKey },
    { key: 'direction', options: DIRECTION_OPTIONS, value: props.sortDirection },
  ]
}

const isDirection = (value: SortKey | SortDirection): value is SortDirection =>
  value === 'asc' || value === 'desc'

function onSort(_group: string, value: SortKey | SortDirection): void {
  if (isDirection(value)) emit('sort', props.sortKey, value)
  else emit('sort', value, props.sortDirection)
}
</script>

<template>
  <section
    data-report-block="investment-accounts"
    class="flex min-w-0 flex-col"
    aria-labelledby="investment-accounts-title"
    data-investment-accounts
    :data-investment-grouping="list.grouping"
  >
    <div
      class="motion-safe:animate-rise mbe-sibling gap-sibling relative z-10 flex flex-wrap items-center justify-between motion-safe:[animation-delay:200ms]"
    >
      <h2 id="investment-accounts-title" class="font-display text-figure-block font-bold">
        {{ groupingTitle(list.grouping) }}
      </h2>
      <div class="gap-item flex flex-wrap items-center">
        <NeonChoiceMenu
          :text="menu.text"
          label="Agrupar por"
          :icon="GROUP_ICON"
          :groups="menu.groups"
          data-investment-grouping-menu
          @select="(_, value) => emit('group', value)"
        />
        <NeonChoiceMenu
          :text="sortLabel(sortKey, sortDirection)"
          label="Ordenar por"
          :icon="SORT_ICON"
          :groups="sortGroups()"
          @select="onSort"
        />
      </div>
    </div>
    <template v-if="list.grouping === 'account'">
      <div
        class="text-muted text-label tracking-label motion-safe:animate-rise pbe-sibling grid font-extrabold uppercase motion-safe:[animation-delay:200ms]"
        :class="COLUMNS"
        aria-hidden="true"
      >
        <span>Cuenta</span>
        <span>Peso</span>
        <span class="text-end">Valor</span>
        <span class="col-span-2 text-end">Ganancia · {{ period }}</span>
      </div>
      <ul class="m-0 list-none p-0">
        <li
          v-for="(row, index) in list.rows"
          :key="row.id"
          :class="[ROW, entering && 'motion-safe:animate-row']"
          :style="rowIn(index)"
          :data-investment-account="row.id"
          @click="emit('open', row.id)"
        >
          <button
            type="button"
            class="text-text outline-accent gap-bond flex min-w-0 flex-col items-start text-start focus-visible:outline-2 focus-visible:outline-offset-4"
            :aria-label="row.openLabel"
            @click.stop="emit('open', row.id)"
          >
            <span class="text-row line-clamp-2 font-bold wrap-anywhere">{{ row.name }}</span>
            <span
              v-if="row.contents"
              class="text-muted text-note font-mono font-semibold wrap-anywhere"
            >
              {{ row.contents }}
            </span>
          </button>
          <span class="gap-item flex min-w-0 items-center">
            <NeonProgressBar class="min-w-0 flex-1" :value="row.weightPct" />
            <span class="text-muted text-note min-w-[3.25rem] text-end font-bold tabular-nums">
              {{ row.weight }}<span class="sr-only"> del total</span>
            </span>
          </span>
          <span
            class="font-display text-figure-row min-w-0 text-end font-semibold wrap-anywhere tabular-nums"
          >
            {{ row.value }}
          </span>
          <span class="gap-bond flex min-w-0 flex-col items-end text-end wrap-anywhere">
            <span
              class="font-display text-figure-row font-semibold tabular-nums"
              :class="TONE_TEXT[row.tone]"
            >
              {{ row.gain }}
            </span>
            <span class="text-note font-extrabold tabular-nums" :class="TONE_TEXT[row.tone]">
              {{ row.ret }}
            </span>
          </span>
          <span role="img" :aria-label="row.sparkLabel">
            <svg
              v-if="row.spark"
              :width="GAIN_SPARK.width"
              :height="GAIN_SPARK.height"
              class="block [--area-opacity:0.2]"
              aria-hidden="true"
            >
              <line
                :x2="row.spark.end.x"
                :y1="row.spark.zero"
                :y2="row.spark.zero"
                stroke="var(--color-faint)"
                stroke-dasharray="2 3"
              />
              <NeonChartSeries
                :line="row.spark.line"
                :area="row.spark.area"
                :color="TONE_STROKE[row.tone]"
                :hanging="row.tone === 'loss'"
              />
              <circle
                :cx="row.spark.end.x"
                :cy="row.spark.end.y"
                r="3"
                :fill="TONE_STROKE[row.tone]"
              />
            </svg>
          </span>
        </li>
      </ul>
    </template>

    <template v-else>
      <div
        class="text-muted text-label tracking-label motion-safe:animate-rise pbe-sibling grid font-extrabold uppercase motion-safe:[animation-delay:200ms]"
        :class="COLUMNS"
        aria-hidden="true"
      >
        <span>Instrumento</span>
        <span>Peso</span>
        <span class="text-end">Valor</span>
        <span class="text-end">Ganancia total</span>
        <span class="text-end">Cuentas</span>
      </div>
      <ul v-if="list.grouping === 'instrument'" class="m-0 list-none p-0">
        <li
          v-for="(row, index) in list.rows"
          :key="row.id"
          :class="[ROW, entering && 'motion-safe:animate-row']"
          :style="rowIn(index)"
          :data-investment-instrument="row.id"
          @click="emit('open', row.id)"
        >
          <NeonInvestmentInstrumentCells :row="row" show-type @open="emit('open', row.id)" />
        </li>
      </ul>
      <ul v-else class="m-0 list-none p-0">
        <li v-for="section in list.sections" :key="section.id" :data-investment-type="section.id">
          <div
            class="bg-panel rounded-tile mbs-sibling py-sibling grid items-center"
            :class="[COLUMNS, BLEED]"
          >
            <h3 class="text-label tracking-label m-0 font-extrabold uppercase">
              {{ section.title }}
            </h3>
            <template v-if="section.rows.length > 1">
              <span class="gap-item flex min-w-0 items-center">
                <NeonProgressBar class="min-w-0 flex-1" :value="section.summary.weightPct" />
                <span class="text-muted text-note min-w-[3.25rem] text-end font-bold tabular-nums">
                  {{ section.summary.weight }}<span class="sr-only"> del total</span>
                </span>
              </span>
              <span class="font-display text-figure-row text-end font-semibold tabular-nums">
                {{ section.summary.value }}
              </span>
              <span class="gap-bond flex flex-col items-end text-end">
                <span
                  class="font-display text-figure-row font-semibold tabular-nums"
                  :class="TONE_TEXT[section.summary.tone]"
                >
                  {{ section.summary.gain }}
                </span>
                <span
                  class="text-note font-extrabold tabular-nums"
                  :class="TONE_TEXT[section.summary.tone]"
                >
                  {{ section.summary.ret }}
                </span>
              </span>
              <span class="text-soft text-note text-end font-bold tabular-nums">
                {{ section.rows.length }}
              </span>
            </template>
          </div>
          <ul class="mbs-bond mbe-0 list-none p-0">
            <li
              v-for="row in section.rows"
              :key="row.id"
              class="first:before:hidden"
              :class="ROW"
              :data-investment-instrument="row.id"
              @click="emit('open', row.id)"
            >
              <NeonInvestmentInstrumentCells :row="row" @open="emit('open', row.id)" />
            </li>
          </ul>
        </li>
      </ul>
    </template>
  </section>
</template>
