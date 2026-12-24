<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'

// An action nobody takes by accident (DESIGN.md, «Botón de mantener pulsado»):
// it answers only once held, with the pointer or with Enter or Space, while it
// fills up. Letting go before that does nothing.
const emit = defineEmits<{ confirm: [] }>()

const HOLD_MS = 1800
const holding = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined

function press(): void {
  release()
  holding.value = true
  timer = setTimeout(() => {
    release()
    emit('confirm')
  }, HOLD_MS)
}

function release(): void {
  clearTimeout(timer)
  holding.value = false
}

onBeforeUnmount(release)

// Voice control and screen readers click without a pointer: they cannot hold.
function onClick(event: MouseEvent): void {
  if (event.detail === 0) emit('confirm')
}
</script>

<template>
  <button
    type="button"
    class="rounded-pill border-loss text-loss outline-accent px-card relative inline-flex min-h-11 touch-none items-center justify-center overflow-hidden border text-[14px] font-extrabold whitespace-nowrap select-none [-webkit-touch-callout:none] focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
    @pointerdown.left="press"
    @pointerup="release"
    @pointerleave="release"
    @pointercancel="release"
    @contextmenu.prevent
    @keydown.enter.space.prevent="$event.repeat || press()"
    @keyup.enter.space.prevent="release"
    @blur="release"
    @click="onClick"
  >
    <span
      class="bg-loss absolute inset-0 origin-left opacity-25 rtl:origin-right"
      :class="holding ? 'scale-x-100 transition-transform ease-linear' : 'scale-x-0'"
      :style="{ transitionDuration: `${HOLD_MS}ms` }"
      aria-hidden="true"
    />
    <span class="relative"><slot /></span>
  </button>
</template>
