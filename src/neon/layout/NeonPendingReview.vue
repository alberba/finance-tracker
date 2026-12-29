<script setup lang="ts">
import { computed, useId } from 'vue'

import { useMediaQuery } from '../../composables/useMediaQuery'
import { useMoneyFormatter } from '../../composables/useMoneyFormatter'
import { isRecurringPurchase } from '../../domain/recurring/purchase'
import { categoryNameOf } from '../../lib/categories'
import { formatDayMonth, formatDueLabel } from '../../lib/format'
import type { PendingMovement } from '../../scripts/types'
import { todayISO } from '../../scripts/utils'
import { useFinancialStateStore } from '../../stores/financial-state'
import { categoryIcon } from '../ui/category-icons'
import NeonCategoryIcon from '../ui/NeonCategoryIcon.vue'
import NeonKeypad from '../ui/NeonKeypad.vue'
import { FRAME_QUERY } from '../ui/sheet-drag'
import { usePendingPurchasesStore } from './pending-purchases'

// One pending on its own, with its figure large: the amount, or the units of a
// purchase, typed on the app's keypad on a phone and in the figure itself on
// desktop.
const props = defineProps<{ item: PendingMovement }>()
const emit = defineEmits<{ submit: [] }>()

const purchases = usePendingPurchasesStore()
const financialStateStore = useFinancialStateStore()
const { formatMovementAmount, formatMoney } = useMoneyFormatter()
const desktopFrame = useMediaQuery(FRAME_QUERY)
const hintId = useId()

const purchase = computed(() => isRecurringPurchase(props.item))
const units = computed(() => purchases.unitsOf(props.item))
const reading = computed(() => purchases.read(props.item))
const category = computed(() =>
  categoryNameOf(financialStateStore.state.categories, props.item.categoryId),
)
const details = computed(() => {
  const { accountId, occurrenceDate } = props.item
  const account = financialStateStore.accounts.find(({ id }) => id === accountId)
  return [
    formatDueLabel(occurrenceDate, todayISO()),
    formatDayMonth(occurrenceDate),
    account?.name ?? accountId,
  ].join(' · ')
})
/** How long the figure is: it shrinks just enough to fit. */
const length = computed(() =>
  Math.max(1, (purchase.value ? units.value : formatMovementAmount(props.item)).length),
)
</script>

<template>
  <div class="gap-group grid grid-cols-[minmax(0,1fr)] [@media(height<720px)]:gap-0">
    <div class="pending-details gap-sibling flex items-center">
      <NeonCategoryIcon :path="categoryIcon(item.type, category)" />
      <div class="grid min-w-0 flex-1">
        <span class="truncate font-bold">{{ category || 'Sin categoría' }}</span>
        <span class="text-muted text-meta truncate">{{ details }}</span>
      </div>
      <span
        v-if="purchase"
        class="font-display text-figure-row font-semibold whitespace-nowrap tabular-nums"
      >
        {{ formatMoney(item.amount) }}
      </span>
    </div>

    <div class="py-item @container grid justify-items-center text-center">
      <span class="text-muted text-meta font-bold" aria-hidden="true">
        {{ purchase ? 'Títulos' : 'Importe' }}
      </span>
      <input
        v-if="purchase"
        :value="units"
        :inputmode="desktopFrame ? 'decimal' : 'none'"
        autocomplete="off"
        placeholder="0"
        :aria-label="`Títulos de ${item.description}`"
        :aria-describedby="hintId"
        class="pending-figure font-display text-text placeholder:text-faint caret-accent bg-transparent text-center font-semibold tabular-nums"
        :style="{ '--length': length }"
        @input="purchases.type(item.id, ($event.target as HTMLInputElement).value)"
        @keydown.enter.prevent="reading.edit && emit('submit')"
      />
      <span
        v-else
        class="pending-figure font-display font-semibold whitespace-nowrap tabular-nums"
        :style="{ '--length': length }"
      >
        {{ formatMovementAmount(item) }}
      </span>
      <div v-if="purchase" class="min-h-11">
        <p
          v-if="reading.price"
          class="motion-safe:animate-swap text-sm font-bold tabular-nums motion-safe:transition-colors"
          :class="reading.unlike ? 'text-loss' : 'text-soft'"
        >
          a {{ reading.price }}
        </p>
        <p
          :id="hintId"
          class="text-meta"
          :class="reading.unlike ? 'text-loss font-bold' : 'text-muted'"
          role="status"
        >
          {{ purchases.hintOf(item) }}
        </p>
      </div>
    </div>

    <!-- The figure keeps the focus, and with it the physical keys. -->
    <NeonKeypad
      v-if="purchase && !desktopFrame"
      label="Teclado de los títulos"
      @mousedown.prevent
      @press="purchases.press(item, $event)"
    />
  </div>
</template>

<style scoped>
/* eslint-disable css/use-baseline -- Chrome 111, Safari 18, Firefox 144; without it the view changes at once. */
:root[data-view-swap='pending-next'] .pending-details {
  view-transition-name: pending-details;
}

.pending-figure {
  view-transition-name: pending-figure;

  /* A digit of the display font is 0.72em wide. */
  inline-size: calc((var(--length) + 0.4) * 0.72em);
  max-inline-size: 100%;
  font-size: min(44px, calc(100cqi / ((var(--length) + 0.4) * 0.72)));
  letter-spacing: -0.025em;
  line-height: 56px;
  block-size: 56px;
  outline: none;
}
/* eslint-enable css/use-baseline */
</style>
