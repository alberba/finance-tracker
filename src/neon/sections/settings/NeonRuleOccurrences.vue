<script setup lang="ts">
import NeonButton from '../../ui/NeonButton.vue'
import type { OccurrenceHistoryRow } from './view-model'

// What a rule has generated (#664): each due date with its state and, once
// fulfilled, the Movement it is linked to.
defineProps<{ occurrences: readonly OccurrenceHistoryRow[] }>()
const emit = defineEmits<{ openMovement: [transactionId: string] }>()
</script>

<template>
  <ul class="gap-sibling grid list-none">
    <li
      v-for="occurrence in occurrences"
      :key="occurrence.id"
      class="border-line gap-item pbs-sibling grid border-t"
      :data-occurrence-id="occurrence.id"
      :data-occurrence-status="occurrence.status"
    >
      <div class="gap-x-sibling gap-y-bond flex flex-wrap items-baseline justify-between">
        <span class="text-[15px] font-bold">{{ occurrence.description }}</span>
        <span
          class="rounded-pill text-meta px-item py-bond inline-flex font-extrabold"
          :class="occurrence.fulfilled ? 'bg-panel2 text-gain' : 'bg-panel2 text-muted'"
          data-occurrence-status-label
          >{{ occurrence.statusLabel }}</span
        >
      </div>
      <div class="text-muted text-note gap-x-item flex flex-wrap items-baseline">
        <span>{{ occurrence.dateLabel }}</span>
        <span aria-hidden="true">·</span>
        <span class="font-display text-soft font-semibold tabular-nums">{{
          occurrence.plannedAmount
        }}</span>
      </div>
      <div
        v-if="occurrence.linked && occurrence.movementLabel"
        class="gap-item flex flex-wrap items-center justify-between"
      >
        <span class="text-soft text-note" data-occurrence-movement>{{
          occurrence.movementLabel
        }}</span>
        <NeonButton
          :aria-label="`Ver movimiento de ${occurrence.description}`"
          :data-occurrence-movement-link="occurrence.transactionId ?? undefined"
          @click="occurrence.transactionId && emit('openMovement', occurrence.transactionId)"
        >
          Ver movimiento
        </NeonButton>
      </div>
    </li>
  </ul>
</template>
