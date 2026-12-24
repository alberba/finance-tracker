<script setup lang="ts">
// What only some people need («Más opciones», «Detalles»), folded under its
// label. A native <details>: `open` and any other attribute go to it.
defineProps<{ label: string }>()
</script>

<template>
  <details class="group/disclosure min-w-0">
    <summary
      class="text-text outline-accent gap-bond text-note inline-flex min-h-11 max-w-full cursor-pointer list-none items-center rounded-xs font-bold focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden"
    >
      {{ label }}
      <svg
        class="size-4 shrink-0 group-open/disclosure:rotate-180 motion-safe:transition-transform motion-safe:duration-160"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
    </summary>
    <slot />
  </details>
</template>
