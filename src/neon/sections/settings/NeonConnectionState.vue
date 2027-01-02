<script setup lang="ts">
import { computed } from 'vue'

import { AUTOMATIC_SYNC_MINUTES } from '../../../config/automatic-sync'
import type { IntegrationConnectionState } from '../../../domain/integrations/types'
import { getPathFromSection } from '../../../scripts/app/dashboard-section-routing'
import { reviewsText } from '../../providers/attention'
import NeonButton from '../../ui/NeonButton.vue'
import NeonDisclosure from '../../ui/NeonDisclosure.vue'
import {
  connectionCounters,
  connectionStamp,
  connectionStatus,
  connectionTimeZone,
  skippedOperationWhen,
} from './connection-status'

// Generic state of an imported provider connection (#664): status, last correct
// sync and, when it failed, the error and the last attempt. The skipped records
// and the counters unfold. Provider-agnostic: the panel injects its own
// provider-specific notice and passes attributes through to the status label.
defineOptions({ inheritAttrs: false })
const props = withDefaults(
  defineProps<{
    connection: IntegrationConnectionState
    busy?: boolean
    /** Why the last action failed; it stands in for the stored error. */
    error?: string
    title?: string
    /** Operations of this provider waiting in Datos › Conciliación. */
    reviews?: number
  }>(),
  { busy: false, error: '', title: 'Sincronización', reviews: 0 },
)
const emit = defineEmits<{ sync: []; retrySkipped: [] }>()

const status = computed(() => connectionStatus(props.connection))
const counters = computed(() => connectionCounters(props.connection))
const skippedLabel = computed(() => {
  const total = props.connection.skipped.length
  return total === 1 ? '1 omitida' : `${total} omitidas`
})
const timeZone = computed(() => connectionTimeZone(props.connection))
</script>

<template>
  <section
    class="border-line gap-group pbs-group grid border-t"
    data-connection-state
    :aria-label="title"
  >
    <div class="gap-sibling flex flex-wrap items-baseline justify-between">
      <h3 class="font-display text-[20px] font-semibold">{{ title }}</h3>
      <strong
        class="text-meta font-extrabold"
        :class="status.alert ? 'text-loss' : 'text-muted'"
        data-connection-status
        v-bind="$attrs"
        >{{ status.label }}</strong
      >
    </div>
    <p v-if="error" role="alert" class="text-loss text-note">{{ error }}</p>
    <p v-else-if="connection.lastError && status.alert" class="text-loss text-note">
      {{ connection.lastError }}
    </p>
    <a
      v-if="reviews"
      :href="getPathFromSection('data')"
      class="text-text text-note outline-accent inline-flex min-h-11 items-center justify-self-start rounded-xs font-extrabold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2"
      data-connection-reviews
    >
      {{ reviewsText(reviews) }}
    </a>
    <dl class="text-note gap-x-group gap-y-item grid grid-cols-[1fr_auto]">
      <dt class="text-muted">Última sincronización correcta</dt>
      <dd class="font-display text-end">{{ connectionStamp(connection.lastSuccessAt) }}</dd>
      <template v-if="status.alert">
        <dt class="text-muted">Último intento</dt>
        <dd class="font-display text-end">{{ connectionStamp(connection.lastAttemptAt) }}</dd>
      </template>
    </dl>
    <p v-if="connection.syncsAutomatically" class="text-muted text-note">
      Se sincroniza sola cada {{ AUTOMATIC_SYNC_MINUTES }} minutos.
    </p>
    <NeonButton
      variant="primary"
      class="justify-self-start"
      :disabled="busy || connection.needsAttention"
      :aria-busy="busy"
      @click="emit('sync')"
    >
      Sincronizar ahora
    </NeonButton>
    <section v-if="connection.skipped.length" aria-label="Operaciones omitidas">
      <NeonDisclosure :label="skippedLabel">
        <ul class="gap-item grid">
          <li
            v-for="operation in connection.skipped"
            :key="operation.id"
            class="border-line text-note gap-bond pbs-item grid border-t"
          >
            <span class="font-bold">{{ skippedOperationWhen(operation, timeZone) }}</span>
            <span class="text-muted font-mono break-all">{{ operation.externalId }}</span>
            <span>{{ operation.compatibilityReason }}</span>
          </li>
        </ul>
        <NeonButton class="mbs-item" :disabled="busy" @click="emit('retrySkipped')">
          Reintentar omitidas
        </NeonButton>
      </NeonDisclosure>
    </section>
    <NeonDisclosure label="Detalles">
      <div class="gap-group grid">
        <dl v-if="!status.alert" class="text-note gap-x-group gap-y-item grid grid-cols-[1fr_auto]">
          <dt class="text-muted">Último intento</dt>
          <dd class="font-display text-end">{{ connectionStamp(connection.lastAttemptAt) }}</dd>
        </dl>
        <dl
          class="gap-sibling grid grid-cols-[repeat(auto-fit,minmax(110px,1fr))]"
          :aria-label="`Último recuento de ${title.toLowerCase()}`"
        >
          <div v-for="counter in counters" :key="counter.label" class="gap-bond grid">
            <dt class="text-muted text-meta font-bold">{{ counter.label }}</dt>
            <dd class="font-display text-[22px] font-semibold">{{ counter.value }}</dd>
          </div>
        </dl>
      </div>
    </NeonDisclosure>
  </section>
</template>
