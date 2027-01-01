<script setup lang="ts">
import { computed } from 'vue'

import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'
import NeonEmptyState from '../../ui/NeonEmptyState.vue'
import { useFinancialStateStore } from '../../../stores/financial-state'
import NeonRuleOccurrences from './NeonRuleOccurrences.vue'
import { ruleHistoryView } from './view-model'

// History of one recurring rule (#664): every materialized occurrence with
// its state (pending, fulfilled and linked, skipped/cancelled), the linked
// Movement when fulfilled and the next occurrence the rule still offers.
// It only reads: the rule is edited and removed in its own panel (NeonRuleFormPanel).
const props = defineProps<{ ruleId: string | null }>()
const emit = defineEmits<{ openMovement: [transactionId: string] }>()
const open = defineModel<boolean>('open', { required: true })

const financialStateStore = useFinancialStateStore()
const rule = computed(() =>
  props.ruleId
    ? financialStateStore.state.recurringRules.find((item) => item.id === props.ruleId)
    : undefined,
)
const history = computed(() =>
  rule.value
    ? ruleHistoryView(
        rule.value,
        financialStateStore.state.pendingMovements,
        financialStateStore.state.transactions,
        financialStateStore.state.accounts,
        financialStateStore.state.categories,
        financialStateStore.currency || 'EUR',
      )
    : null,
)

function openMovement(transactionId: string): void {
  open.value = false
  emit('openMovement', transactionId)
}
</script>

<template>
  <NeonDetailPanel v-model:open="open" title="Historial de la regla" kicker="Recurrente">
    <template v-if="history">
      <div class="gap-bond grid" data-rule-history-summary>
        <h3 class="font-display text-[20px] font-semibold">{{ history.name }}</h3>
        <p class="text-muted text-note">{{ history.detail }} · {{ history.frequency }}</p>
        <p class="text-soft text-note font-bold" data-rule-history-next>{{ history.nextLabel }}</p>
      </div>
      <section v-if="history.occurrences.length" class="gap-item grid" aria-label="Ocurrencias">
        <h4 class="text-label tracking-label text-muted font-extrabold uppercase">Ocurrencias</h4>
        <NeonRuleOccurrences :occurrences="history.occurrences" @open-movement="openMovement" />
      </section>
      <NeonEmptyState v-else>Todavía no hay ocurrencias para esta regla.</NeonEmptyState>
    </template>
    <NeonEmptyState v-else>La regla ya no está disponible.</NeonEmptyState>
  </NeonDetailPanel>
</template>
