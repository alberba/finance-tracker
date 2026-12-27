<script setup lang="ts">
import { useMarketStore } from '../../../stores/market'
import NeonButton from '../../ui/NeonButton.vue'
import NeonDisclosure from '../../ui/NeonDisclosure.vue'
import type { SplitNotice } from './split-notice'

// Why a holding seems to have lost most of its value: it was split and its
// titles may still be the ones of before. One sentence, what to do about it
// folded, and «Revisado», which takes it away on every device until the next
// split. Nothing here changes a title or an amount.
const props = defineProps<{ notice: SplitNotice }>()

const marketStore = useMarketStore()

function review(): void {
  void marketStore.reviewSplit(props.notice.instrumentId, props.notice.day)
  // The button goes with the notice: the focus stays in the detail.
  document.getElementById('investment-title')?.focus({ preventScroll: true })
}
</script>

<template>
  <div class="bg-panel2 rounded-tile px-group py-sibling grid min-w-0" data-split-notice>
    <p class="text-text text-note m-0 font-bold">{{ notice.text }}</p>
    <div class="gap-x-group flex flex-wrap items-start justify-between">
      <NeonDisclosure label="Qué revisar" class="flex-1 basis-40">
        <p v-for="line in notice.changes" :key="line" class="text-soft text-note m-0">
          {{ line }}
        </p>
        <p class="text-soft text-note m-0">
          Si tus operaciones de antes llevan los títulos de entonces, edita sus títulos y su precio.
        </p>
      </NeonDisclosure>
      <NeonButton class="-me-group" @click="review">Revisado</NeonButton>
    </div>
  </div>
</template>
