<script setup lang="ts">
import type { Month } from '../../../lib/month'
import type { AccountKind } from '../../../scripts/types'
import NeonScrollArea from '../../ui/NeonScrollArea.vue'
import type { MonthTableRow, FigureTone } from './view-model'

// «Balance por meses»: every account at the close of each month, in whole
// euros. A month's header opens it in «Cerrar {mes}»; a filled dot marks a
// closed month.
defineProps<{
  table: {
    months: { month: Month; short: string; closed: boolean; aria: string }[]
    rows: MonthTableRow[]
  }
  month: Month
}>()
const emit = defineEmits<{ pick: [month: Month] }>()

const SWATCH: Record<AccountKind, string> = {
  cash: 'bg-faint',
  investment: 'bg-lilac',
  liability: 'bg-peach',
}
const TONE_CLASS: Record<FigureTone, string> = {
  gain: 'text-gain',
  loss: 'text-loss',
  muted: 'text-muted',
  plain: 'text-text',
}
</script>

<template>
  <section
    aria-labelledby="wealth-history-title"
    class="bg-panel border-line rounded-card p-card flex min-w-0 flex-col border"
  >
    <h2 id="wealth-history-title" class="text-block-title font-extrabold">Balance por meses</h2>
    <p class="text-soft mt-sibling text-[16px]">
      Saldo de cada cuenta al cierre de cada mes, en euros redondeados. Pulsa un mes para abrirlo.
    </p>
    <NeonScrollArea
      axis="x"
      role="region"
      aria-label="Tabla de saldos por mes"
      tabindex="0"
      class="mt-card"
      scroller-class="outline-accent focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      <div
        role="table"
        aria-label="Saldo de cada cuenta por mes, en euros redondeados"
        class="gap-x-item grid min-w-max"
        :style="{
          gridTemplateColumns: `minmax(180px, 2fr) repeat(${table.months.length}, minmax(56px, 1fr))`,
        }"
      >
        <div role="row" class="pb-item col-span-full grid grid-cols-subgrid items-end">
          <span
            role="columnheader"
            class="bg-panel text-muted text-label tracking-label border-line sticky inset-s-0 z-10 flex items-end self-stretch border-e font-extrabold uppercase"
            >Cuenta o activo</span
          >
          <span
            v-for="entry in table.months"
            :key="entry.month"
            role="columnheader"
            class="min-w-0"
          >
            <button
              type="button"
              :aria-pressed="entry.month === month"
              :aria-label="entry.aria"
              class="outline-accent text-note gap-item px-bond flex min-h-11 w-full scroll-ms-52 items-center justify-end border-b-2 font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2"
              :class="
                entry.month === month ? 'border-accent text-text' : 'text-muted border-transparent'
              "
              @click="emit('pick', entry.month)"
            >
              <span
                class="size-2 flex-none rounded-full border-[1.5px]"
                :class="entry.closed ? 'border-text bg-text' : 'border-muted'"
                aria-hidden="true"
              ></span>
              {{ entry.short }}
            </button>
          </span>
        </div>
        <div
          v-for="row in table.rows"
          :key="row.key"
          role="row"
          class="col-span-full grid min-h-11 grid-cols-subgrid items-center"
          :class="
            row.kind === 'total'
              ? 'border-ctrl-line border-t'
              : row.kind === 'group'
                ? 'border-line border-t'
                : ''
          "
          :data-history-row="row.key"
        >
          <span
            role="rowheader"
            class="bg-panel border-line gap-sibling pe-item sticky inset-s-0 z-[1] flex min-w-0 items-center self-stretch truncate border-e text-[15px]"
            :class="row.kind === 'item' ? 'ps-card font-semibold' : 'font-extrabold'"
          >
            <span
              v-if="row.kind === 'group' && row.group"
              class="size-2 flex-none rounded-[2px]"
              :class="SWATCH[row.group]"
              aria-hidden="true"
            ></span>
            {{ row.label }}
          </span>
          <span
            v-for="(cell, index) in row.cells"
            :key="index"
            role="cell"
            class="font-display text-end text-[15px] whitespace-nowrap tabular-nums"
            :class="[TONE_CLASS[cell.tone], row.kind === 'item' ? 'font-semibold' : 'font-bold']"
            >{{ cell.text }}</span
          >
        </div>
      </div>
    </NeonScrollArea>
    <p class="text-muted text-meta pt-group mt-auto">
      Verde o rojo: el saldo sube o baja más de un 10 % y más de 300 € frente al mes anterior. En
      gris, los meses que aún no están cerrados.
    </p>
  </section>
</template>
