<script setup lang="ts">
import { nextTick, onMounted, useId, useTemplateRef, watch } from 'vue'

import { recoverFocus } from '../../lib/client/focus'
import { formatNumber } from '../../lib/format'
import { createBackdropDismiss } from './dialog-backdrop'
import NeonButton from './NeonButton.vue'

// Confirmation of a destructive action, or of one that changes data already kept (`safe`): a small modal
// <dialog> with the consequence in the default slot, «Cancelar» and the
// action in --color-loss. Without `confirmLabel` there is nothing to confirm:
// it only explains, and «Entendido» closes it. Escape and a press on the scrim
// cancel; focus goes back to what opened it. The `actions` slot replaces both
// buttons, for an action in several steps: whoever opened it changes the title.
const props = defineProps<{
  title: string
  confirmLabel?: string
  /** Instead of «Cancelar», when it would not say what stays. */
  cancelLabel?: string
  /** What stands in the way, folded: only whoever asks reads the breakdown. */
  uses?: Array<{ label: string; count: number }>
  /** The action is under way: closing does not answer. */
  busy?: boolean
  safe?: boolean
}>()

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ confirm: [] }>()

const dialog = useTemplateRef<HTMLDialogElement>('dialog')
const titleId = useId()
const bodyId = useId()
const backdrop = createBackdropDismiss(() => dialog.value, cancel)
let opener: HTMLElement | null = null

function sync(shouldOpen: boolean): void {
  const element = dialog.value
  if (!element) return
  if (shouldOpen && !element.open) {
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    element.showModal?.()
  } else if (!shouldOpen && element.open) {
    element.close()
    opener?.focus()
    recoverFocus()
    opener = null
  }
}

watch(open, (value) => void nextTick(() => sync(value)))
onMounted(() => sync(open.value))

// A new step never leaves the focus on its button: a second Enter would take it.
watch(
  () => props.title,
  () => {
    if (dialog.value?.open) void nextTick(() => dialog.value?.focus())
  },
)

function cancel(): void {
  if (!props.busy) open.value = false
}

function onCancel(event: Event): void {
  event.preventDefault()
  cancel()
}

function confirm(): void {
  open.value = false
  emit('confirm')
}
</script>

<template>
  <dialog
    ref="dialog"
    role="alertdialog"
    tabindex="-1"
    class="bg-panel text-text border-line rounded-popover shadow-float p-card m-auto w-[min(420px,calc(100vw-32px))] border outline-none backdrop:bg-[oklch(0%_none_none/0.55)]"
    :aria-labelledby="titleId"
    :aria-describedby="bodyId"
    @cancel="onCancel"
    @pointerdown="backdrop.pointerdown"
    @pointercancel="backdrop.pointercancel"
    @click="backdrop.click"
  >
    <div class="gap-sibling grid">
      <h2 :id="titleId" class="text-block-title font-extrabold">{{ title }}</h2>
      <p :id="bodyId" class="text-soft text-note"><slot /></p>
      <details v-if="uses" :key="title" class="group text-note">
        <summary
          class="text-text outline-accent gap-bond inline-flex min-h-11 cursor-pointer list-none items-center rounded-xs font-bold focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden"
        >
          Dónde se usa
          <svg
            class="size-4 group-open:rotate-180 motion-safe:transition-transform motion-safe:duration-160"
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
        <dl class="gap-y-item text-soft grid grid-cols-[1fr_auto]">
          <template v-for="{ label, count } in uses" :key="label">
            <dt>{{ label }}</dt>
            <dd class="font-display text-end tabular-nums">{{ formatNumber(count) }}</dd>
          </template>
        </dl>
      </details>
      <slot name="actions" :cancel="cancel">
        <div class="gap-sibling pbs-item flex flex-wrap justify-end">
          <NeonButton @click="cancel">{{
            confirmLabel ? (cancelLabel ?? 'Cancelar') : 'Entendido'
          }}</NeonButton>
          <NeonButton
            v-if="confirmLabel"
            :variant="safe ? 'primary' : undefined"
            :danger="!safe"
            @click="confirm"
            >{{ confirmLabel }}</NeonButton
          >
        </div>
      </slot>
    </div>
  </dialog>
</template>
