<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, nextTick, onMounted, ref, watch } from 'vue'

import { recoverFocus } from '../../../lib/client/focus'
import type { ReconciliationReviewDecision } from '../../../lib/integration-types'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useMovementsStore } from '../../../stores/movements'
import { useReconciliationStore } from '../../../stores/reconciliation'
import { useSyncStore } from '../../../stores/sync'
import NeonButton from '../../ui/NeonButton.vue'
import NeonCard from '../../ui/NeonCard.vue'
import NeonDisclosure from '../../ui/NeonDisclosure.vue'
import { possibleTwinViews, reconciliationReviewViews } from './reconciliation-view-model'

// Conciliación (#664): external records waiting for an explicit decision.
// Each one shows the provider, its canonical operation and the candidates
// (recurring occurrences with rule/date/planned amount, manual Movements);
// linking or creating goes through the common reconciliation service. With
// nothing to decide, no error and nothing being or just resolved, there is no block.
const store = useReconciliationStore()
const financialStateStore = useFinancialStateStore()
const { connection, lastCheckedAt, revision } = storeToRefs(useSyncStore())
const { reviews, busyOperationId, loadError, error, notice } = storeToRefs(store)
const views = computed(() =>
  reconciliationReviewViews(reviews.value, {
    instruments: financialStateStore.state.instruments,
    currency: financialStateStore.currency || 'EUR',
    recurringRules: financialStateStore.state.recurringRules,
    pendingMovements: financialStateStore.state.pendingMovements,
  }),
)
const twins = computed(() => possibleTwinViews(financialStateStore.state))
const message = computed(() => error.value || loadError.value)
const keeping = ref(false)
const busy = computed(() => busyOperationId.value !== null || keeping.value)

onMounted(() => {
  error.value = ''
  void store.load()
})
// A provider can leave something to decide while Data is open.
watch([revision, connection], () => void store.load())
// A failed read is asked again with the next check.
watch(lastCheckedAt, () => {
  if (loadError.value) void store.load()
})

/** An answered row leaves with its button: the focus goes on to the next one, or to the block's title. */
async function answer(event: MouseEvent, send: () => Promise<unknown>): Promise<void> {
  const button = event.currentTarget as HTMLElement
  const block = button.closest('[data-reconciliation]')
  const rows = () => [
    ...(block?.querySelectorAll('[data-possible-twin], [data-reconciliation-item]') ?? []),
  ]
  const index = rows().findIndex((row) => row.contains(button))
  await send()
  await nextTick()
  const left = rows()
  const title = (left[index] ?? left.at(-1) ?? block)?.querySelector<HTMLElement>('h2, h3')
  title?.setAttribute('tabindex', '-1')
  recoverFocus(title)
}

function resolve(
  event: MouseEvent,
  operationId: string,
  decision: ReconciliationReviewDecision,
): Promise<void> {
  return answer(event, () => store.resolve(operationId, decision))
}

function keepBoth(event: MouseEvent, movementId: string): Promise<void> {
  return answer(event, async () => {
    keeping.value = true
    error.value = ''
    notice.value = ''
    try {
      const saved = await useMovementsStore().keepBoth(movementId)
      if (saved) notice.value = 'Se quedan los dos movimientos.'
    } finally {
      keeping.value = false
    }
  })
}
</script>

<template>
  <NeonCard
    v-if="views.length || twins.length || message || notice || busy"
    title="Conciliación"
    title-id="data-reconciliation-title"
    data-reconciliation
  >
    <template #badge>
      <span
        v-if="views.length + twins.length"
        class="bg-panel2 text-text rounded-pill px-item grid h-5.5 min-w-5.5 place-items-center text-xs font-extrabold"
        data-reconciliation-count
      >
        {{ views.length + twins.length }}
      </span>
    </template>
    <p v-if="views.length" class="text-muted text-note -mt-item">
      Vincula cada operación o crea un movimiento nuevo.
    </p>
    <p v-if="message" role="alert" class="text-loss text-note" data-reconciliation-error>
      {{ message }}
    </p>
    <p v-if="notice" role="status" class="text-gain text-note" data-reconciliation-notice>
      {{ notice }}
    </p>
    <ul v-if="twins.length" class="gap-group grid list-none" aria-label="Posibles repetidas">
      <li
        v-for="twin in twins"
        :key="twin.movementId"
        class="border-line gap-sibling pbs-group grid border-t"
        :data-possible-twin="twin.movementId"
      >
        <header class="gap-x-group gap-y-bond flex flex-wrap items-start justify-between">
          <div class="gap-bond grid min-w-0">
            <span class="text-muted text-label tracking-label font-extrabold uppercase">
              {{ twin.providerName }}
            </span>
            <h3 class="text-[17px] font-extrabold">{{ twin.title }}</h3>
          </div>
          <span class="text-muted text-meta font-bold">{{ twin.dateLabel }}</span>
        </header>
        <p class="text-loss text-note font-bold">Está a mano e importada: ¿es la misma?</p>
        <NeonDisclosure label="Detalle">
          <p class="text-muted text-note">{{ twin.detail }}</p>
          <p class="text-muted text-note">{{ twin.outcome }}</p>
        </NeonDisclosure>
        <div class="gap-item flex flex-wrap">
          <NeonButton
            :disabled="busy"
            :aria-busy="busyOperationId === twin.operationId"
            :aria-label="`Es la misma: ${twin.title} del ${twin.dateLabel}`"
            @click="
              resolve($event, twin.operationId, {
                kind: 'mergeTwin',
                transactionId: twin.movementId,
              })
            "
          >
            Es la misma
          </NeonButton>
          <NeonButton
            :disabled="busy"
            :aria-label="`Son dos: ${twin.title} del ${twin.dateLabel}`"
            @click="keepBoth($event, twin.movementId)"
          >
            Son dos
          </NeonButton>
        </div>
      </li>
    </ul>
    <ul
      v-if="views.length"
      class="gap-group grid list-none"
      aria-label="Operaciones pendientes de conciliar"
    >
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
        <p v-if="review.reason" class="text-loss text-note font-bold" data-reconciliation-reason>
          {{ review.reason }}
        </p>
        <dl class="text-note gap-x-group gap-y-bond grid grid-cols-[auto_minmax(0,1fr)]">
          <template v-for="field in review.fields" :key="field.label">
            <dt class="text-muted">{{ field.label }}</dt>
            <dd class="text-end font-bold break-words">{{ field.value }}</dd>
          </template>
        </dl>
        <NeonDisclosure v-if="review.externalId" label="Identificador">
          <p class="text-muted text-note font-mono break-all">{{ review.externalId }}</p>
        </NeonDisclosure>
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
              @click="resolve($event, review.id, review.linked.decision)"
            >
              Mantener
            </NeonButton>
          </div>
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
                @click="resolve($event, review.id, candidate.decision)"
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
            @click="resolve($event, review.id, review.createDecision)"
          >
            Crear movimiento nuevo
          </NeonButton>
        </section>
      </li>
    </ul>
  </NeonCard>
</template>
