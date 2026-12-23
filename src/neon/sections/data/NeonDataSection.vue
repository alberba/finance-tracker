<script setup lang="ts">
import { useMediaQuery } from '../../../composables/useMediaQuery'
import { useDataStore } from '../../../stores/data'
import { FRAME_QUERY } from '../../ui/sheet-drag'
import NeonDataDanger from './NeonDataDanger.vue'
import NeonReconciliationInbox from './NeonReconciliationInbox.vue'
import NeonDataSync from './NeonDataSync.vue'
import NeonDataSyncLine from './NeonDataSyncLine.vue'
import NeonDataTransfer from './NeonDataTransfer.vue'

// Datos (artboard «Datos · 2560 px», #446): the page title,
// then «Entrada y salida» (import and export), «Sincronización» (the
// state of the queue) and, when the space can be wiped, «Zona peligrosa».
// The data, the files and the sync are the stores' (`useDataStore`,
// `useSyncStore`); this section only paints them. The mobile frame (artboard
// «Datos · móvil · Pixel 10», #447) puts the sync on one line above the rest
// and turns the transfer tiles into rows; which one shows follows the frame's
// media query, as in the other sections.
withDefaults(defineProps<{ isActive?: boolean }>(), { isActive: false })

const { canStartFresh } = useDataStore()
const desktopFrame = useMediaQuery(FRAME_QUERY)
</script>

<template>
  <section
    v-show="isActive"
    id="data"
    class="gap-card @container mx-auto flex w-full max-w-[1640px] min-w-0 flex-col"
    aria-labelledby="data-title"
  >
    <header class="gap-item grid min-w-0">
      <p
        class="text-muted text-label tracking-label motion-safe:animate-rise font-extrabold uppercase"
      >
        Copias y sincronización
      </p>
      <h1
        id="data-title"
        tabindex="-1"
        class="font-display motion-safe:animate-rise text-h1 font-bold outline-none"
      >
        Datos
      </h1>
      <p
        class="text-soft text-lede motion-safe:animate-rise max-w-155 motion-safe:[animation-delay:70ms]"
      >
        Trae datos de fuera, llévatelos cuando quieras y comprueba que todo está sincronizado.
      </p>
    </header>

    <div
      v-if="desktopFrame"
      class="gap-card grid min-w-0 grid-cols-1 items-stretch @min-[900px]:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]"
    >
      <NeonDataTransfer />
      <NeonDataSync />
      <NeonReconciliationInbox class="@min-[900px]:col-span-2" />
      <NeonDataDanger v-if="canStartFresh" class="@min-[900px]:col-span-2" />
    </div>
    <div v-else class="gap-group flex min-w-0 flex-col">
      <NeonDataSyncLine />
      <NeonDataTransfer mobile />
      <NeonReconciliationInbox />
      <NeonDataDanger v-if="canStartFresh" />
    </div>
  </section>
</template>
