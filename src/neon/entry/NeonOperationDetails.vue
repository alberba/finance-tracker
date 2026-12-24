<script setup lang="ts">
import { computed, useId, watch } from 'vue'

import type { InvestmentSide } from '../../scripts/types'
import { ACCOUNT_ICON } from './entry-types'

// What an operation already brings filled in (accounts, category and time)
// behind one row that still says where the money goes and under which category.
// The fields stay mounted, and the row unfolds by itself when one is missing.
const props = defineProps<{
  side: InvestmentSide
  brokerName?: string
  investmentAccountName?: string
  categoryName?: string
  /** One of the fields inside is empty. */
  incomplete: boolean
}>()

const open = defineModel<boolean>('open', { required: true })
const panelId = useId()

const route = computed(() => {
  // An opening takes no money out of the broker's account.
  const accounts = [
    props.side !== 'opening' && props.brokerName,
    props.investmentAccountName,
  ].filter(Boolean)
  return (props.side === 'sell' ? accounts.toReversed() : accounts).join(' → ')
})
// A category named like the account it is bought into is already said.
const category = computed(() =>
  props.categoryName === props.investmentAccountName ? undefined : props.categoryName,
)
const summary = computed(() => [route.value, category.value].filter(Boolean).join(' · '))

watch(
  () => props.incomplete,
  (incomplete) => {
    if (incomplete) open.value = true
  },
  { immediate: true },
)
</script>

<template>
  <div class="gap-group grid">
    <button
      type="button"
      class="bg-bg rounded-field gap-sibling px-sibling py-item outline-accent flex min-h-14 min-w-0 items-center text-start font-bold focus-visible:outline-2 focus-visible:outline-offset-2"
      :aria-expanded="open"
      :aria-controls="panelId"
      data-operation-details
      @click="open = !open"
    >
      <span
        class="bg-panel2 text-soft grid size-8 shrink-0 place-items-center rounded-lg"
        aria-hidden="true"
      >
        <svg
          class="size-4.5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path :d="ACCOUNT_ICON" />
        </svg>
      </span>
      <span class="gap-bond grid min-w-0 flex-1">
        <span class="text-muted text-[11px] leading-none">Cuentas, categoría y hora</span>
        <span class="wrap-anywhere">{{ summary }}</span>
      </span>
      <svg
        class="text-muted size-4 shrink-0 motion-safe:transition-transform motion-safe:duration-160"
        :class="open && 'rotate-180'"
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
    <div v-show="open" :id="panelId" class="gap-group grid">
      <slot />
    </div>
  </div>
</template>
