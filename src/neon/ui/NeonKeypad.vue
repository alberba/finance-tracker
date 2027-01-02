<script setup lang="ts">
import { PAD_KEYS } from './keypad'

// The app's own number keypad on a phone (DESIGN.md, «Alta desde «Apuntar» en
// móvil»): digits, the decimal comma and erase.
defineProps<{ label: string }>()
const emit = defineEmits<{ press: [key: string] }>()
</script>

<template>
  <div class="grid grid-cols-3" role="group" :aria-label="label">
    <button
      v-for="key in PAD_KEYS"
      :key="key"
      type="button"
      class="font-display active:bg-panel2 outline-accent grid min-h-[clamp(44px,7.4dvb,62px)] place-items-center rounded-2xl text-[26px] font-medium tabular-nums focus-visible:outline-2 focus-visible:outline-offset-[-2px] motion-safe:transition-colors motion-safe:duration-120"
      :aria-label="key === '⌫' ? 'Borrar' : key === ',' ? 'Coma decimal' : key"
      @click="emit('press', key)"
    >
      <svg
        v-if="key === '⌫'"
        class="text-soft size-6.5"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.9"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M21 5H9l-6 7 6 7h12zM17 9l-6 6M11 9l6 6" />
      </svg>
      <template v-else>{{ key }}</template>
    </button>
  </div>
</template>
