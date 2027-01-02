<script setup lang="ts">
import { ref } from 'vue'

import { useMediaQuery } from '../../../composables/useMediaQuery'
import NeonButton from '../../ui/NeonButton.vue'
import { FRAME_QUERY } from '../../ui/sheet-drag'
import { SYNC_DOT_CLASS, useDataSync } from './use-data-sync'
import { queueToggleLabel } from './view-model'

// «Sincronización»: one line above everything else with the state, its meta and
// a round button that syncs now. What waits to be sent is listed under it,
// already unfolded where there is room.
const { demo, view, queue, syncing, syncNow, resetDemo } = useDataSync()
const queueOpen = ref(useMediaQuery(FRAME_QUERY).value)
</script>

<template>
  <div class="gap-bond flex min-w-0 flex-col" data-data-sync>
    <section
      data-report-block="data-sync"
      aria-labelledby="data-sync-title"
      class="bg-panel border-line motion-safe:animate-rise rounded-card gap-x-sibling py-item ps-group pe-item flex min-h-[62px] min-w-0 items-center border @max-[16rem]:gap-x-[12px]"
      :class="{ 'flex-wrap': demo }"
    >
      <h2 id="data-sync-title" class="sr-only">Sincronización</h2>
      <span
        class="size-[10px] shrink-0 rounded-full"
        :class="SYNC_DOT_CLASS[view.dot]"
        aria-hidden="true"
      ></span>
      <p
        class="min-w-0 flex-1 text-[16px] font-bold"
        :class="demo ? 'basis-60' : 'truncate @max-[16rem]:whitespace-normal'"
        role="status"
        data-sync-state
      >
        <span data-sync-label>{{ view.label }}</span>
        <span
          v-if="view.meta"
          class="text-muted text-meta ms-item font-normal @max-[16rem]:ms-0 @max-[16rem]:block"
          >{{ view.meta }}</span
        >
      </p>
      <NeonButton v-if="demo" data-demo-reset @click="resetDemo">Restablecer demo</NeonButton>
      <!-- Not `disabled`: that would drop the focus. -->
      <button
        v-else
        type="button"
        class="bg-panel2 border-ctrl-line text-text outline-accent grid size-[44px] shrink-0 place-items-center rounded-full border focus-visible:outline-2 focus-visible:outline-offset-2 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:not-aria-disabled:active:scale-[0.97]"
        :aria-label="view.button"
        :aria-busy="syncing"
        :aria-disabled="!view.canSync"
        @click="view.canSync && syncNow()"
      >
        <svg
          class="size-[20px]"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4" />
        </svg>
      </button>
    </section>

    <template v-if="queue.length">
      <button
        type="button"
        class="text-text outline-accent rounded-pill text-note px-group inline-flex min-h-11 items-center self-start font-extrabold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.97]"
        :aria-expanded="queueOpen"
        aria-controls="data-sync-queue"
        data-sync-queue-toggle
        @click="queueOpen = !queueOpen"
      >
        {{ queueToggleLabel(queueOpen, queue.length) }}
      </button>
      <ul
        v-show="queueOpen"
        id="data-sync-queue"
        class="bg-panel border-line rounded-card px-group py-bond list-none border"
        aria-label="Cambios pendientes"
        data-sync-queue
      >
        <li
          v-for="row in queue"
          :key="row.key"
          class="border-line gap-sibling py-item flex min-h-16 items-center justify-between border-t first:border-t-0"
        >
          <span class="flex min-w-0 flex-col">
            <span class="text-muted text-meta">{{ row.kind }}</span>
            <span class="truncate text-[15px] font-bold">{{ row.text }}</span>
          </span>
          <span class="text-muted text-meta shrink-0">{{ row.act }}</span>
        </li>
      </ul>
    </template>
  </div>
</template>
