<script setup lang="ts">
import { computed } from 'vue'

import { useSectionNavigation } from '../../../composables/useSectionNavigation'
import { getPathFromSection } from '../../../scripts/app/dashboard-section-routing'
import type { SectionId } from '../../../config/app-sections'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { providerDisplayName } from '../../providers'
import { attentionText } from '../../providers/attention'

// One line, only when a connection needs something: a purchase waiting in
// Conciliación or a rejected key is a position missing here. It says one thing
// and leads to where it is solved; a rejected key goes first, because nothing
// else arrives without it.
const financialStateStore = useFinancialStateStore()
const { navigateTo } = useSectionNavigation()

const line = computed(() => {
  const attention = financialStateStore.state.connectionAttention
  const item = attention.find(({ keyRejected }) => keyRejected) ?? attention[0]
  if (!item) return null
  const { keyRejected } = item
  const text = attentionText({ keyRejected, reviews: keyRejected ? 0 : item.reviews })
  return {
    text: `${providerDisplayName(item.provider)} · ${text}`,
    section: keyRejected ? ('settings' as const) : ('data' as const),
    hash: keyRejected ? '#conexiones' : '',
  }
})

function follow(event: MouseEvent, section: SectionId, hash: string): void {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
  event.preventDefault()
  navigateTo(section, hash)
}
</script>

<template>
  <a
    v-if="line"
    :href="getPathFromSection(line.section) + line.hash"
    class="text-text text-note outline-accent inline-flex min-h-11 items-center self-start justify-self-start rounded-xs font-bold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2"
    data-investment-attention
    @click="follow($event, line.section, line.hash)"
  >
    {{ line.text }}
  </a>
</template>
