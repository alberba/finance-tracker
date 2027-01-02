<script setup lang="ts">
import type { ShotMark } from './capture-block'

// The marks over the picture in the slot. With a `tool`, dragging adds one.
const props = defineProps<{ tool?: ShotMark['tool'] }>()
const marks = defineModel<ShotMark[]>({ required: true })
let start: { x: number; y: number } | null = null

function at(event: PointerEvent): { x: number; y: number } {
  const box = (event.currentTarget as Element).getBoundingClientRect()
  const inside = (value: number) => Math.max(0, Math.min(100, value * 100))
  return {
    x: inside((event.clientX - box.left) / box.width),
    y: inside((event.clientY - box.top) / box.height),
  }
}

function begin(event: PointerEvent): void {
  if (!props.tool || start || event.button !== 0) return
  ;(event.currentTarget as Element).setPointerCapture(event.pointerId)
  start = at(event)
  marks.value = [...marks.value, { tool: props.tool, ...start, width: 0, height: 0 }]
}

function stretch(event: PointerEvent): void {
  const last = marks.value.at(-1)
  if (!start || !last) return
  const now = at(event)
  marks.value = [
    ...marks.value.slice(0, -1),
    {
      tool: last.tool,
      x: Math.min(start.x, now.x),
      y: Math.min(start.y, now.y),
      width: Math.abs(now.x - start.x),
      height: Math.abs(now.y - start.y),
    },
  ]
}

/** A press without dragging is not a mark. */
function end(): void {
  const last = marks.value.at(-1)
  if (start && last && (last.width < 1 || last.height < 1)) marks.value = marks.value.slice(0, -1)
  start = null
}
</script>

<template>
  <!-- `mousedown.prevent`: drawing leaves the focus where it was. -->
  <div
    class="relative w-fit select-none"
    :class="tool ? 'cursor-crosshair touch-none' : ''"
    @mousedown.prevent
    @pointerdown="begin"
    @pointermove="stretch"
    @pointerup="end"
    @pointercancel="end"
  >
    <slot />
    <span
      v-for="(mark, index) in marks"
      :key="index"
      class="pointer-events-none absolute"
      :class="
        mark.tool === 'cover'
          ? 'bg-text'
          : tool
            ? 'border-accent rounded-field border-3'
            : 'border-accent rounded-xs border'
      "
      :style="{
        left: `${mark.x}%`,
        top: `${mark.y}%`,
        width: `${mark.width}%`,
        height: `${mark.height}%`,
      }"
      :data-report-mark="mark.tool"
    ></span>
  </div>
</template>
