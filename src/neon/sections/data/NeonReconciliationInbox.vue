<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onMounted } from 'vue'

import type { ReconciliationReviewDecision } from '../../../lib/integration-types'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useReconciliationStore } from '../../../stores/reconciliation'
import NeonButton from '../../ui/NeonButton.vue'
import NeonCard from '../../ui/NeonCard.vue'
import NeonEmptyState from '../../ui/NeonEmptyState.vue'
import { reconciliationReviewViews } from './reconciliation-view-model'

// Conciliación (#664): external records waiting for an explicit decision.
// Each one shows the provider, its canonical operation and the candidates
// (recurring occurrences with rule/date/planned amount, manual Movements);
// linking or creating goes through the common reconciliation service.
const store = useReconciliationStore()
const financialStateStore = useFinancialStateStore()
const { reviews, loading, loaded, busyOperationId, error, notice } = storeToRefs(store)
const views = computed(() =>
  reconciliationReviewViews(reviews.value, {
    instruments: financialStateStore.state.instruments,
    currency: financialStateStore.currency || 'EUR',
    recurringRules: financialStateStore.state.recurringRules,
    pendingMovements: financialStateStore.state.pendingMovements,
  }),
)
const busy = computed(() => busyOperationId.value !== null)

onMounted(() => void store.load())

function resolve(operationId: string, decision: ReconciliationReviewDecision): void {
  void store.resolve(operationId, decision)
}
</script>

<template>
  <NeonCard title="Conciliación" title-id="data-reconciliation-title" data-reconciliation>
    <template #badge>
      <span
        v-if="views.length"
        class="bg-panel2 text-text rounded-pill grid h-5.5 min-w-5.5 place-items-center px-1.75 text-xs font-extrabold"
        data-reconciliation-count
      >
        {{ views.length }}
      </span>
    </template>
    <p class="text-muted text-note -mt-2">
      Operaciones externas en revisión. Vincúlalas a una ocurrencia recurrente o a un Movimiento, o
      crea un Movimiento nuevo; resolverlas no duplica Movimientos.
    </p>
    <p v-if="loading && !loaded" role="status" class="text-muted text-note">Cargando…</p>
    <p v-if="error" role="alert" class="text-loss text-note" data-reconciliation-error>
      {{ error }}
    </p>
    <p v-if="notice" role="status" class="text-gain text-note" data-reconciliation-notice>
      {{ notice }}
    </p>
    <NeonEmptyState v-if="loaded && !views.length" data-reconciliation-empty>
      No hay operaciones pendientes de conciliar.
    </NeonEmptyState>
    <ul v-else class="grid list-none gap-4" aria-label="Operaciones pendientes de conciliar">
      <li
        v-for="review in views"
        :key="review.id"
        class="border-line grid gap-3 border-t pbs-4"
        :data-reconciliation-item="review.id"
        :data-reconciliation-provider="review.providerId"
      >
        <header class="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
          <div class="grid min-w-0 gap-0.5">
            <span class="text-muted text-label tracking-label font-extrabold uppercase">
              {{ review.providerName }}
            </span>
            <h3 class="text-[17px] font-extrabold" data-reconciliation-title>{{ review.title }}</h3>
          </div>
          <span class="text-muted text-meta font-bold" data-reconciliation-date>{{
            review.dateLabel
          }}</span>
        </header>
        <p class="text-loss text-note font-bold" data-reconciliation-reason>{{ review.reason }}</p>
        <dl class="text-note grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
          <template v-for="field in review.fields" :key="field.label">
            <dt class="text-muted">{{ field.label }}</dt>
            <dd class="text-end font-bold break-words">{{ field.value }}</dd>
          </template>
        </dl>
        <section class="grid gap-2" aria-label="Candidatos para conciliar">
          <h4 class="text-muted text-label tracking-label font-extrabold uppercase">Candidatos</h4>
          <ul
            v-if="review.candidates.length"
            class="grid list-none gap-2"
            data-reconciliation-candidates
          >
            <li
              v-for="candidate in review.candidates"
              :key="`${candidate.kind}:${candidate.id}`"
              class="border-line flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t pbs-2.5"
              :data-reconciliation-candidate="candidate.id"
              :data-candidate-kind="candidate.kind"
            >
              <span class="grid min-w-0 flex-1 basis-[220px] gap-0.5">
                <span class="text-[15px] font-bold">{{ candidate.title }}</span>
                <span class="text-muted text-meta">{{ candidate.detail }}</span>
              </span>
              <NeonButton
                :disabled="busy"
                :aria-label="candidate.actionLabel"
                :data-reconcile-candidate="candidate.id"
                @click="resolve(review.id, candidate.decision)"
              >
                Vincular
              </NeonButton>
            </li>
          </ul>
          <p v-else class="text-muted text-note">
            Sin candidatos: puedes importarla como movimiento nuevo.
          </p>
          <NeonButton
            class="justify-self-start"
            :disabled="busy"
            :aria-busy="busyOperationId === review.id"
            :aria-label="`Crear un movimiento nuevo para ${review.title}`"
            :data-reconcile-create="review.id"
            @click="resolve(review.id, review.createDecision)"
          >
            Crear movimiento nuevo
          </NeonButton>
        </section>
      </li>
    </ul>
  </NeonCard>
</template>
