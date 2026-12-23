<script setup lang="ts">
import { computed, onUpdated, ref, useAttrs, useTemplateRef } from 'vue'

import NeonScrollBar from './NeonScrollBar.vue'
import { HIDE_NATIVE_BAR, type ScrollAxis } from './scroll-bar'

// A box that scrolls with the thin bar over its edge. The browser does the
// scrolling and only its bar is hidden. `class` places the box; every other
// attribute (role, label, tabindex) goes to the element that scrolls. The bar
// of a wide box stays at the bottom of the window while its end is out of view.
defineOptions({ inheritAttrs: false })
withDefaults(
  defineProps<{
    axis: ScrollAxis
    /** The tag of the element that scrolls. */
    as?: 'div' | 'form' | 'main' | 'ul'
    scrollerClass?: unknown
    /** Its rows reach the edge: once it overflows, they leave the bar a lane. */
    lane?: boolean
  }>(),
  { as: 'div', scrollerClass: undefined },
)

const attrs = useAttrs()
const scrollerAttrs = computed(() => ({ ...attrs, class: undefined }))
const scroller = useTemplateRef<HTMLElement>('scroller')
const bar = useTemplateRef('bar')
const overflows = ref(false)

onUpdated(() => bar.value?.refresh())
defineExpose({ scroller })
</script>

<template>
  <div class="relative isolate flex min-h-0 min-w-0 flex-col" :class="attrs.class">
    <component
      :is="as"
      ref="scroller"
      v-bind="scrollerAttrs"
      class="min-w-0"
      :class="[
        HIDE_NATIVE_BAR,
        scrollerClass,
        axis === 'x' ? 'overflow-x-auto' : 'min-h-0 flex-auto overflow-y-auto',
        overflows && axis === 'x' && 'pointer-fine:pbe-group',
        overflows && lane && 'pointer-fine:pe-sibling',
      ]"
    >
      <slot />
    </component>
    <NeonScrollBar
      ref="bar"
      :axis="axis"
      :scroller="scroller"
      :class="lane && '[--bar-offset:-6px]'"
      @overflow="overflows = $event"
    />
  </div>
</template>
