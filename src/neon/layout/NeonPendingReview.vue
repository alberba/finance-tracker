<script setup lang="ts">
import { computed, useId } from 'vue'

import { useMoneyFormatter } from '../../composables/useMoneyFormatter'
import { isRecurringPurchase } from '../../domain/recurring/purchase'
import { categoryNameOf } from '../../domain/categories/categories'
import { formatDayMonth, formatDueLabel } from '../../lib/format'
import type { PendingMovement } from '../../domain/model'
import { todayISO } from '../../lib/dates'
import { useFinancialStateStore } from '../../stores/financial-state'
import { categoryIcon } from '../ui/category-icons'
import NeonCategoryIcon from '../ui/NeonCategoryIcon.vue'
import NeonFigureField from '../ui/NeonFigureField.vue'
import { usePendingPurchasesStore } from './pending-purchases'

// One pending on its own, with its figure large: the amount, or the units of a
// purchase, typed on the app's keypad on a phone and in the figure itself on
// desktop.
const props = defineProps<{ item: PendingMovement }>()
const emit = defineEmits<{ submit: [] }>()

const purchases = usePendingPurchasesStore()
const financialStateStore = useFinancialStateStore()
const { formatMovementAmount, formatMoney } = useMoneyFormatter()
const hintId = useId()

const purchase = computed(() => isRecurringPurchase(props.item))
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
</script>

<template>
  <div class="gap-group grid grid-cols-[minmax(0,1fr)] [@media(height<720px)]:gap-0">
    <div class="gap-sibling flex items-center" data-swap-details>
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

    <NeonFigureField
      v-if="purchase"
      :text="purchases.unitsOf(item)"
      :label="`Títulos de ${item.description}`"
      caption="Títulos"
      :decimals="12"
      :described-by="hintId"
      @input="purchases.type(item.id, $event)"
      @submit="purchases.canConfirm(item) && emit('submit')"
    >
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
    </NeonFigureField>
    <div v-else class="py-item grid justify-items-center text-center">
      <span class="text-muted text-meta font-bold" aria-hidden="true">Importe</span>
      <span
        class="font-display text-figure-lg py-item font-semibold whitespace-nowrap tabular-nums"
        data-swap-figure
      >
        {{ formatMovementAmount(item) }}
      </span>
    </div>
  </div>
</template>
