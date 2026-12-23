<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef, useTemplateRef, watch } from 'vue'

import { useMediaQuery } from '../../composables/useMediaQuery'
import {
  createScrollBar,
  groupAt,
  THIN_BAR_QUERY,
  type ScrollAxis,
  type ScrollBar,
  type ScrollBarState,
} from './scroll-bar'

// The thin bar itself (DESIGN.md, «Barras de desplazamiento»): a 16px hit zone
// over the edge, which takes no room, with a thumb that widens under the
// pointer. With `page` it is the page's bar. Hidden from assistive
// technology: what scrolls is still the element, with the keyboard too. Its
// sizes are real pixels, so it undoes the zoom of the desktop density.
// `--bar-offset` moves it off the edge, into the padding of what surrounds it.
// Dragging the page's bar names the group it passes (`data-scroll-group`).
const props = defineProps<{
  axis: ScrollAxis
  scroller?: HTMLElement | null
  /** The id of what scrolls, for markup outside Vue. */
  scrollerId?: string
  page?: boolean
}>()
const emit = defineEmits<{ overflow: [overflows: boolean] }>()

const enabled = useMediaQuery(THIN_BAR_QUERY)
const zone = useTemplateRef<HTMLElement>('zone')
const track = useTemplateRef<HTMLElement>('track')
const thumb = useTemplateRef<HTMLElement>('thumb')
const state = shallowRef<ScrollBarState>({
  overflows: false,
  shown: false,
  stuck: false,
  overlay: false,
})
const hovered = ref(false)
const dragging = ref(false)
const group = ref('')
let bar: ScrollBar | undefined

function stop(): void {
  bar?.destroy()
  bar = undefined
}

watch(
  [zone, track, thumb, () => props.scroller],
  ([zoneElement, trackElement, thumbElement, element]) => {
    stop()
    const scroller = props.scrollerId ? document.getElementById(props.scrollerId) : element
    if (!zoneElement || !trackElement || !thumbElement || (!props.page && !scroller)) return
    bar = createScrollBar({
      axis: props.axis,
      scroller: scroller ?? undefined,
      zone: zoneElement,
      track: trackElement,
      thumb: thumbElement,
      changed: (next) => {
        if (next.overflows !== state.value.overflows) emit('overflow', next.overflows)
        state.value = next
      },
      dragged: props.page ? (middle) => (group.value = groupAt(middle)) : undefined,
    })
  },
  { flush: 'post', immediate: true },
)
onBeforeUnmount(stop)

const along = (event: PointerEvent) => (props.axis === 'x' ? event.clientX : event.clientY)

function hover(over: boolean): void {
  hovered.value = over
  bar?.hover(over)
}

function press(event: PointerEvent): void {
  if (event.button !== 0) return
  if (event.target !== thumb.value) {
    bar?.page(along(event))
    return
  }
  zone.value?.setPointerCapture(event.pointerId)
  dragging.value = true
  group.value = ''
  bar?.grab(along(event))
}

function release(): void {
  dragging.value = false
  bar?.release()
}

defineExpose({ refresh: () => bar?.refresh() })
</script>

<template>
  <!-- `.stop` and `.prevent`: pressing a scroll bar neither closes what is open nor moves the focus. -->
  <div
    v-if="enabled"
    ref="zone"
    aria-hidden="true"
    :data-scroll-bar="page ? 'page' : axis"
    class="[zoom:calc(1/var(--ui-zoom))] touch-none select-none motion-safe:transition-opacity motion-safe:duration-200 print:hidden"
    :class="[
      page
        ? 'fixed inset-y-0 inset-e-0 z-50 w-4'
        : axis === 'x'
          ? '-mbs-group sticky inset-be-0 z-20 h-4'
          : 'absolute inset-y-0 inset-e-(--bar-offset,0px) z-20 w-4',
      !state.overflows && 'invisible',
      state.shown ? 'opacity-100' : 'opacity-0',
    ]"
    @pointerenter="hover(true)"
    @pointerleave="hover(false)"
    @pointerdown.stop="press"
    @pointermove="dragging && bar?.drag(along($event))"
    @lostpointercapture="release"
    @mousedown.prevent
    @wheel="bar?.wheel($event)"
  >
    <div
      ref="track"
      class="absolute rounded-full motion-safe:transition-colors motion-safe:duration-150"
      :class="[
        axis === 'x' ? 'inset-x-bond inset-be-bond h-2' : 'inset-y-bond inset-e-bond w-2',
        (hovered || dragging) && 'bg-text/6',
      ]"
    >
      <div
        ref="thumb"
        data-scroll-thumb
        class="absolute rounded-full motion-safe:duration-150"
        :class="[
          axis === 'x'
            ? 'inset-s-0 inset-be-0 motion-safe:transition-[background-color,box-shadow,height]'
            : 'inset-e-0 inset-bs-0 motion-safe:transition-[background-color,box-shadow,width]',
          hovered || dragging ? (axis === 'x' ? 'h-2' : 'w-2') : axis === 'x' ? 'h-1' : 'w-1',
          dragging
            ? 'bg-text/60'
            : hovered
              ? 'bg-text/50'
              : state.stuck
                ? 'bg-ctrl-line ring-panel ring-2'
                : state.overlay
                  ? 'bg-text/30'
                  : 'bg-text/40',
        ]"
      >
        <span
          v-if="page"
          class="bg-text text-bg rounded-pill me-sibling px-group py-item pointer-events-none absolute inset-e-full inset-bs-1/2 -translate-y-1/2 text-[15px] leading-tight font-semibold whitespace-nowrap motion-safe:transition-opacity motion-safe:duration-140"
          :class="dragging && group ? 'opacity-100' : 'opacity-0'"
          data-scroll-bubble
          >{{ group }}</span
        >
      </div>
    </div>
  </div>
</template>
