<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'

import { hapticTick } from './haptics'
import { OPEN_WIDTH, sideOf, swipedFar, swipeOutcome, type SwipeSide } from './row-swipe'
import { FLICK_WINDOW_MS, TAP_SLOP } from './sheet-drag'
import { spring } from './spring'

export interface SwipeAction {
  text: string
  /** Accessible name of its button. */
  label: string
  /** Path of its 24px stroke icon. */
  icon: string
  /** What the pill says once done, filling the row. Without it the row goes back to its place. */
  done?: string
  gain?: boolean
}

// A row with an action on each side (DESIGN.md, «Fila que se desliza»): a pill
// that stretches with the finger. A soft swipe leaves it open as a button; a
// long or hard one does it, and the pill fills the row to say so. A shortcut
// only: whatever it does has to be reachable by pressing the row too.
const props = defineProps<{
  actions: Record<SwipeSide, SwipeAction>
  /** What was asked for is under way: the row takes no gestures, and comes back if it fails. */
  busy?: boolean
}>()
/** The side whose button is open. */
const rest = defineModel<SwipeSide | null>('rest', { required: true })
const emit = defineEmits<{
  /** A finger is on it. */
  touch: []
  /** Pressed, not swiped. */
  press: []
  act: [side: SwipeSide]
}>()

const root = useTemplateRef<HTMLElement>('root')
/** The action underneath: none until a swipe, and it stays while the row slides back over it. */
const side = ref<SwipeSide | null>(null)
/** Past the middle: releasing does it. */
const far = ref(false)
const finished = ref(false)

/** Room (px) around the pill. */
const PILL_GAP = 7
/** How far (px) the row jumps ahead of the finger once past the middle. */
const MAGNET = 16

let offset = 0
/** Where the finger has taken it, without the jump. */
let dragged = 0
/** 0 behind the middle, 1 past it. */
let pull = 0
let stopRow = () => {}
let stopPull = () => {}

const clamp = (value: number) => Math.min(1, Math.max(0, value))
const width = () => root.value?.offsetWidth ?? 0

/** Straight to the element: the row moves every frame. */
function place(value: number): void {
  offset = value
  if (value) side.value = sideOf(value)
  const travel = Math.abs(value)
  const pill = Math.max(0, travel - PILL_GAP * 2)
  const style = root.value?.style
  style?.setProperty('--swipe-x', `${value}px`)
  style?.setProperty('--swipe-corner', `${Math.min(18, travel / 4)}px`)
  style?.setProperty('--swipe-pill', `${pill}px`)
  style?.setProperty('--swipe-show', String(clamp(pill / 40)))
  style?.setProperty('--swipe-text', String(clamp((pill - 70) / 30)))
}

function glide(to: number, velocity = 0, options: { stiffness?: number; damping?: number } = {}) {
  stopRow()
  stopRow = spring({ from: offset, to, velocity, ...options }, place)
}

function follow(): void {
  const ahead = dragged + Math.sign(dragged) * pull * MAGNET
  place(Math.max(-width(), Math.min(width(), ahead)))
}

function setFar(value: boolean): void {
  if (far.value === value) return
  far.value = value
  if (value) hapticTick()
  stopPull()
  stopPull = spring({ from: pull, to: value ? 1 : 0, stiffness: 620, damping: 26 }, (next) => {
    pull = next
    if (dragging) follow()
  })
}

const settled = () => (rest.value ? (rest.value === 'right' ? OPEN_WIDTH : -OPEN_WIDTH) : 0)

function release(): void {
  stopPull()
  pull = 0
  far.value = false
}

function act(from: SwipeSide, velocity = 0): void {
  release()
  if (props.actions[from].done) {
    finished.value = true
    // Past critical: the pill arrives at the edge without going over it.
    const speed = from === 'right' ? Math.max(velocity, 0.6) : Math.min(velocity, -0.6)
    glide(from === 'right' ? width() : -width(), speed, { stiffness: 260, damping: 34 })
  } else glide(0, velocity)
  emit('act', from)
}

let start: { x: number; y: number; from: number; pointerId: number } | null = null
let samples: Array<{ x: number; at: number }> = []
let dragging = false
let swallowClick = false

function onDown(event: PointerEvent): void {
  swallowClick = false
  emit('touch')
  if (props.busy || dragging) return
  if (event.isPrimary === false || event.button > 0) return
  start = { x: event.clientX, y: event.clientY, from: 0, pointerId: event.pointerId }
  samples = [{ x: event.clientX, at: event.timeStamp }]
}

function onMove(event: PointerEvent): void {
  if (!start || event.pointerId !== start.pointerId) return
  const dx = event.clientX - start.x
  if (!dragging) {
    const dy = Math.abs(event.clientY - start.y)
    if (Math.max(Math.abs(dx), dy) <= TAP_SLOP) return
    // Going up or down is scrolling the list.
    if (dy >= Math.abs(dx)) return void (start = null)
    root.value?.setPointerCapture?.(event.pointerId)
    swallowClick = true
    dragging = true
    // Caught wherever it was, even still moving.
    stopRow()
    start.from = offset
  }
  samples = samples.filter(({ at }) => event.timeStamp - at <= FLICK_WINDOW_MS)
  samples.push({ x: event.clientX, at: event.timeStamp })
  dragged = start.from + dx
  setFar(swipedFar(dragged, width()))
  follow()
}

function onEnd(event: PointerEvent): void {
  if (!start || event.pointerId !== start.pointerId) return
  const wasDragging = dragging
  start = null
  dragging = false
  if (!wasDragging) return
  if (event.type === 'pointercancel' || props.busy) {
    release()
    glide(settled())
    return
  }
  const [first] = samples.filter(({ at }) => event.timeStamp - at <= FLICK_WINDOW_MS)
  const elapsed = first ? event.timeStamp - first.at : 0
  const velocity = first && elapsed > 0 ? (event.clientX - first.x) / elapsed : 0
  const outcome = swipeOutcome(dragged, width(), velocity)
  const to = sideOf(dragged)
  rest.value = outcome === 'open' ? to : null
  if (outcome === 'act') return act(to, velocity)
  release()
  glide(outcome === 'open' ? (to === 'right' ? OPEN_WIDTH : -OPEN_WIDTH) : 0, velocity)
}

/** The click a swipe ends in is not a press, and pressing an open row only closes it. */
function onRowClick(event: MouseEvent): void {
  const swiped = swallowClick
  swallowClick = false
  // A click from the keyboard or a screen reader has no `detail`: it always is a press.
  if (event.detail === 0 || (!swiped && !rest.value)) emit('press')
  else if (!swiped) rest.value = null
}

function pressAction(): void {
  const pressed = rest.value
  if (!pressed) return
  rest.value = null
  act(pressed)
}

onMounted(() => place(settled()))
// Closed from outside: another row was touched.
watch(rest, (value) => {
  if (!value && !dragging && !finished.value) glide(0)
})
watch(
  () => props.busy,
  (busy) => {
    if (busy || !finished.value) return
    finished.value = false
    glide(0)
  },
)
onBeforeUnmount(() => {
  stopRow()
  stopPull()
})
</script>

<template>
  <div
    ref="root"
    class="bg-panel relative touch-pan-y overflow-clip select-none"
    @pointerdown="onDown"
    @pointermove="onMove"
    @pointerup="onEnd"
    @pointercancel="onEnd"
  >
    <button
      v-if="side"
      type="button"
      class="outline-accent absolute inset-y-[7px] grid w-(--swipe-pill) place-items-center overflow-clip rounded-[18px] text-sm font-extrabold whitespace-nowrap opacity-(--swipe-show) focus-visible:outline-2 focus-visible:-outline-offset-2 motion-safe:transition-[background-color,color,scale] motion-safe:duration-160 motion-safe:active:scale-[0.97]"
      :class="[
        side === 'right' ? 'left-[7px]' : 'right-[7px]',
        !far && !finished
          ? 'bg-line text-text'
          : actions[side].gain
            ? 'bg-gain text-bg'
            : 'bg-text text-bg',
      ]"
      :inert="!rest"
      :aria-hidden="!rest || undefined"
      :aria-label="actions[side].label"
      data-swipe-action
      @click="pressAction"
    >
      <span
        :key="String(finished)"
        class="gap-item flex items-center"
        :class="finished && 'motion-safe:animate-swap'"
      >
        <svg
          class="swipe-icon size-5 shrink-0"
          :class="[far && 'scale-120', finished && 'swipe-draw']"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.5"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path :d="actions[side].icon" pathLength="1" />
        </svg>
        <span :class="!finished && 'opacity-(--swipe-text)'">
          {{ finished ? actions[side].done : actions[side].text }}
        </span>
      </span>
    </button>
    <div
      class="bg-panel2 relative translate-x-(--swipe-x) overflow-clip rounded-(--swipe-corner)"
      @click="onRowClick"
    >
      <slot />
    </div>
  </div>
</template>

<style scoped>
@media (prefers-reduced-motion: no-preference) {
  .swipe-icon {
    transition: scale 340ms cubic-bezier(0.34, 1.7, 0.5, 1);
  }
  .swipe-draw path {
    stroke-dasharray: 1;
    animation: swipe-draw 360ms cubic-bezier(0.23, 1, 0.32, 1) 90ms backwards;
  }
}
@keyframes swipe-draw {
  from {
    stroke-dashoffset: 1;
  }
}
</style>
