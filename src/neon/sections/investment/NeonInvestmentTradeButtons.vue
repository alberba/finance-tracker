<script setup lang="ts">
import { OPERATION_ICONS } from './asset-icons'

// «Comprar» and «Vender» at the head of an account's movements, on both frames.
const emit = defineEmits<{ buy: [event: MouseEvent]; sell: [event: MouseEvent] }>()

const SIDES = [
  { value: 'buy', label: 'Comprar' },
  { value: 'sell', label: 'Vender' },
] as const
</script>

<template>
  <div class="gap-item flex items-center">
    <button
      v-for="side in SIDES"
      :key="side.value"
      type="button"
      class="rounded-pill gap-item ps-group pe-group inline-flex min-h-11 items-center text-[14px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:active:scale-[0.97]"
      :class="
        side.value === 'buy'
          ? 'bg-accent text-on-accent outline-text'
          : 'bg-panel2 text-text outline-accent'
      "
      @click="side.value === 'buy' ? emit('buy', $event) : emit('sell', $event)"
    >
      <svg
        class="size-[18px]"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path :d="OPERATION_ICONS[side.value]" />
      </svg>
      {{ side.label }}
    </button>
  </div>
</template>
