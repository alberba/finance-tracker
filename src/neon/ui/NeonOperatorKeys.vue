<script setup lang="ts">
import { OPERATORS, type Operator } from '../../lib/sum-input'

// The row of operators over the app's number keypad on a phone (DESIGN.md,
// «Alta desde «Apuntar» en móvil»).
defineProps<{
  /** The operator waiting for its second figure. */
  active?: Operator
}>()
const emit = defineEmits<{ operate: [op: Operator]; settle: [] }>()

const KEY =
  'bg-panel2 text-soft font-display active:bg-ctrl-line outline-accent rounded-pill grid min-h-11 place-items-center text-[20px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-[background-color,scale] motion-safe:duration-140 motion-safe:ease-out motion-safe:active:scale-[0.97]'
</script>

<template>
  <div class="gap-item grid grid-cols-5" role="group" aria-label="Operaciones">
    <button
      v-for="{ op, label } in OPERATORS"
      :key="op"
      type="button"
      :class="[KEY, active === op && 'bg-sel-bg! text-sel-text!']"
      :aria-label="label"
      @click="emit('operate', op)"
    >
      {{ op }}
    </button>
    <button type="button" :class="KEY" aria-label="Resolver" @click="emit('settle')">=</button>
  </div>
</template>
