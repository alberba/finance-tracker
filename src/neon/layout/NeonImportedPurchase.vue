<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { useMoneyFormatter } from '../../composables/useMoneyFormatter'
import { formatDayMonth, formatHeldUnits } from '../../lib/format'
import NeonButton from '../ui/NeonButton.vue'
import NeonConfirmDialog from '../ui/NeonConfirmDialog.vue'
import { importedTitle, usePendingPurchasesStore } from './pending-purchases'

// «… ya trajo esta compra», with the provider's name: asked before confirming a recurring purchase,
// from the Dashboard card, its panel or the entry sheet. Mounted once, in the
// frame; whoever confirms waits for the answer.
const purchases = usePendingPurchasesStore()
const { formatMoney } = useMoneyFormatter()

// A copy, so it still says it while the dialog closes.
const shown = ref(purchases.question)
const busy = ref(false)
const error = ref('')
watch(
  () => purchases.question,
  (question) => {
    if (!question) return
    shown.value = question
    error.value = ''
  },
)

const title = computed(() => importedTitle(shown.value?.imported ?? []))
const summary = computed(() => {
  const imported = shown.value?.imported ?? []
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
  const days = [...new Set(imported.map(({ date }) => formatDayMonth(date)))]
  return [
    days.join(' y '),
    `${formatHeldUnits(sum(imported.map(({ units }) => units ?? 0)))} títulos`,
    formatMoney(sum(imported.map(({ amount }) => Math.abs(amount)))),
  ].join(' · ')
})

async function same(): Promise<void> {
  busy.value = true
  error.value = ''
  try {
    await purchases.confirmAsImported()
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : 'No se ha podido confirmar.'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <NeonConfirmDialog
    :open="purchases.question !== null"
    :title="title"
    :busy="busy"
    data-imported-purchase
    @update:open="purchases.question?.answer(null)"
  >
    <span class="tabular-nums">{{ summary }}.</span> Si la apuntas, contará dos veces.
    <template #actions>
      <p v-if="error" class="text-loss text-note font-bold" role="alert">{{ error }}</p>
      <div class="gap-sibling pbs-item flex flex-wrap justify-end">
        <NeonButton variant="primary" :disabled="busy" @click="same">Es la misma</NeonButton>
        <NeonButton :disabled="busy" @click="purchases.question?.answer('apart')">
          Apuntar igualmente
        </NeonButton>
      </div>
    </template>
  </NeonConfirmDialog>
</template>
