<script setup lang="ts">
// A block of «Mis reportes» (DESIGN.md, Tarjeta): the panel with its 22px
// radius and the card padding, narrower in a small container. The caller adds
// the gap and the rest of its layout with `class`.
</script>

<template>
  <section
    class="bg-panel border-line rounded-card p-card @max-lg:p-group flex min-w-0 flex-col border"
  >
    <slot />
  </section>
</template>
