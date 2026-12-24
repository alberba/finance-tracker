<script setup lang="ts">
import { useBarTitleSlot } from './bar-title-slot'

// The title of a section in the mobile top bar (DESIGN.md, «Barra superior
// móvil»): the bar is static markup of the frame, so this teleports the title
// into its slot, and while it is there the brand gives way. It is only a
// visual copy: the page keeps its own heading for screen readers and focus. A
// title too long for the room the buttons leave is set smaller, not cut: its
// widest letters take 0.735em each on average.
defineProps<{ title: string }>()

const slot = useBarTitleSlot()
</script>

<template>
  <Teleport v-if="slot" :to="slot">
    <p
      class="font-display text-text truncate text-[length:min(clamp(22px,6.8vw,30px),100cqi/(var(--title-letters)*0.735))] leading-[1.1] font-bold tracking-[-0.03em]"
      :style="{ '--title-letters': title.length }"
      data-bar-title
      aria-hidden="true"
    >
      {{ title }}
    </p>
  </Teleport>
</template>
