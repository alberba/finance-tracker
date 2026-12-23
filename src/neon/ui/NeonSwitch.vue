<script setup lang="ts">
// Switch: a 48×28 track with a knob, in the accent color
// when on. A real button with role=switch, named by `label`.
defineProps<{ label: string }>()
const on = defineModel<boolean>({ required: true })
</script>

<template>
  <button
    type="button"
    role="switch"
    :aria-checked="on"
    :aria-label="label"
    class="outline-accent pointer-coarse:after:-inset-item relative h-7 w-12 shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-140 motion-safe:active:scale-[0.96] pointer-coarse:after:absolute pointer-coarse:after:content-['']"
    :class="on ? 'bg-accent' : 'inset-ring-ctrl-line inset-ring'"
    @click="on = !on"
  >
    <span
      class="top-bond absolute size-5 rounded-full motion-safe:transition-[inset-inline-start] motion-safe:duration-160"
      :class="on ? 'bg-on-accent inset-s-card' : 'bg-muted inset-s-bond'"
      aria-hidden="true"
    />
  </button>
</template>
