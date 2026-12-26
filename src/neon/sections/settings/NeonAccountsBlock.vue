<script setup lang="ts">
import { computed, ref } from 'vue'

import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { useSettingsStore } from '../../../stores/settings'
import NeonButton from '../../ui/NeonButton.vue'
import NeonDeleteButton from './NeonDeleteButton.vue'
import NeonEntitySheet from './NeonEntitySheet.vue'
import NeonSettingsBlock from './NeonSettingsBlock.vue'
import NeonScrollArea from '../../ui/NeonScrollArea.vue'
import NeonSettingsField from './NeonSettingsField.vue'
import { DATA_ROW, HEAD_ROW, PLAIN_ROW, TOTAL_FIGURE } from './table-styles'
import type { AccountRow, AccountsTable } from './view-model'
import type { PendingDeletion } from './deletion'
import { useEntityActions } from './entity-actions'

// Cuentas: the starting balance of each account and, under its name, that its
// cash counts as liquidity of the portfolio. Name and balance are edited in place.
const props = defineProps<{ table: AccountsTable }>()
const emit = defineEmits<{ ask: [deletion: PendingDeletion] }>()

const settingsStore = useSettingsStore()
const { formatMoney } = useMoneyFormatter()
const actions = useEntityActions('cash')
const sharedDate = computed(() => actions.sharedBalanceDate(props.table.rows))
const balanceHead = computed(() =>
  sharedDate.value ? `${actions.words.amount} ${sharedDate.value}` : actions.words.balance,
)
const COLUMNS = 'grid-cols-[minmax(0,2fr)_190px_44px]'

function rename(row: AccountRow, name: string): Promise<boolean> {
  return settingsStore.saveEntity(row.id, name, row.openingBalance)
}

function rebalance(row: AccountRow, text: string): Promise<boolean> {
  return actions.save(row, row.name, text)
}

function askDelete(row: AccountRow): void {
  emit('ask', actions.deletion(row))
}

const adding = ref(false)
</script>

<template>
  <NeonSettingsBlock id="cuentas" title="Cuentas">
    <NeonScrollArea v-if="table.rows.length" axis="x">
      <div role="table" aria-label="Cuentas de liquidez" class="grid min-w-[560px]">
        <div role="row" :class="[HEAD_ROW, COLUMNS]">
          <span role="columnheader">Nombre</span>
          <span role="columnheader" class="text-end text-balance">{{ balanceHead }}</span>
          <span />
        </div>
        <div
          v-for="row in table.rows"
          :key="row.id"
          role="row"
          :class="[DATA_ROW, COLUMNS]"
          :data-account-id="row.id"
        >
          <span role="cell" class="grid min-w-0">
            <NeonSettingsField
              :model-value="row.name"
              :draft-key="`name-${row.id}`"
              label="Nombre de la cuenta"
              :check="(name) => actions.nameProblem(name, row.id)"
              :save="(name) => rename(row, name)"
            />
            <span v-if="row.liquidity" class="text-muted text-note px-sibling truncate">
              {{ row.liquidity }}
            </span>
          </span>
          <span role="cell" class="min-w-0">
            <NeonSettingsField
              :model-value="formatMoney(row.openingBalance)"
              :draft-key="`balance-${row.id}`"
              :label="`Saldo de ${row.name} ${actions.balanceDate(row.id)}`"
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
          <span role="cell" class="text-soft text-[15px] font-bold">Saldo inicial total</span>
          <span role="cell" :class="TOTAL_FIGURE" data-settings-total="cuentas">
            {{ formatMoney(table.total) }}
          </span>
          <span role="cell" />
        </div>
      </div>
    </NeonScrollArea>
    <NeonButton class="-ms-group justify-self-start" @click="adding = true">
      Añadir {{ actions.words.one }}
    </NeonButton>
    <NeonEntitySheet v-model:open="adding" kind="cash" :row="null" />
  </NeonSettingsBlock>
</template>
