<script setup lang="ts">
import { nextTick, onMounted, useId, useTemplateRef, watch } from 'vue'

import { createBackdropDismiss } from './dialog-backdrop'
import NeonButton from './NeonButton.vue'

// Confirmation of a destructive action: a small modal
// <dialog> with the consequence in the default slot, «Cancelar» and the
// action in --color-loss. Without `confirmLabel` there is nothing to confirm:
// it only explains, and «Entendido» closes it. Escape and a press on the scrim
// cancel; focus goes back to what opened it.
defineProps<{
  title: string
  confirmLabel?: string
}>()

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ confirm: [] }>()

const dialog = useTemplateRef<HTMLDialogElement>('dialog')
const titleId = useId()
const bodyId = useId()
const backdrop = createBackdropDismiss(
  () => dialog.value,
  () => (open.value = false),
)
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
    opener = null
  }
}

watch(open, (value) => void nextTick(() => sync(value)))
onMounted(() => sync(open.value))

function onCancel(event: Event): void {
  event.preventDefault()
  open.value = false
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
    class="bg-panel text-text border-line rounded-popover shadow-float p-card m-auto w-[min(420px,calc(100vw-32px))] border backdrop:bg-[oklch(0%_none_none/0.55)]"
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
      <div class="gap-sibling pbs-item flex flex-wrap justify-end">
        <NeonButton @click="open = false">{{ confirmLabel ? 'Cancelar' : 'Entendido' }}</NeonButton>
        <NeonButton v-if="confirmLabel" danger @click="confirm">{{ confirmLabel }}</NeonButton>
      </div>
    </div>
  </dialog>
</template>
