<script setup lang="ts">
import NeonCard from '../../ui/NeonCard.vue'
import NeonInvestmentCardRows from './NeonInvestmentCardRows.vue'
import type { Card } from './view-model'

// The figure cards under the positions: the worst fall and the fees, each only
// when there is one; a grey line names the ones without. They share a row when
// there is room and stack when there isn't.
defineProps<{ cards: readonly Card[]; quiet: string }>()
</script>

<template>
  <div class="gap-sibling grid min-w-0">
    <div
      v-if="cards.length"
      class="gap-card grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,340px),1fr))]"
    >
      <NeonCard
        v-for="card in cards"
        :key="card.id"
        class="only:max-w-[600px]"
        :title="card.title"
        :title-id="card.id"
      >
        <NeonInvestmentCardRows :rows="card.rows" />
      </NeonCard>
    </div>
    <p v-if="quiet" class="text-muted text-note m-0 font-semibold">{{ quiet }}</p>
  </div>
</template>
