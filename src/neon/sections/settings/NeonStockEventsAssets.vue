<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'

import { useMediaQuery } from '../../../composables/useMediaQuery'
import type { StockEventsAssetRow } from '../../../domain/stockevents/asset-rows'
import { useStockEventsStore } from '../../../stores/stockevents'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'
import NeonRowPopover from '../../ui/NeonRowPopover.vue'
import { FRAME_QUERY } from '../../ui/sheet-drag'
import NeonStockEventsAssetForm from './NeonStockEventsAssetForm.vue'
import { listLabel, lostList } from './stock-events'
import { HEAD_ROW, MOBILE_CARD } from './table-styles'

// The assets of the user's, each with the list it goes to and its ticker there.
// A row opens where to change them: a popover beside it on the desktop, a
// sheet on the phone.
const props = defineProps<{ assets: readonly StockEventsAssetRow[] }>()

const store = useStockEventsStore()
const desktopFrame = useMediaQuery(FRAME_QUERY)
const lists = computed(() => ({ loaded: store.watchlistsLoaded, nameOf: store.watchlistName }))

const open = ref(false)
const openId = ref<string | null>(null)
const asset = computed(() => props.assets.find(({ id }) => id === openId.value))
const form = useTemplateRef<InstanceType<typeof NeonStockEventsAssetForm>>('form')
const anchor = computed(() =>
  open.value && openId.value
    ? document.querySelector<HTMLElement>(`[data-stockevents-asset="${CSS.escape(openId.value)}"]`)
    : null,
)

function toggle(id: string): void {
  open.value = !(open.value && openId.value === id)
  openId.value = id
}

const COLUMNS =
  'frame:grid-cols-[minmax(0,1.3fr)_minmax(0,0.8fr)_minmax(0,1.1fr)_18px] grid-cols-[minmax(0,1fr)_auto_18px]'
</script>

<template>
  <section aria-label="Activos" class="min-w-0" :class="!desktopFrame && MOBILE_CARD">
    <div v-if="desktopFrame" :class="[HEAD_ROW, COLUMNS]" aria-hidden="true">
      <span>Activo</span>
      <span>Lista</span>
      <span>Ticker en Stock Events</span>
    </div>
    <ul class="grid min-w-0">
      <li
        v-for="row in assets"
        :key="row.id"
        class="border-line frame:first:border-t border-t first:border-t-0"
      >
        <button
          type="button"
          class="outline-accent gap-x-sibling py-item pointer-fine:hover:bg-panel2 aria-expanded:bg-panel2 group grid min-h-16 w-full min-w-0 items-center text-start focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-colors motion-safe:duration-160"
          :class="COLUMNS"
          aria-haspopup="dialog"
          :aria-expanded="open && openId === row.id"
          :data-stockevents-asset="row.id"
          @click="toggle(row.id)"
        >
          <span class="grid min-w-0">
            <span
              class="text-row truncate font-bold"
              :class="row.watchlistId === null && 'text-soft'"
              >{{ row.name }}</span
            >
            <span class="text-muted text-meta truncate">{{ row.meta }}</span>
          </span>
          <span
            class="frame:text-row min-w-0 text-[15px] wrap-anywhere"
            :class="
              row.watchlistId === null
                ? 'text-muted'
                : ['font-bold', lostList(row.watchlistId, lists) && 'text-loss']
            "
            >{{ listLabel(row.watchlistId, lists) }}</span
          >
          <span v-if="desktopFrame" class="flex min-w-0">
            <span
              v-if="row.watchlistId !== null"
              class="bg-panel2 text-text px-item py-bond group-aria-expanded:bg-line pointer-fine:group-hover:bg-line truncate rounded-[8px] font-mono text-[13px] font-bold tracking-[0.04em]"
              >{{ row.ticker }}</span
            >
          </span>
          <svg
            class="text-muted size-[18px]"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M9 6l6 6-6 6" />
          </svg>
        </button>
      </li>
    </ul>
    <p v-if="!assets.length" class="text-muted text-note py-group">
      Aquí saldrá cada activo que apuntes en Inversión.
    </p>
  </section>

  <NeonRowPopover
    v-if="desktopFrame && asset"
    v-model:open="open"
    :title="asset.name"
    :kicker="asset.meta"
    :anchor="anchor"
    rows="[data-stockevents-asset]"
    @opened="form?.focusChosen()"
  >
    <NeonStockEventsAssetForm :key="asset.id" ref="form" :asset="asset" :open="open" />
  </NeonRowPopover>
  <NeonDetailPanel
    v-else-if="asset"
    v-model:open="open"
    :title="asset.name"
    :kicker="asset.meta"
    @closed="openId = null"
  >
    <NeonStockEventsAssetForm :asset="asset" :open="open" />
  </NeonDetailPanel>
</template>
