<script setup lang="ts">
import { nextTick, useTemplateRef, watch } from 'vue'

import type { Month } from '../../../lib/month'
import NeonFigure from '../../ui/NeonFigure.vue'
import type { AccountDetail, FigureTone } from './view-model'

// One account, asset or debt month by month: its balance and how it moved from
// the month before, a bar per month (pick one to read it), four figures
// and where the balance comes from.
// The desktop shows it in a popover beside its row of «Lo que tienes», the
// phone in the shared detail panel.
const props = defineProps<{ detail: AccountDetail }>()
const picked = defineModel<Month>('picked', { required: true })

// With a finger, every bar is 44px wide and a long year scrolls: keep the
// picked month in sight.
const barsGroup = useTemplateRef<HTMLElement>('barsGroup')
watch(
  () => [picked.value, props.detail.bars.length] as const,
  async () => {
    await nextTick()
    // Only the bars scroll: the page stays where it is.
    const group = barsGroup.value
    const bar = group?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (group && bar && group.scrollWidth > group.clientWidth)
      group.scrollLeft = bar.offsetLeft - (group.clientWidth - bar.offsetWidth) / 2
  },
  { immediate: true, flush: 'post' },
)

/** Puts the focus on the picked month's bar, for keyboards. */
function focusPicked(): void {
  barsGroup.value
    ?.querySelector<HTMLElement>('[aria-pressed="true"]')
    ?.focus({ preventScroll: true })
}
defineExpose({ focusPicked })

const TONE_CLASS: Record<FigureTone, string> = {
  gain: 'text-gain',
  loss: 'text-loss',
  muted: 'text-muted',
  plain: 'text-text',
}
</script>

<template>
  <div class="gap-group grid">
    <div class="gap-item grid justify-items-start">
      <NeonFigure
        :value="detail.value"
        class="text-[30px] leading-[1.1] font-bold tracking-[-0.035em]"
        data-account-value
      />
      <span
        v-if="detail.delta"
        class="text-note font-extrabold"
        :class="TONE_CLASS[detail.delta.tone]"
        >{{ detail.delta.text
        }}<span class="text-muted text-meta ms-sibling font-normal">{{
          detail.delta.note
        }}</span></span
      >
      <span v-else class="text-muted text-meta">Primer mes del año</span>
    </div>

    <div
      ref="barsGroup"
      role="group"
      :aria-label="`Saldo de ${detail.name} mes a mes`"
      class="bg-panel2 rounded-tile gap-x-item px-sibling pt-group pb-sibling grid items-end overflow-x-auto [--bar-min:0px] pointer-coarse:[--bar-min:44px]"
      :style="{
        gridTemplateColumns: `repeat(${detail.bars.length}, minmax(var(--bar-min), 1fr))`,
      }"
    >
      <button
        v-for="bar in detail.bars"
        :key="bar.month"
        type="button"
        :aria-pressed="bar.selected"
        :aria-label="bar.aria"
        class="outline-accent gap-item grid h-28 content-end justify-items-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2"
        @click="picked = bar.month"
      >
        <span
          class="w-full rounded-md"
          :class="bar.selected ? 'bg-accent' : 'bg-neutral-bar'"
          :style="{ height: `${(bar.height / 100) * 76}px` }"
        ></span>
        <span class="text-xs font-bold" :class="bar.selected ? 'text-text' : 'text-muted'">{{
          bar.label
        }}</span>
      </button>
    </div>

    <div class="frame:grid-cols-2 gap-item grid grid-cols-1">
      <div
        v-for="tile in detail.tiles"
        :key="tile.label"
        class="bg-panel2 rounded-tile frame:grid frame:gap-bond frame:px-item gap-sibling p-sibling flex min-w-0 items-baseline justify-between"
      >
        <span class="text-muted text-meta">{{ tile.label }}</span>
        <span
          class="font-display text-[16px] font-semibold tracking-[-0.03em] whitespace-nowrap tabular-nums"
          :class="TONE_CLASS[tile.tone]"
          >{{ tile.value }}</span
        >
      </div>
    </div>

    <p v-if="detail.origin" class="text-muted text-meta">{{ detail.origin }}</p>
  </div>
</template>
