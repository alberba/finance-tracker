<script setup lang="ts">
import type { AccountKind } from '../../../scripts/types'
import NeonButton from '../../ui/NeonButton.vue'
import NeonEmptyState from '../../ui/NeonEmptyState.vue'
import NeonWealthAccountPopover from './NeonWealthAccountPopover.vue'
import NeonWealthBalanceBar from './NeonWealthBalanceBar.vue'
import NeonWealthEvolution from './NeonWealthEvolution.vue'
import NeonWealthHoldings from './NeonWealthHoldings.vue'
import NeonWealthMix from './NeonWealthMix.vue'
import { useWealthCover } from './wealth-cover'

// The cover of Patrimonio: the title with the month's close beside it,
// the balance of the month as one bar, how the net worth went this year next to
// where the assets are, and what you have, group by group. A row opens that
// account's detail.
const {
  year,
  currency,
  month,
  view,
  needsAccount,
  totals,
  status,
  card,
  chart,
  mix,
  groups,
  range,
  openMonths,
  shownAccount,
  detailOpen,
  showAccount,
} = useWealthCover()

// The same row closes its popover; another one moves it there.
function toggleAccount(kind: AccountKind, id: string): void {
  const shown = shownAccount.value
  if (detailOpen.value && shown?.kind === kind && shown.id === id) detailOpen.value = false
  else showAccount(kind, id)
}
</script>

<template>
  <header
    class="motion-safe:animate-rise gap-x-card gap-y-group flex flex-wrap items-end justify-between"
  >
    <div class="gap-bond grid min-w-0">
      <h1
        id="wealth-title"
        tabindex="-1"
        class="font-display text-[clamp(30px,3.2cqi,44px)] leading-[1.1] font-bold tracking-[-0.03em] outline-none"
      >
        Patrimonio
      </h1>
    </div>
    <div v-if="!needsAccount" class="gap-x-group gap-y-item flex flex-wrap items-center">
      <span
        class="text-soft text-note gap-item flex items-center font-bold whitespace-nowrap"
        data-wealth-status
      >
        <span
          class="size-2 rounded-full border-[1.5px]"
          :class="status.closed ? 'border-text bg-text' : 'border-muted'"
          aria-hidden="true"
        ></span>
        {{ status.text }}
      </span>
      <NeonButton variant="primary" @click="openMonths()">{{ card.action }}</NeonButton>
    </div>
  </header>

  <NeonEmptyState v-if="needsAccount" role="status">
    Crea una cuenta de efectivo, inversión o pasivo en Configuración para ver tu patrimonio.
  </NeonEmptyState>

  <template v-else>
    <NeonWealthBalanceBar
      :totals="totals"
      class="motion-safe:animate-rise motion-safe:[animation-delay:70ms]"
    />

    <div
      class="gap-card grid min-w-0 items-stretch @min-[1100px]:grid-cols-[minmax(0,1.7fr)_minmax(300px,1fr)]"
    >
      <NeonWealthEvolution
        v-model:range="range"
        :points="chart"
        :year="year"
        :currency="currency"
        class="motion-safe:animate-rise motion-safe:[animation-delay:140ms]"
      />

      <NeonWealthMix
        :segments="mix.segments"
        :label="mix.label"
        class="motion-safe:animate-rise motion-safe:[animation-delay:140ms]"
      />
    </div>

    <NeonWealthHoldings
      :groups="groups"
      :open-account="detailOpen && shownAccount ? `${shownAccount.kind}:${shownAccount.id}` : null"
      class="motion-safe:animate-rise motion-safe:[animation-delay:210ms]"
      @open="toggleAccount"
    />
  </template>

  <NeonWealthAccountPopover
    v-model:open="detailOpen"
    :view="view"
    :target="shownAccount"
    :month="month"
  />
</template>
