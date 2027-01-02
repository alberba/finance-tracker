<script setup lang="ts">
import NeonButton from '../../ui/NeonButton.vue'
import type { SelectedGoal } from './view-model'

// The selected goal, under the columns or, below the desktop frame, under its
// card (which already names it): the slider with the monthly amount and, when it is off the
// amount that arrives right on the deadline, the button that sets it. Moving
// the slider only reads, and says when the goal would arrive; letting it go
// saves the amount.
defineProps<{
  name: string
  goal: SelectedGoal
  amount: number
  /** The slider is off the saved amount: the arrival is news. */
  changed: boolean
}>()
const emit = defineEmits<{ slide: [amount: number]; save: [amount: number]; edit: [] }>()

function value(event: Event): number {
  return Number((event.target as HTMLInputElement).value) || 0
}
</script>

<template>
  <section
    data-report-block="goals-selected"
    class="bg-panel border-line rounded-card gap-x-page gap-y-item p-card max-frame:p-group frame:grid-cols-[minmax(200px,1fr)_minmax(0,1.5fr)_auto] grid grid-cols-[minmax(0,1fr)] items-center border"
    aria-label="Objetivo seleccionado"
    data-goal-selected
  >
    <p class="text-block-title max-frame:sr-only font-extrabold break-words">{{ name }}</p>
    <div class="grid">
      <label class="gap-item grid">
        <span class="gap-sibling flex items-baseline justify-between">
          <span class="text-muted text-[13px] font-bold">Aportas al mes</span>
          <span class="font-display text-[20px] font-semibold tracking-[-0.02em] tabular-nums">
            {{ goal.monthly }}
          </span>
        </span>
        <input
          type="range"
          min="0"
          :max="goal.max"
          step="10"
          :value="amount"
          :aria-valuetext="`${goal.monthly}, ${goal.arrival}, ${goal.verdict}`"
          class="accent-accent min-h-11 w-full cursor-pointer"
          @input="emit('slide', value($event))"
          @change="emit('save', value($event))"
        />
      </label>
      <p class="text-note font-extrabold" data-goal-forecast>
        <span v-if="changed" :class="goal.late ? 'text-loss' : 'text-muted'">
          {{ goal.arrival }} · {{ goal.verdict }}
        </span>
      </p>
    </div>
    <div class="gap-bond frame:min-w-[150px] flex flex-wrap justify-end">
      <NeonButton v-if="goal.action" @click="emit('save', goal.action.amount)">
        {{ goal.action.label }}
      </NeonButton>
      <NeonButton data-goal-edit @click="emit('edit')">Editar</NeonButton>
    </div>
  </section>
</template>
