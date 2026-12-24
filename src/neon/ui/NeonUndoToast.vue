<script setup lang="ts">
import { nextTick, onBeforeUnmount, useTemplateRef, watch } from 'vue'

// «Aviso con deshacer» (DESIGN.md): confirms what was just done and offers to
// revert it for 10s, which do not run while it holds the focus or the pointer.
// Inverted box (text on the canvas color), «Deshacer» on the right. A manual popover, so it sits in the top layer above an open panel.
// `open` drops back to false when the time runs out, after «Deshacer» or when
// a new message replaces this one (the parent sets it again).
const props = defineProps<{ message: string }>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ undo: [] }>()

const VISIBLE_MS = 10_000

const toast = useTemplateRef<HTMLElement>('toast')
let timer: ReturnType<typeof setTimeout> | undefined

function reducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

function show(element: HTMLElement): void {
  if (typeof element.showPopover === 'function') {
    if (element.matches(':popover-open')) element.hidePopover()
    element.showPopover()
  }
  if (typeof element.animate === 'function' && !reducedMotion()) {
    element.animate(
      { opacity: [0, 1], transform: ['translateY(16px)', 'translateY(0)'] },
      { duration: 260, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
    )
  }
  countDown()
}

const hold = (): void => clearTimeout(timer)

/** Starts the time over, unless the focus or the pointer is still on it. */
function countDown(): void {
  hold()
  if (!open.value || toast.value?.matches(':hover, :focus-within')) return
  timer = setTimeout(() => (open.value = false), VISIBLE_MS)
}

function hide(element: HTMLElement): void {
  clearTimeout(timer)
  if (typeof element.hidePopover === 'function' && element.matches(':popover-open')) {
    element.hidePopover()
  }
}

watch(
  [open, () => props.message],
  ([value]) =>
    void nextTick(() => {
      const element = toast.value
      if (!element) return
      if (value) show(element)
      else hide(element)
    }),
)

onBeforeUnmount(() => clearTimeout(timer))

function undo(): void {
  emit('undo')
  open.value = false
}
</script>

<template>
  <div
    ref="toast"
    popover="manual"
    role="status"
    class="neon-undo bg-text text-bg rounded-field frame:inset-x-auto frame:inset-e-24 frame:inset-be-card frame:w-[min(420px,calc(100vw-120px))] inset-x-group gap-sibling ps-group pe-item fixed inset-bs-auto inset-be-[calc(96px+env(safe-area-inset-bottom,0px))] m-0 hidden min-h-[52px] items-center justify-between border-0 text-[15px] font-bold open:flex"
    data-undo-toast
    @pointerenter="hold"
    @pointerleave="countDown"
    @focusin="hold"
    @focusout="countDown"
  >
    <span class="min-w-0">{{ message }}</span>
    <button
      type="button"
      class="neon-undo-action outline-bg rounded-pill px-group min-h-11 shrink-0 text-[15px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2"
      @click="undo"
    >
      Deshacer
    </button>
  </div>
</template>

<style scoped>
.neon-undo {
  box-shadow: 0 12px 30px -10px oklch(0% 0 none / 0.6);
}

.neon-undo-action {
  color: color-mix(in oklch, var(--color-accent), black 30%);
}
</style>
