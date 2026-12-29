<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'

import { recoverFocus } from '../../lib/client/focus'
import { createBackdropDismiss } from './dialog-backdrop'
import { useDiscardGuard } from './discard-guard'
import NeonDiscardDialog from './NeonDiscardDialog.vue'
import {
  dragOffset,
  FLICK_WINDOW_MS,
  FRAME_QUERY,
  releaseVelocity,
  shouldCloseSheet,
  TAP_SLOP,
} from './sheet-drag'
import NeonScrollArea from './NeonScrollArea.vue'

// Detail panel (DESIGN.md, Panel de detalle): the detail or
// edit view of one element of a section. A modal <dialog>: a full-height side
// panel on the desktop frame, a bottom sheet below it. It closes with its
// button, Escape, the scrim and, as a sheet, by dragging the grip or the
// header; with something typed, all but the button ask first (`useDiscardGuard`).
// Focus goes back to what opened it. Every detail panel is the same
// size, whatever the section.
const props = defineProps<{
  title: string
  /** Small label over the title («Pendiente»). */
  kicker?: string
  /** Names the arrow before the title that goes back to the view this one came from. */
  backLabel?: string
  /**
   * Where the focus goes back on close, when it is not what had it on open:
   * a panel opened from another one (a list sheet) would hand it to a row
   * that is already gone.
   */
  returnFocus?: HTMLElement | null
  /** It opens with something typed before, which closing would lose. */
  typed?: boolean
}>()

const open = defineModel<boolean>('open', { required: true })
/** `opened`: it is on screen, scrolled to its start. `closed`: the exit finished and the focus is back where it belongs. */
const emit = defineEmits<{ opened: []; closed: []; back: [] }>()

const EXIT_MS = 200
const PANEL_EXIT_MS = 240
const PANEL_EXIT_EASE = 'cubic-bezier(0.4, 0, 1, 1)'
// The side panel's content arrives after the panel: the header, each block of
// the body, the footer, 45ms apart from 120ms (DESIGN.md, `anim-panel`).
const CONTENT_MS = 320
const CONTENT_DELAY_MS = 120
const CONTENT_STEP_MS = 45
const CONTENT_STEPS = 7
const RETURN_MS = 320
const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)'
const EASE_DRAWER = 'cubic-bezier(0.32, 0.72, 0, 1)'

const dialog = useTemplateRef<HTMLDialogElement>('dialog')
const scrollArea = useTemplateRef('scrollArea')
const guard = useDiscardGuard(
  dialog,
  () => (open.value = false),
  () => props.typed,
)
const { asking } = guard
const backdrop = createBackdropDismiss(() => dialog.value, guard.dismiss)
/** For a sheet that stays open after saving: what was typed is no longer at stake. */
defineExpose({ typedSaved: guard.reset })
let opener: HTMLElement | null = null
let animations: Animation[] = []
let syncRun = 0
let dragging = false
let dragOffsetPx = 0

function track(animation: Animation): Animation {
  // Cancelling an animation rejects its `finished` promise; settle it here so
  // an interrupted panel never leaves an unhandled rejection behind.
  void animation.finished.catch(() => undefined)
  animations.push(animation)
  return animation
}

function isSheetLayout(): boolean {
  return !window.matchMedia?.(FRAME_QUERY).matches
}

function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

/** As a side panel, brings its content in after the panel, block by block. */
function animateContentIn(element: HTMLDialogElement): void {
  if (isSheetLayout() || typeof element.animate !== 'function' || prefersReducedMotion()) return
  const blocks = element.querySelectorAll<HTMLElement>(
    '[data-sheet-handle], [data-detail-body] > *, [data-detail-footer]',
  )
  blocks.forEach((block, index) => {
    track(
      block.animate(
        { opacity: [0, 1], transform: ['translateX(16px)', 'none'] },
        {
          duration: CONTENT_MS,
          delay: CONTENT_DELAY_MS + Math.min(index, CONTENT_STEPS) * CONTENT_STEP_MS,
          easing: EASE_OUT,
          fill: 'backwards',
        },
      ),
    )
  })
}

function stopAnimations(): void {
  const running = animations
  animations = []
  running.forEach((animation) => {
    try {
      animation.cancel()
    } catch {
      // A finished or already cancelled animation is not an error.
    }
  })
}

/** Slides the panel (and its scrim) out through where it came in, then resolves. */
async function animateOut(element: HTMLDialogElement, fromPx: number): Promise<void> {
  if (typeof element.animate !== 'function' || prefersReducedMotion()) return
  const options = { duration: EXIT_MS, easing: EASE_OUT }
  const keyframes = { opacity: [1, 0] }
  try {
    if (!isSheetLayout()) {
      // The side panel goes back out through its edge, whole and a bit faster.
      const panel = { duration: PANEL_EXIT_MS, easing: PANEL_EXIT_EASE }
      track(element.animate(keyframes, { ...panel, pseudoElement: '::backdrop' }))
      const exit = track(element.animate({ transform: ['none', 'translateX(100%)'] }, panel))
      await exit.finished
      return
    }
    track(element.animate(keyframes, { ...options, pseudoElement: '::backdrop' }))
    // A dragged sheet keeps going down from where the finger left it.
    const exit = track(
      element.animate(
        {
          transform: [`translateY(${fromPx}px)`, `translateY(${fromPx + 48}px)`],
          opacity: [1, 0],
        },
        options,
      ),
    )
    await exit.finished
  } catch {
    // An interrupted animation (the panel opened again) is not an error.
  }
}

async function sync(shouldOpen: boolean): Promise<void> {
  const element = dialog.value
  if (!element) return
  const run = ++syncRun
  guard.reset()
  stopAnimations()
  element.style.transition = ''
  if (shouldOpen) {
    if (!element.open) {
      opener =
        props.returnFocus ??
        (document.activeElement instanceof HTMLElement ? document.activeElement : null)
      element.showModal?.()
    }
    element.style.transform = ''
    dragOffsetPx = 0
    scrollArea.value?.scroller?.scrollTo({ top: 0, behavior: 'instant' })
    animateContentIn(element)
    emit('opened')
  } else if (element.open) {
    await animateOut(element, dragOffsetPx)
    if (run !== syncRun || open.value) return
    animations = []
    element.close()
    element.style.transform = ''
    dragOffsetPx = 0
    opener?.focus()
    recoverFocus()
    opener = null
    emit('closed')
  }
}

watch(open, (value) => void nextTick(() => sync(value)))
onMounted(() => void sync(open.value))
onBeforeUnmount(() => {
  syncRun++
  stopAnimations()
})

// Dragging the grip and the header, as a bottom sheet only.
const DRAG_IGNORE = 'button, a, input, select, textarea, summary, label, [role="button"]'
let dragStart: { y: number; at: number; pointerId: number } | null = null
let lastSample: { y: number; at: number } | null = null
let previousSample: { y: number; at: number } | null = null

function onDragStart(event: PointerEvent): void {
  if (!isSheetLayout() || dragStart) return
  if (event.isPrimary === false || event.button > 0) return
  if ((event.target as Element).closest(DRAG_IGNORE)) return
  dragStart = { y: event.clientY, at: event.timeStamp, pointerId: event.pointerId }
  previousSample = lastSample = { y: event.clientY, at: event.timeStamp }
  dragging = false
  dragOffsetPx = 0
  if (dialog.value) dialog.value.style.transition = 'none'
  ;(event.currentTarget as Element).setPointerCapture?.(event.pointerId)
}

function onDragMove(event: PointerEvent): void {
  if (!dragStart || !dialog.value || event.pointerId !== dragStart.pointerId) return
  const delta = event.clientY - dragStart.y
  // A tap or a short tremor does not move the sheet.
  if (!dragging) {
    if (Math.abs(delta) <= TAP_SLOP) return
    dragging = true
  }
  previousSample = lastSample
  lastSample = { y: event.clientY, at: event.timeStamp }
  dragOffsetPx = dragOffset(delta)
  dialog.value.style.transform = `translateY(${dragOffsetPx}px)`
}

function onDragEnd(event: PointerEvent): void {
  const element = dialog.value
  if (!dragStart || !element || !previousSample || !lastSample) return
  if (event.pointerId !== dragStart.pointerId) return
  const wasDragging = dragging
  if (!open.value) {
    dragStart = lastSample = previousSample = null
    dragging = false
    return
  }
  const offset = Math.max(dragOffset(event.clientY - dragStart.y), 0)
  // A finger that stopped before lifting is not a flick: only the last, fresh
  // segment counts. A cancelled gesture (the system took it) never closes.
  const fresh = event.timeStamp - lastSample.at <= FLICK_WINDOW_MS
  const velocity = fresh ? releaseVelocity(previousSample, lastSample) : 0
  const close =
    wasDragging &&
    event.type !== 'pointercancel' &&
    shouldCloseSheet(offset, element.getBoundingClientRect().height, velocity)
  dragStart = lastSample = previousSample = null
  dragging = false
  if (close && guard.dismiss()) {
    element.style.transition = ''
    return
  }
  dragOffsetPx = 0
  if (wasDragging) {
    element.style.transition = `transform ${RETURN_MS}ms ${EASE_DRAWER}`
    element.style.transform = ''
  } else {
    element.style.transition = ''
    element.style.transform = ''
  }
}
</script>

<template>
  <dialog
    ref="dialog"
    class="bg-panel text-text rounded-t-sheet shadow-sheet frame:m-0 frame:ms-auto frame:h-(--ui-dvh) frame:max-h-(--ui-dvh) frame:w-[min(460px,100%)] frame:max-w-none frame:rounded-none frame:border-s frame:border-line frame:shadow-float motion-safe:max-frame:open:animate-sheet-in motion-safe:frame:open:animate-side-in motion-safe:backdrop:animate-fade-in mx-auto mbs-auto mbe-0 max-h-[88%] w-full max-w-140 overflow-hidden p-0 backdrop:bg-[oklch(0%_none_none/0.55)] open:flex open:flex-col"
    :aria-label="title"
    data-swap-panel
    @pointerdown="backdrop.pointerdown"
    @pointercancel="backdrop.pointercancel"
    @click="backdrop.click"
  >
    <div class="frame:h-full flex max-h-[inherit] min-h-0 flex-col">
      <div
        class="frame:cursor-auto frame:px-card frame:pbs-card px-group pbs-sibling touch-none"
        data-sheet-handle
        @pointerdown="onDragStart"
        @pointermove="onDragMove"
        @pointerup="onDragEnd"
        @pointercancel="onDragEnd"
      >
        <div
          class="bg-ctrl-line frame:hidden rounded-pill mbe-group mx-auto h-1 w-9"
          aria-hidden="true"
        ></div>
        <header class="gap-group pbe-sibling flex items-start justify-between">
          <button
            v-if="backLabel"
            type="button"
            class="text-soft outline-accent -ms-sibling -me-item grid size-[44px] shrink-0 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-140 motion-safe:ease-out motion-safe:active:scale-[0.97]"
            :aria-label="backLabel"
            @click="emit('back')"
          >
            <svg
              class="size-[22px]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
          <div class="gap-item grid min-w-0 flex-1" :class="backLabel && 'self-center'">
            <p v-if="kicker" class="text-muted text-label tracking-label font-extrabold uppercase">
              {{ kicker }}
            </p>
            <h2
              class="font-display text-h1-detail tracking-h1 leading-[1.15] font-bold break-words"
            >
              {{ title }}
            </h2>
          </div>
          <button
            type="button"
            class="border-ctrl-line text-soft outline-accent grid size-[44px] shrink-0 place-items-center rounded-full border focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-140 motion-safe:ease-out motion-safe:active:scale-[0.97]"
            aria-label="Cerrar"
            @click="open = false"
          >
            <svg
              class="size-[20px]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </header>
      </div>
      <NeonScrollArea
        ref="scrollArea"
        axis="y"
        class="flex-1"
        scroller-class="frame:px-card frame:gap-card gap-group px-group pbe-group frame:pbe-card grid grid-cols-[minmax(0,1fr)] content-start overscroll-contain"
        data-detail-body
      >
        <slot />
      </NeonScrollArea>
      <footer
        v-if="$slots.footer"
        data-detail-footer
        class="border-line frame:px-card frame:pbe-card gap-sibling px-group pbs-group flex flex-wrap justify-end border-t pbe-[calc(var(--spacing-card)+env(safe-area-inset-bottom,0px))]"
      >
        <slot name="footer" />
      </footer>
    </div>
    <NeonDiscardDialog v-model:open="asking" @discard="open = false" />
  </dialog>
</template>
