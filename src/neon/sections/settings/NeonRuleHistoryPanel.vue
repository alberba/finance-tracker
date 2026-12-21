<script setup lang="ts">
import { computed } from 'vue'

import NeonButton from '../../ui/NeonButton.vue'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'
import NeonEmptyState from '../../ui/NeonEmptyState.vue'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { ruleHistoryView } from './view-model'

// History of one recurring rule (#664): every materialized occurrence with
// its state (pending, fulfilled and linked, skipped/cancelled), the linked
// Movement when fulfilled and the next occurrence the rule still offers.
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

function openMovement(transactionId: string | null): void {
  if (!transactionId) return
  open.value = false
  emit('openMovement', transactionId)
}
</script>

<template>
  <NeonDetailPanel v-model:open="open" title="Historial de la regla" kicker="Recurrente">
    <template v-if="history">
      <div class="grid gap-1" data-rule-history-summary>
        <h3 class="font-display text-[20px] font-semibold">{{ history.name }}</h3>
        <p class="text-muted text-note">{{ history.detail }} · {{ history.frequency }}</p>
        <p class="text-soft text-note font-bold" data-rule-history-next>{{ history.nextLabel }}</p>
      </div>
      <section v-if="history.occurrences.length" class="grid gap-2" aria-label="Ocurrencias">
        <h4 class="text-label tracking-label text-muted font-extrabold uppercase">Ocurrencias</h4>
        <ul class="grid list-none gap-2.5">
          <li
            v-for="occurrence in history.occurrences"
            :key="occurrence.id"
            class="border-line grid gap-1.5 border-t pbs-3"
            :data-occurrence-id="occurrence.id"
            :data-occurrence-status="occurrence.status"
          >
            <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <span class="text-[15px] font-bold">{{ occurrence.description }}</span>
              <span
                class="rounded-pill text-meta inline-flex px-2 py-0.5 font-extrabold"
                :class="occurrence.fulfilled ? 'bg-panel2 text-gain' : 'bg-panel2 text-muted'"
                data-occurrence-status-label
                >{{ occurrence.statusLabel }}</span
              >
            </div>
            <div class="text-muted text-note flex flex-wrap items-baseline gap-x-2">
              <span>{{ occurrence.dateLabel }}</span>
              <span aria-hidden="true">·</span>
              <span class="font-display text-soft font-semibold tabular-nums">{{
                occurrence.plannedAmount
              }}</span>
            </div>
            <div
              v-if="occurrence.linked && occurrence.movementLabel"
              class="flex flex-wrap items-center justify-between gap-2"
            >
              <span class="text-soft text-note" data-occurrence-movement>{{
                occurrence.movementLabel
              }}</span>
              <NeonButton
                :aria-label="`Ver movimiento de ${occurrence.description}`"
                :data-occurrence-movement-link="occurrence.transactionId ?? undefined"
                @click="openMovement(occurrence.transactionId)"
              >
                Ver movimiento
              </NeonButton>
            </div>
          </li>
        </ul>
      </section>
      <NeonEmptyState v-else>Todavía no hay ocurrencias para esta regla.</NeonEmptyState>
    </template>
    <NeonEmptyState v-else>La regla ya no está disponible.</NeonEmptyState>
  </NeonDetailPanel>
</template>
