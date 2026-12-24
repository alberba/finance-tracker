<script setup lang="ts">
import { useDataStore } from '../../../stores/data'
import NeonDataDanger from './NeonDataDanger.vue'
import NeonReconciliationInbox from './NeonReconciliationInbox.vue'
import NeonDataSyncLine from './NeonDataSyncLine.vue'
import NeonDataTransfer from './NeonDataTransfer.vue'

// Datos: the state of the sync on one line, «Entrada y salida» (import and
// export), the operations waiting to be reconciled, if any, and, when the space
// can be wiped, «Zona peligrosa». The data, the files and the sync are the
// stores' (`useDataStore`, `useSyncStore`); this section only paints them.
withDefaults(defineProps<{ isActive?: boolean }>(), { isActive: false })

const { canStartFresh } = useDataStore()
</script>

<template>
  <section
    v-show="isActive"
    id="data"
    class="gap-card @container mx-auto flex w-full max-w-[1640px] min-w-0 flex-col"
    aria-labelledby="data-title"
  >
    <h1
      id="data-title"
      tabindex="-1"
      class="font-display motion-safe:animate-rise text-h1 font-bold outline-none"
    >
      Datos
    </h1>
    <div class="gap-card @max-lg:gap-group flex min-w-0 flex-col">
      <NeonDataSyncLine />
      <NeonDataTransfer />
      <NeonReconciliationInbox />
      <NeonDataDanger v-if="canStartFresh" />
    </div>
  </section>
</template>
