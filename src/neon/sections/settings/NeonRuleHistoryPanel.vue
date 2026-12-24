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
// Where the rule is managed, its footer also removes it.
const props = defineProps<{ ruleId: string | null; removable?: boolean }>()
const emit = defineEmits<{ openMovement: [transactionId: string]; remove: [ruleId: string] }>()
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
      <div class="gap-bond grid" data-rule-history-summary>
        <h3 class="font-display text-[20px] font-semibold">{{ history.name }}</h3>
        <p class="text-muted text-note">{{ history.detail }} · {{ history.frequency }}</p>
        <p class="text-soft text-note font-bold" data-rule-history-next>{{ history.nextLabel }}</p>
      </div>
      <section v-if="history.occurrences.length" class="gap-item grid" aria-label="Ocurrencias">
        <h4 class="text-label tracking-label text-muted font-extrabold uppercase">Ocurrencias</h4>
        <ul class="gap-sibling grid list-none">
          <li
            v-for="occurrence in history.occurrences"
            :key="occurrence.id"
            class="border-line gap-item pbs-sibling grid border-t"
            :data-occurrence-id="occurrence.id"
            :data-occurrence-status="occurrence.status"
          >
            <div class="gap-x-sibling gap-y-bond flex flex-wrap items-baseline justify-between">
              <span class="text-[15px] font-bold">{{ occurrence.description }}</span>
              <span
                class="rounded-pill text-meta px-item py-bond inline-flex font-extrabold"
                :class="occurrence.fulfilled ? 'bg-panel2 text-gain' : 'bg-panel2 text-muted'"
                data-occurrence-status-label
                >{{ occurrence.statusLabel }}</span
              >
            </div>
            <div class="text-muted text-note gap-x-item flex flex-wrap items-baseline">
              <span>{{ occurrence.dateLabel }}</span>
              <span aria-hidden="true">·</span>
              <span class="font-display text-soft font-semibold tabular-nums">{{
                occurrence.plannedAmount
              }}</span>
            </div>
            <div
              v-if="occurrence.linked && occurrence.movementLabel"
              class="gap-item flex flex-wrap items-center justify-between"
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
    <template v-if="removable && rule" #footer>
      <NeonButton danger @click="emit('remove', rule.id)">Eliminar regla</NeonButton>
    </template>
  </NeonDetailPanel>
</template>
