<script setup lang="ts">
import { computed, useId } from 'vue'

import { isRecurringPurchase } from '../../domain/recurring/purchase'
import type { PendingMovement } from '../../scripts/types'
import { usePendingPurchasesStore } from './pending-purchases'

// The units of a recurring purchase in «Por confirmar»: the only figure its
// plan does not know. The price they come to shows beside them, to check it
// against the broker's.
const props = defineProps<{ item: PendingMovement }>()
const emit = defineEmits<{ submit: [event: Event] }>()

const purchases = usePendingPurchasesStore()
const reading = computed(() => purchases.read(props.item))
const hintId = useId()
</script>

<template>
  <div v-if="isRecurringPurchase(item)" class="gap-bond pbe-item grid" data-pending-units>
    <div class="gap-sibling flex flex-wrap items-center">
      <label class="text-muted gap-item text-meta flex items-center font-bold">
        Títulos
        <input
          :value="purchases.unitsOf(item)"
          inputmode="decimal"
          autocomplete="off"
          placeholder="0,00"
          :aria-label="`Títulos de ${item.description}`"
          :aria-describedby="hintId"
          class="bg-panel border-ctrl-line text-text placeholder:text-faint outline-accent rounded-field px-sibling font-display min-h-11 w-[9.5rem] border text-[16px] font-semibold tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2"
          @input="purchases.type(item.id, ($event.target as HTMLInputElement).value)"
          @keydown.enter.prevent="purchases.canConfirm(item) && emit('submit', $event)"
        />
      </label>
      <span v-if="reading.price" class="text-soft text-meta font-bold tabular-nums">
        a {{ reading.price }}
      </span>
    </div>
    <p
      :id="hintId"
      class="text-meta empty:hidden"
      :class="reading.unlike ? 'text-loss font-bold' : 'text-muted'"
      role="status"
    >
      {{ purchases.hintOf(item) }}
    </p>
  </div>
</template>
