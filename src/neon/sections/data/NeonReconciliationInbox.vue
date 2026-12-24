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
        class="bg-panel2 text-text rounded-pill px-item grid h-5.5 min-w-5.5 place-items-center text-xs font-extrabold"
        data-reconciliation-count
      >
        {{ views.length }}
      </span>
    </template>
    <p class="text-muted text-note -mt-item">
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
    <ul v-else class="gap-group grid list-none" aria-label="Operaciones pendientes de conciliar">
      <li
        v-for="review in views"
        :key="review.id"
        class="border-line gap-sibling pbs-group grid border-t"
        :data-reconciliation-item="review.id"
        :data-reconciliation-provider="review.providerId"
      >
        <header class="gap-x-group gap-y-bond flex flex-wrap items-start justify-between">
          <div class="gap-bond grid min-w-0">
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
        <dl class="text-note gap-x-group gap-y-bond grid grid-cols-[auto_minmax(0,1fr)]">
          <template v-for="field in review.fields" :key="field.label">
            <dt class="text-muted">{{ field.label }}</dt>
            <dd class="text-end font-bold break-words">{{ field.value }}</dd>
          </template>
        </dl>
        <section
          v-if="review.linked"
          class="gap-item grid"
          aria-label="Movimiento vinculado"
          data-reconciliation-linked
        >
          <h4 class="text-muted text-label tracking-label font-extrabold uppercase">
            Movimiento vinculado
          </h4>
          <div
            class="border-line gap-x-sibling gap-y-item pbs-sibling flex flex-wrap items-center justify-between border-t"
          >
            <span class="gap-bond grid min-w-0 flex-1 basis-[220px]">
              <span class="text-[15px] font-bold">{{ review.linked.title }}</span>
              <span class="text-muted text-meta">{{ review.linked.detail }}</span>
            </span>
            <NeonButton
              :disabled="busy"
              :aria-busy="busyOperationId === review.id"
              :aria-label="review.linked.actionLabel"
              @click="resolve(review.id, review.linked.decision)"
            >
              Mantener
            </NeonButton>
          </div>
          <p class="text-muted text-note">
            Esta operación ya tiene su movimiento. Al mantenerlo se queda como está y la operación
            sale de esta lista.
          </p>
        </section>
        <section v-else class="gap-item grid" aria-label="Candidatos para conciliar">
          <h4 class="text-muted text-label tracking-label font-extrabold uppercase">Candidatos</h4>
          <ul
            v-if="review.candidates.length"
            class="gap-item grid list-none"
            data-reconciliation-candidates
          >
            <li
              v-for="candidate in review.candidates"
              :key="`${candidate.kind}:${candidate.id}`"
              class="border-line gap-x-sibling gap-y-item pbs-sibling flex flex-wrap items-center justify-between border-t"
              :data-reconciliation-candidate="candidate.id"
              :data-candidate-kind="candidate.kind"
            >
              <span class="gap-bond grid min-w-0 flex-1 basis-[220px]">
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
