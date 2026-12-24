<script setup lang="ts">
import { computed } from 'vue'

import type { UnitShortfall } from '../../domain/investment/unit-shortfall'
import { useInvestmentStore } from '../../stores/investment'
import NeonConfirmDialog from '../ui/NeonConfirmDialog.vue'
import { shortfallText } from './shortfall-text'

// Asks before saving a change that leaves a sale without units: how many there
// are, the opening that would explain them and, for who knows better, going on.
const props = defineProps<{
  title: string
  confirmLabel: string
  symbol: string
  offerOpening?: boolean
}>()
const shortfall = defineModel<UnitShortfall | null>({ required: true })
const emit = defineEmits<{ confirm: []; opening: [shortfall: UnitShortfall] }>()

const { canRegisterOpening } = useInvestmentStore()
const openingOffered = computed(
  () => props.offerOpening && shortfall.value !== null && canRegisterOpening(shortfall.value),
)

const open = computed({
  get: () => shortfall.value !== null,
  set: (value) => {
    if (!value) shortfall.value = null
  },
})

function registerOpening(): void {
  const asked = shortfall.value
  shortfall.value = null
  if (asked) emit('opening', asked)
}
</script>

<template>
  <NeonConfirmDialog
    v-model:open="open"
    :title="title"
    :confirm-label="confirmLabel"
    @confirm="emit('confirm')"
  >
    <template v-if="shortfall">
      {{ shortfallText(shortfall, symbol) }}
      <button
        v-if="openingOffered"
        type="button"
        class="text-text decoration-ctrl-line outline-accent flex min-h-11 items-center rounded-xs text-start font-bold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 pointer-fine:hover:decoration-current"
        @click="registerOpening"
      >
        Registrar la apertura que falta
      </button>
    </template>
  </NeonConfirmDialog>
</template>
