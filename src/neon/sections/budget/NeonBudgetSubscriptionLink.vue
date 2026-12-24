<script setup lang="ts">
import { computed } from 'vue'

import { useSectionNavigation } from '../../../composables/useSectionNavigation'
import { projectSubscriptionCharges } from '../../../domain/subscriptions/analysis'
import { formatMoney } from '../../../lib/format'
import type { Month } from '../../../lib/month'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useUiStore } from '../../../stores/ui'

const props = defineProps<{ year: number; month: Month }>()
const financialState = useFinancialStateStore()
const ui = useUiStore().ui
const { navigateTo } = useSectionNavigation()

const expected = computed(() => {
  const { year, month } = props
  const start = new Date(Date.UTC(year, month - 1, 1)).toISOString().slice(0, 10)
  const end = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10)
  const active = financialState.subscriptions.filter((subscription) => subscription.active)
  const charges = projectSubscriptionCharges(active, start, end)
  return formatMoney(
    charges.reduce((sum, charge) => sum + charge.amount, 0),
    financialState.currency,
  )
})

function openSubscriptions(): void {
  ui.txTab = 'subscriptions'
  navigateTo('transactions')
}
</script>

<template>
  <button
    type="button"
    class="border-line text-soft outline-accent gap-group flex min-h-14 w-full items-center justify-between border-t text-start text-[15px] font-bold focus-visible:outline-2 focus-visible:-outline-offset-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.99]"
    @click="openSubscriptions"
  >
    <span>Suscripciones previstas</span>
    <span
      class="font-display gap-item inline-flex items-baseline text-[15px] font-semibold tabular-nums"
    >
      {{ expected }}
      <svg
        class="text-muted h-[1cap] w-auto flex-none self-center"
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
</template>
