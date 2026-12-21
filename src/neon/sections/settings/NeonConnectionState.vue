<script setup lang="ts">
import { computed } from 'vue'

import type { IntegrationConnectionState } from '../../../lib/integration-types'
import NeonButton from '../../ui/NeonButton.vue'
import {
  connectionCounters,
  connectionStamp,
  connectionStatus,
  connectionTimeZone,
  skippedOperationWhen,
} from './connection-status'

// Generic state of an imported provider connection (#664): status, last
// attempt, last correct sync, the four counters, skipped records with retry
// and the attention state. Provider-agnostic: the panel injects its own
// provider-specific notice and passes attributes through to the status label.
defineOptions({ inheritAttrs: false })
const props = withDefaults(
  defineProps<{
    connection: IntegrationConnectionState
    busy?: boolean
    title?: string
  }>(),
  { busy: false, title: 'Sincronización' },
)
const emit = defineEmits<{ sync: []; retrySkipped: [] }>()

const status = computed(() => connectionStatus(props.connection))
const counters = computed(() => connectionCounters(props.connection))
const timeZone = computed(() => connectionTimeZone(props.connection))
</script>

<template>
  <section class="border-line grid gap-4 border-t pbs-4" data-connection-state :aria-label="title">
    <div class="flex flex-wrap items-baseline justify-between gap-3">
      <h3 class="font-display text-[20px] font-semibold">{{ title }}</h3>
      <strong
        class="text-meta font-extrabold"
        :class="status.alert ? 'text-loss' : 'text-muted'"
        data-connection-status
        v-bind="$attrs"
        >{{ status.label }}</strong
      >
    </div>
    <p v-if="connection.lastError && status.alert" class="text-loss text-note">
      {{ connection.lastError }}
    </p>
    <dl class="text-note grid grid-cols-[1fr_auto] gap-x-4 gap-y-2">
      <dt class="text-muted">Último intento</dt>
      <dd class="font-display text-end">{{ connectionStamp(connection.lastAttemptAt) }}</dd>
      <dt class="text-muted">Última sincronización correcta</dt>
      <dd class="font-display text-end">{{ connectionStamp(connection.lastSuccessAt) }}</dd>
    </dl>
    <p class="text-muted text-label tracking-label font-extrabold uppercase">
      En la última sincronización
    </p>
    <dl
      class="grid grid-cols-[repeat(auto-fit,minmax(110px,1fr))] gap-3"
      :aria-label="`En la última ${title.toLowerCase()}`"
    >
      <div v-for="counter in counters" :key="counter.label" class="grid gap-0.5">
        <dt class="text-muted text-meta font-bold">{{ counter.label }}</dt>
        <dd class="font-display text-[22px] font-semibold">{{ counter.value }}</dd>
      </div>
    </dl>
    <div class="flex flex-wrap items-center gap-2.5">
      <NeonButton
        variant="primary"
        :disabled="busy || connection.needsAttention"
        :aria-busy="busy"
        @click="emit('sync')"
      >
        Sincronizar ahora
      </NeonButton>
      <NeonButton v-if="connection.skipped.length" :disabled="busy" @click="emit('retrySkipped')">
        Reintentar omitidas
      </NeonButton>
    </div>
    <section v-if="connection.skipped.length" class="grid gap-2" aria-label="Operaciones omitidas">
      <h4 class="text-[16px] font-bold">Omitidas pendientes ({{ connection.skipped.length }})</h4>
      <ul class="grid gap-2">
        <li
          v-for="operation in connection.skipped"
          :key="operation.id"
          class="border-line text-note grid gap-0.5 border-t pbs-2"
        >
          <span class="font-bold">{{ skippedOperationWhen(operation, timeZone) }}</span>
          <span class="text-muted font-mono break-all">{{ operation.externalId }}</span>
          <span>{{ operation.compatibilityReason }}</span>
        </li>
      </ul>
    </section>
  </section>
</template>
