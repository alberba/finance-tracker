<script setup lang="ts">
import { computed, inject, nextTick, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'

import { useToday } from '../../../composables/useToday'
import { stockEventsAssetRows } from '../../../domain/stockevents/asset-rows'
import { recoverFocus } from '../../../lib/client/focus'
import { todayISO } from '../../../scripts/utils'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useStockEventsStore } from '../../../stores/stockevents'
import { DATA_IMPORT_PROVIDERS } from '../../providers'
import NeonButton from '../../ui/NeonButton.vue'
import NeonSwitch from '../../ui/NeonSwitch.vue'
import type { PendingDeletion } from './deletion'
import NeonSettingsBlock from './NeonSettingsBlock.vue'
import NeonStockEventsAssets from './NeonStockEventsAssets.vue'
import NeonStockEventsConnect from './NeonStockEventsConnect.vue'
import NeonStockEventsKey from './NeonStockEventsKey.vue'
import { BARE_BLOCK } from './settings-layout'
import { connectionStatus } from './stock-events'
import { MOBILE_CARD } from './table-styles'
import { STOCK_EVENTS_PAGE } from './view-model'

// Conexiones › Stock Events: how the connection is, where each asset is sent,
// the key and what is sent. Without a key, only how to connect it.
const emit = defineEmits<{ ask: [deletion: PendingDeletion] }>()

const store = useStockEventsStore()
const financialStateStore = useFinancialStateStore()
const today = useToday()
const mobile = inject(BARE_BLOCK, false)
const keyBlock = useTemplateRef<InstanceType<typeof NeonStockEventsKey>>('keyBlock')

const rows = computed(() =>
  stockEventsAssetRows(financialStateStore.state, store.assetConfig, todayISO(today.value)),
)
// The order is the one the page opened with: a row does not move under the finger that changes it.
// What has been sold is only here if it was still sent.
const order = shallowRef<string[]>([])
watch(
  rows,
  (all) => {
    const fresh = all.filter(
      ({ id, sold, watchlistId }) => (!sold || watchlistId !== null) && !order.value.includes(id),
    )
    if (fresh.length) order.value = [...order.value, ...fresh.map(({ id }) => id)]
  },
  { immediate: true },
)
const assets = computed(() =>
  order.value.flatMap((id) => rows.value.find((row) => row.id === id) ?? []),
)

const status = computed(() =>
  connectionStatus({
    error: store.connectionError,
    ready: store.watchlistsLoaded,
    enabled: store.settings.enabled,
    undelivered: store.undelivered,
    assets: assets.value,
    lists: { loaded: store.watchlistsLoaded, nameOf: store.watchlistName },
  }),
)

const importers = DATA_IMPORT_PROVIDERS.map(({ info }) => info.name).join(' o ')

const OPTIONS = [
  {
    title: 'Enviar compras y ventas',
    note: 'Se crean allí al apuntarlas o confirmarlas aquí. Si luego editas o borras una, hazlo también en Stock Events.',
    model: computed({
      get: () => store.settings.enabled,
      set: (value: boolean) => void store.setEnabled(value),
    }),
  },
  {
    title: `También las que entran solas desde ${importers}`,
    note: 'Si no, solo las que apuntas o confirmas tú.',
    model: computed({
      get: () => store.settings.importedTrades === true,
      set: (value: boolean) => void store.setImportedTrades(value),
    }),
  },
  {
    title: 'Mover el efectivo de la lista',
    note: 'Cada compra lo descuenta y cada venta lo suma.',
    model: computed({
      get: () => store.settings.tradesToCash === true,
      set: (value: boolean) => void store.setTradesToCash(value),
    }),
  },
]

/** What had the focus may have left the page. */
async function keepFocus(): Promise<void> {
  await nextTick()
  recoverFocus(document.getElementById(`cfg-${STOCK_EVENTS_PAGE.id}-title`))
}

// Connecting and removing the key take away the button that did it.
watch(() => store.credentialConfigured, keepFocus)

const retrying = ref(false)
async function retry(ask: () => Promise<void>): Promise<void> {
  if (retrying.value) return
  retrying.value = true
  await ask()
  retrying.value = false
  await keepFocus()
}

// The lists may have changed in Stock Events since they were loaded.
onMounted(() => void store.loadConnection())

const SIDE_TITLE = 'flex min-h-10 items-center text-[16px] font-extrabold'
const SIDE_BOX = mobile ? MOBILE_CARD : ''
const SIDE_ROW = mobile ? 'border-line border-t first:border-t-0' : 'border-line border-t'
</script>

<template>
  <NeonSettingsBlock
    :id="STOCK_EVENTS_PAGE.id"
    :title="STOCK_EVENTS_PAGE.label"
    :parent="STOCK_EVENTS_PAGE.parent"
  >
    <NeonStockEventsConnect v-if="store.credentialLoaded && !store.credentialConfigured" />
    <div v-else class="gap-card @container/stock-events grid min-w-0">
      <div
        :role="status.action ? 'alert' : 'status'"
        class="text-soft gap-sibling frame:items-center flex items-start text-[16px]"
        data-stockevents-status
      >
        <svg
          v-if="status.action"
          class="text-loss size-[22px] shrink-0"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M12 4 2.5 20h19zM12 10v4M12 17h.01" />
        </svg>
        <div class="gap-x-group gap-y-sibling flex min-w-0 flex-wrap items-center">
          <p>
            <strong v-if="status.lead" class="text-text font-extrabold">{{ status.lead }}</strong>
            {{ status.text }}
          </p>
          <NeonButton
            v-if="status.action === 'retry' || status.action === 'resend'"
            variant="primary"
            @click="
              retry(status.action === 'retry' ? store.loadConnection : store.resendUndelivered)
            "
          >
            {{ retrying ? 'Reintentando…' : 'Reintentar' }}
          </NeonButton>
          <NeonButton
            v-else-if="status.action === 'change-key'"
            variant="primary"
            @click="keyBlock?.change()"
          >
            Cambiar la clave
          </NeonButton>
        </div>
      </div>

      <!-- The popover of a row is placed in this box. -->
      <div
        v-if="store.credentialConfigured || store.connectionError"
        class="gap-x-page gap-y-region relative grid min-w-0 grid-cols-[minmax(0,1fr)] items-start @min-[1000px]/stock-events:grid-cols-[minmax(0,1fr)_420px]"
      >
        <NeonStockEventsAssets :assets="assets" />
        <div class="gap-region grid min-w-0">
          <section v-if="store.credentialConfigured" aria-labelledby="stockevents-clave">
            <h3 id="stockevents-clave" :class="SIDE_TITLE">Clave</h3>
            <div :class="SIDE_BOX">
              <div :class="SIDE_ROW">
                <NeonStockEventsKey ref="keyBlock" @ask="emit('ask', $event)" />
              </div>
            </div>
          </section>
          <section aria-labelledby="stockevents-opciones">
            <h3 id="stockevents-opciones" :class="SIDE_TITLE">Opciones</h3>
            <div :class="SIDE_BOX">
              <div
                v-for="option in OPTIONS"
                :key="option.title"
                class="gap-group py-sibling flex min-h-16 items-center justify-between"
                :class="SIDE_ROW"
              >
                <span class="gap-bond grid">
                  <span class="text-row font-bold">{{ option.title }}</span>
                  <span class="text-muted text-note text-pretty">{{ option.note }}</span>
                </span>
                <NeonSwitch v-model="option.model.value" :label="option.title" />
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  </NeonSettingsBlock>
</template>
