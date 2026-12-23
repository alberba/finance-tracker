<script setup lang="ts">
import { onBeforeUnmount, onMounted, onUpdated, useTemplateRef } from 'vue'

import { observeFitTarget, scheduleFit, unobserveFitTarget, type FitTarget } from './fit-list'

// A list that shows as many rows as its box has room for, never a half one
// and never scrolling (DESIGN.md, «Inicio en escritorio»): the home's widgets
// are boxes of a fixed number of cells, so a list adapts to the room it is
// given. The rows are the `<li>` of the slot. The list takes the space left
// in its card (`flex-1`); in a box with no fixed height, as when the widgets
// stack, everything fits. Hidden rows are `hidden`, so they leave the tab
// order and the reading order too. On a bigger screen the box is bigger, so
// the list shows more rows: it fills the room, it does not stop at a count.
// `fitted` tells the card how many rows are in view, for a «see all» link when
// some are left out.
const list = useTemplateRef<HTMLElement>('list')
const emit = defineEmits<{ fitted: [count: number] }>()

// The lists of a page are fitted together (`fit-list.ts`): each one asks for
// a fit and one pass shows every row, measures them all with a single layout
// and hides the overflow, before the browser paints.
let target: FitTarget | undefined

function fit(): void {
  if (target) scheduleFit(target)
}

// A row that has folded away leaves the list outside a render.
let mutations: MutationObserver | undefined
onMounted(() => {
  if (!list.value) return
  target = { list: list.value, fitted: (count) => emit('fitted', count) }
  observeFitTarget(target)
  if (typeof MutationObserver !== 'undefined') {
    mutations = new MutationObserver(fit)
    mutations.observe(list.value, { childList: true })
  }
  fit()
  // The web fonts change the height of the rows when they arrive.
  void document.fonts?.ready.then(fit)
})
onUpdated(fit)
onBeforeUnmount(() => {
  if (target) unobserveFitTarget(target)
  target = undefined
  mutations?.disconnect()
})
</script>

<template>
  <!-- The rows' hover highlight sticks out 12px on each side of the text (-mx-3): the
       list gives that room back as padding, so overflow-hidden clips only the rows
       that do not fit and never the rounded corners of the one under the pointer. -->
  <ul ref="list" class="-mx-sibling px-sibling relative min-h-0 flex-1 overflow-hidden">
    <slot />
  </ul>
</template>
