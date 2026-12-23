<script setup lang="ts">
// Two round arrows that walk a screen's months, from «Mes anterior» to «Mes
// siguiente». At the ends the matching arrow reads disabled and does nothing.
defineProps<{ canPrevious: boolean; canNext: boolean }>()
const emit = defineEmits<{ step: [delta: -1 | 1] }>()

const ARROW =
  'border-ctrl-line text-text outline-accent grid size-9 flex-none place-items-center rounded-full border focus-visible:outline-2 focus-visible:outline-offset-2 aria-disabled:opacity-40 motion-safe:transition-transform motion-safe:duration-140 motion-safe:active:scale-[0.97] pointer-coarse:size-11'
</script>

<template>
  <div role="group" aria-label="Cambiar de mes" class="gap-item flex flex-none">
    <button
      type="button"
      :class="ARROW"
      aria-label="Mes anterior"
      :aria-disabled="!canPrevious"
      @click="canPrevious && emit('step', -1)"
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
        <path d="M15 6l-6 6 6 6" />
      </svg>
    </button>
    <button
      type="button"
      :class="ARROW"
      aria-label="Mes siguiente"
      :aria-disabled="!canNext"
      @click="canNext && emit('step', 1)"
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
        <path d="M9 6l6 6-6 6" />
      </svg>
    </button>
  </div>
</template>
