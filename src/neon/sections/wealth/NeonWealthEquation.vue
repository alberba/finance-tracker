<script setup lang="ts">
import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import type { MonthTotals } from './view-model'

// The balance equation (artboard: «una línea de texto, no un héroe»): cash
// plus investment minus debt equals net worth, with whether the month is
// closed at the end of the line.
defineProps<{
  totals: MonthTotals
  status: { closed: boolean; text: string }
}>()
const { formatMoney } = useMoneyFormatter()
</script>

<template>
  <section
    data-report-block="wealth-balance"
    aria-label="Ecuación del balance"
    class="border-line text-muted gap-x-sibling gap-y-item py-group flex flex-wrap items-baseline border-y text-[16px]"
    data-wealth-equation
  >
    <span class="whitespace-nowrap">
      Efectivo
      <b class="font-display text-text text-[16px] font-semibold tabular-nums">{{
        formatMoney(totals.cash)
      }}</b>
    </span>
    <span class="whitespace-nowrap">
      <span class="font-display me-item" aria-hidden="true">+</span>Inversión
      <b class="font-display text-text text-[16px] font-semibold tabular-nums">{{
        formatMoney(totals.investment)
      }}</b>
    </span>
    <span class="whitespace-nowrap">
      <span class="font-display me-item" aria-hidden="true">−</span>Pasivos
      <b class="font-display text-text text-[16px] font-semibold tabular-nums">{{
        formatMoney(totals.liability)
      }}</b>
    </span>
    <span class="whitespace-nowrap">
      <span class="font-display me-item" aria-hidden="true">=</span>Patrimonio
      <b class="font-display text-text text-[22px] font-bold tabular-nums" data-wealth-net>{{
        formatMoney(totals.net)
      }}</b>
    </span>
    <span
      class="text-soft text-note gap-item ms-auto flex items-center font-bold whitespace-nowrap"
      data-wealth-status
    >
      <span
        class="size-2 rounded-full border-[1.5px]"
        :class="status.closed ? 'border-text bg-text' : 'border-muted'"
        aria-hidden="true"
      ></span>
      {{ status.text }}
    </span>
  </section>
</template>
