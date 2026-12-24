<script setup lang="ts">
// The bin that asks to remove one element of a list of Configuración: quiet
// next to the data, red only under the pointer.
defineProps<{ label: string }>()
</script>

<template>
  <button
    type="button"
    class="bg-panel2 text-muted outline-accent pointer-fine:hover:text-loss grid size-9 shrink-0 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-140 motion-safe:active:scale-[0.96] pointer-coarse:size-11"
    :aria-label="label"
  >
    <svg
      class="size-[18px]"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />
    </svg>
  </button>
</template>
