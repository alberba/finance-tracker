import { onBeforeUnmount, ref, watch, type Ref } from 'vue'

/** How long a finger rests before the chart is read instead of the page scrolled. */
export const SCRUB_HOLD_MS = 140
/** A finger that travels farther than this (px) before the hold is scrolling. */
const SCRUB_SLOP = 10

/** The index of the position (percent of the plot) closest to `percent`; -1 without positions. */
export function nearestPoint(positions: readonly number[], percent: number): number {
  let best = -1
  let distance = Infinity
  positions.forEach((position, index) => {
    const gap = Math.abs(position - percent)
    if (gap < distance) {
      best = index
      distance = gap
    }
  })
  return best
}

/**
 * Reading a chart with a finger: rest it on `host` for a moment and slide, and
 * `index` follows the finger over the points of `plot`; lift it and `index` is
 * null again. Before the hold the page scrolls as usual, and a button inside
 * `host` keeps its own tap. `positions` are the x of each point in percent of
 * the plot's width.
 */
export function useChartScrub(
  host: Ref<HTMLElement | null>,
  plot: Ref<Element | null>,
  positions: () => readonly number[],
  tap: (index: number) => void,
): { index: Ref<number | null> } {
  const index = ref<number | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined
  let pointer: { id: number; x: number; y: number } | null = null
  let active = false

  function find(clientX: number): number {
    const rect = plot.value?.getBoundingClientRect()
    if (!rect?.width) return -1
    return nearestPoint(positions(), ((clientX - rect.left) / rect.width) * 100)
  }

  function read(clientX: number): void {
    const found = find(clientX)
    index.value = found < 0 ? null : found
  }

  function stop(): void {
    clearTimeout(timer)
    timer = undefined
    pointer = null
    active = false
    index.value = null
  }

  function down(event: PointerEvent): void {
    if (!event.isPrimary || event.pointerType !== 'touch') return
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY }
    timer = setTimeout(() => {
      if (!pointer) return
      active = true
      host.value?.setPointerCapture?.(pointer.id)
      read(pointer.x)
    }, SCRUB_HOLD_MS)
  }

  function up(event: PointerEvent): void {
    if (!pointer || event.pointerId !== pointer.id) return
    if (!active && Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) <= SCRUB_SLOP) {
      const found = find(event.clientX)
      if (found >= 0) tap(found)
    }
    stop()
  }

  function move(event: PointerEvent): void {
    if (!pointer || event.pointerId !== pointer.id) return
    if (active) {
      pointer.x = event.clientX
      read(event.clientX)
    } else if (Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > SCRUB_SLOP) {
      // It moved before the hold: the finger is scrolling or swiping.
      stop()
    }
  }

  // Once reading, the page must not scroll under the finger.
  function touch(event: TouchEvent): void {
    if (active && event.cancelable) event.preventDefault()
  }

  // The host may come and go (the cover has no chart until there is an account).
  function listen(el: HTMLElement, on: boolean): void {
    const toggle = on ? el.addEventListener.bind(el) : el.removeEventListener.bind(el)
    toggle('pointerdown', down as EventListener)
    toggle('pointermove', move as EventListener)
    toggle('pointerup', up as EventListener)
    toggle('pointercancel', stop)
    toggle('touchmove', touch as EventListener, { passive: false })
  }
  watch(
    host,
    (el, previous) => {
      if (previous) listen(previous, false)
      if (el) listen(el, true)
      stop()
    },
    { immediate: true, flush: 'post' },
  )
  onBeforeUnmount(() => {
    if (host.value) listen(host.value, false)
    stop()
  })

  return { index }
}

/** A text on the month row: where it hangs from (share of the width, 0–100) and its `translate` in x. */
interface AxisText {
  text: string
  x: number
  lean: string
}

/** About what a character of the 12px month row takes, and the pill's sides, in px. */
const CHARACTER = 7
const READOUT_PADDING = 24

/** The `translate` in x of the readout of a point: centered, or leaning in where it would leave the plot. */
export function readoutLean(text: string, x: number, width: number): string {
  const half = (text.length * CHARACTER + READOUT_PADDING) / 2
  const at = (x / 100) * width
  return at < half ? '0%' : width - at < half ? '-100%' : '-50%'
}

/** Whether the readout of a point would sit on a month label, in a plot `width` px wide. */
export function readoutCovers(
  readout: Omit<AxisText, 'lean'>,
  label: AxisText,
  width: number,
): boolean {
  const box = ({ text, x, lean }: AxisText, padding: number) => {
    const size = text.length * CHARACTER + padding
    const start = (x / 100) * width + (parseFloat(lean) / 100) * size
    return { start, end: start + size }
  }
  const lean = readoutLean(readout.text, readout.x, width)
  const pill = box({ ...readout, lean }, READOUT_PADDING)
  const month = box(label, 0)
  return pill.start < month.end && month.start < pill.end
}
