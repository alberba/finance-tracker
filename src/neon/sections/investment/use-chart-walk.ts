import { computed, type Ref } from 'vue'

/**
 * Walking a chart point by point with the pointer or the arrows: `hot` is the point being looked
 * at, null at rest. `end` is where the last point sits in the walked box, as a share of its width.
 */
export function useChartWalk(
  hot: Ref<number | null>,
  { last, end = () => 100 }: { last: () => number; end?: () => number },
) {
  const current = computed(() => Math.min(hot.value ?? last(), last()))
  const clamp = (index: number) => Math.max(0, Math.min(last(), index))

  function pointAt(event: PointerEvent): number {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
    const share = ((event.clientX - box.left) / box.width) * 100
    return clamp(Math.round((share / (end() || 100)) * last()))
  }

  function onDown(event: PointerEvent): void {
    ;(event.currentTarget as Element).setPointerCapture?.(event.pointerId)
    hot.value = pointAt(event)
  }

  function onMove(event: PointerEvent): void {
    if (event.pointerType === 'mouse' || event.buttons) hot.value = pointAt(event)
  }

  function onKey(event: KeyboardEvent): void {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
    if (step) hot.value = clamp(current.value + step)
    else if (event.key === 'Home') hot.value = 0
    else if (event.key === 'End') hot.value = last()
    else if (event.key === 'Escape') hot.value = null
    else return
    event.preventDefault()
  }

  function rest(): void {
    hot.value = null
  }

  return {
    current,
    listeners: {
      pointerdown: onDown,
      pointermove: onMove,
      pointerup: rest,
      pointercancel: rest,
      pointerleave: rest,
      keydown: onKey,
    },
  }
}
