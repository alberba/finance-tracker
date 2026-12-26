<script setup lang="ts">
import { computed, ref } from 'vue'

import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { useSettingsStore } from '../../../stores/settings'
import NeonButton from '../../ui/NeonButton.vue'
import type { PendingDeletion } from './deletion'
import { useEntityActions } from './entity-actions'
import NeonDeleteButton from './NeonDeleteButton.vue'
import NeonEntitySheet from './NeonEntitySheet.vue'
import NeonSettingsBlock from './NeonSettingsBlock.vue'
import NeonScrollArea from '../../ui/NeonScrollArea.vue'
import NeonSettingsField from './NeonSettingsField.vue'
import { useTickerSuggestions } from './ticker-suggestions'
import { DATA_ROW, HEAD_ROW, PLAIN_ROW, TOTAL_FIGURE } from './table-styles'
import { movementCount, type AssetRow, type AssetsTable } from './view-model'

// Activos: the starting value of each investment grouping, where its price
// comes from and, under its name, what needs a look. Name and value are edited in place.
const props = defineProps<{ table: AssetsTable }>()
const emit = defineEmits<{ ask: [deletion: PendingDeletion] }>()

const settingsStore = useSettingsStore()
const { formatMoney } = useMoneyFormatter()
const actions = useEntityActions('investment')
const sharedDate = computed(() => actions.sharedBalanceDate(props.table.rows))
const balanceHead = computed(() =>
  sharedDate.value ? `${actions.words.amount} ${sharedDate.value}` : actions.words.balance,
)
// A proposal for each asset whose movements carry a symbol but that has none to be quoted by.
const suggestions = useTickerSuggestions(() =>
  props.table.rows.filter((row) => !row.ticker && row.symbol).map((row) => row.symbol),
)
const COLUMNS = 'grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_190px_44px]'

function rename(row: AssetRow, name: string): Promise<boolean> {
  return settingsStore.saveEntity(row.id, name, row.openingBalance)
}

function rebalance(row: AssetRow, text: string): Promise<boolean> {
  return actions.save(row, row.name, text)
}

function askDelete(row: AssetRow): void {
  emit('ask', actions.deletion(row))
}

function askLink(link: NonNullable<AssetRow['link']>): void {
  const linking = actions.linking(link)
  if (linking) emit('ask', linking)
}

const adding = ref(false)
</script>

<template>
  <NeonSettingsBlock id="activos" title="Activos">
    <NeonScrollArea v-if="table.rows.length" axis="x">
      <div role="table" aria-label="Activos de inversión" class="grid min-w-[720px]">
        <div role="row" :class="[HEAD_ROW, COLUMNS]">
          <span role="columnheader">Activo</span>
          <span role="columnheader">Cotización</span>
          <span role="columnheader" class="text-end text-balance">{{ balanceHead }}</span>
          <span />
        </div>
        <div
          v-for="row in table.rows"
          :key="row.id"
          role="row"
          :class="[DATA_ROW, COLUMNS]"
          :data-asset-id="row.id"
        >
          <span role="cell" class="grid min-w-0">
            <NeonSettingsField
              :model-value="row.name"
              :draft-key="`name-${row.id}`"
              label="Nombre del activo"
              :check="(name) => actions.nameProblem(name, row.id)"
              :save="(name) => rename(row, name)"
            />
            <span v-if="row.detail" class="text-muted text-note px-sibling truncate">
              {{ row.detail }}
            </span>
            <span
              v-if="row.warning"
              class="text-accent-text text-note gap-item px-sibling flex min-w-0 items-center"
            >
              <span class="bg-accent size-2 shrink-0 rounded-full" aria-hidden="true" />
              <span class="min-w-0 wrap-anywhere">{{ row.warning }}</span>
              <button
                v-if="row.link"
                type="button"
                class="outline-accent min-h-6 shrink-0 rounded-xs font-bold underline underline-offset-2 focus-visible:outline-2"
                :aria-label="`Vincular ${movementCount(row.link.count)} a ${row.name}`"
                @click="askLink(row.link)"
              >
                Vincular
              </button>
            </span>
          </span>
          <span role="cell" class="grid min-w-0">
            <NeonSettingsField
              :model-value="row.ticker"
              :draft-key="`ticker-${row.id}`"
              :label="`Símbolo de cotización de ${row.quoted}`"
              :data-asset-quote="row.id"
              placeholder="Sin símbolo"
              :save="(ticker) => actions.setTicker(row.instrumentId, ticker, row.symbol)"
            />
            <span v-if="row.quoted !== row.name" class="text-muted text-meta px-sibling truncate">{{
              row.quoted
            }}</span>
            <span v-if="row.provider" class="text-muted text-meta px-sibling truncate">{{
              row.provider
            }}</span>
            <button
              v-else-if="suggestions[row.symbol]"
              type="button"
              class="text-accent-text text-meta outline-accent px-sibling justify-self-start rounded-xs font-bold underline underline-offset-2 focus-visible:outline-2"
              :aria-label="`Usar ${suggestions[row.symbol]} como símbolo de cotización de ${row.quoted}`"
              data-ticker-suggestion
              @click="actions.setTicker(row.instrumentId, suggestions[row.symbol], row.symbol)"
            >
              Usar {{ suggestions[row.symbol] }}
            </button>
          </span>
          <span role="cell" class="min-w-0">
            <NeonSettingsField
              :model-value="formatMoney(row.openingBalance)"
              :draft-key="`balance-${row.id}`"
              :label="`Valor de ${row.name} ${actions.balanceDate(row.id)}`"
              kind="figure"
              :check="actions.balanceProblem"
              :save="(text) => rebalance(row, text)"
            />
            <span v-if="!sharedDate" class="text-muted text-note px-sibling block text-end">
              {{ actions.balanceDate(row.id) }}
            </span>
          </span>
          <span role="cell" class="flex justify-end">
            <NeonDeleteButton :label="`Eliminar ${row.name}`" @click="askDelete(row)" />
          </span>
        </div>
        <div v-if="table.rows.length > 1" role="row" :class="[PLAIN_ROW, COLUMNS]">
          <span role="cell" class="text-soft text-[15px] font-bold">Valor inicial total</span>
          <span role="cell" />
          <span role="cell" :class="TOTAL_FIGURE" data-settings-total="activos">
            {{ formatMoney(table.total) }}
          </span>
          <span role="cell" />
        </div>
      </div>
    </NeonScrollArea>
    <NeonButton class="-ms-group justify-self-start" @click="adding = true">
      Añadir {{ actions.words.one }}
    </NeonButton>
    <NeonEntitySheet v-model:open="adding" kind="investment" :row="null" />
  </NeonSettingsBlock>
</template>
