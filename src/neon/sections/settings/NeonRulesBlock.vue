<script setup lang="ts">
import { computed, ref } from 'vue'

import { useAccountRequirement } from '../../../composables/useAccountRequirement'
import { useMovementDetailRequest } from '../../../composables/useMovementDetailRequest'
import { useSectionNavigation } from '../../../composables/useSectionNavigation'
import { baseCurrencyOf } from '../../../domain/investment/exchange-rates'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useRecurringStore } from '../../../stores/recurring'
import NeonButton from '../../ui/NeonButton.vue'
import NeonSwitch from '../../ui/NeonSwitch.vue'
import { ruleDeletion, type PendingDeletion } from './deletion'
import NeonRuleFormPanel from './NeonRuleFormPanel.vue'
import NeonRuleHistoryPanel from './NeonRuleHistoryPanel.vue'
import NeonSettingsBlock from './NeonSettingsBlock.vue'
import NeonScrollArea from '../../ui/NeonScrollArea.vue'
import { DATA_ROW, HEAD_ROW, PLAIN_ROW, TOTAL_FIGURE } from './table-styles'
import { investmentRulesTable, type RulesTable } from './view-model'

// Recurrentes: the income, expense and saving rules that keep generating
// pending movements and, below, the purchases that repeat. They are paused or
// resumed in place; the name opens the history of the rule, where it is removed.
const props = defineProps<{ table: RulesTable }>()
const emit = defineEmits<{ ask: [deletion: PendingDeletion] }>()

const recurringStore = useRecurringStore()
const financialStateStore = useFinancialStateStore()
const { needsAccount } = useAccountRequirement()
const { request: requestMovementDetail } = useMovementDetailRequest()
const { navigateTo } = useSectionNavigation()
const COLUMNS = 'grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_150px_170px_72px]'
const investmentRules = computed(() =>
  investmentRulesTable(
    recurringStore.rules,
    financialStateStore.state.accounts,
    financialStateStore.state.categories,
    baseCurrencyOf(financialStateStore.state),
  ),
)
const NAME_BUTTON =
  'outline-accent decoration-ctrl-line pointer-fine:hover:decoration-current min-w-0 max-w-full justify-self-start truncate rounded-xs text-start text-[16px] font-bold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 pointer-coarse:min-h-11'
const historyRuleId = ref<string | null>(null)
const historyOpen = ref(false)

function openHistory(id: string): void {
  historyRuleId.value = id
  historyOpen.value = true
}

function openMovement(transactionId: string): void {
  requestMovementDetail(transactionId)
  navigateTo('transactions')
}

// The history stays open under the question: cancelling goes back to it.
function askDelete(id: string): void {
  const row = [...props.table.rows, ...investmentRules.value].find((item) => item.id === id)
  if (!row) return
  emit(
    'ask',
    ruleDeletion(row.name, () => {
      recurringStore.removeRule(id)
      historyOpen.value = false
    }),
  )
}

const adding = ref(false)
</script>

<template>
  <NeonSettingsBlock id="recurrentes" title="Recurrentes">
    <p v-if="needsAccount" class="text-muted text-note">
      Crea una cuenta para añadir reglas recurrentes.
    </p>
    <NeonScrollArea v-if="table.rows.length" axis="x">
      <div role="table" aria-label="Reglas recurrentes" class="grid min-w-[800px]">
        <div role="row" :class="[HEAD_ROW, COLUMNS]">
          <span role="columnheader">Regla</span>
          <span role="columnheader">Frecuencia</span>
          <span role="columnheader">Próximo</span>
          <span role="columnheader" class="text-end">Importe</span>
          <span role="columnheader" class="text-end">Activa</span>
        </div>
        <div
          v-for="row in table.rows"
          :key="row.id"
          role="row"
          :class="[DATA_ROW, COLUMNS]"
          :data-settings-rule-id="row.id"
        >
          <span role="cell" class="grid min-w-0">
            <button
              type="button"
              :class="[NAME_BUTTON, row.active ? '' : 'opacity-60']"
              :aria-label="`Ver ${row.name}`"
              @click="openHistory(row.id)"
            >
              {{ row.name }}
            </button>
            <span class="text-muted text-note truncate px-0">{{ row.detail }}</span>
          </span>
          <span role="cell" class="text-soft text-[15px]">{{ row.frequency }}</span>
          <span role="cell" class="text-soft text-[15px]">{{ row.next }}</span>
          <span
            role="cell"
            class="font-display justify-self-end text-[16px] font-semibold whitespace-nowrap"
            :class="row.income ? 'text-gain' : 'text-text'"
            data-settings-rule-amount
          >
            {{ row.amount }}
          </span>
          <span role="cell" class="flex justify-end">
            <NeonSwitch
              :model-value="row.active"
              :label="`Regla ${row.name} activa`"
              @update:model-value="recurringStore.toggleRule(row.id, $event)"
            />
          </span>
        </div>
        <div v-if="table.rows.length > 1" role="row" :class="[PLAIN_ROW, COLUMNS]">
          <span role="cell" class="text-soft text-[15px] font-bold"
            >Neto al mes de las activas</span
          >
          <span role="cell" />
          <span role="cell" />
          <span
            role="cell"
            :class="[TOTAL_FIGURE, table.net >= 0 ? 'text-gain' : 'text-loss']"
            data-settings-rules-net
          >
            {{ table.netText }}
          </span>
          <span role="cell" />
        </div>
      </div>
    </NeonScrollArea>
    <NeonButton v-if="!needsAccount" class="-ms-group justify-self-start" @click="adding = true">
      Añadir regla
    </NeonButton>
    <section
      v-if="investmentRules.length"
      class="gap-item grid"
      aria-labelledby="cfg-investment-rules"
    >
      <h3 id="cfg-investment-rules" class="text-[16px] font-extrabold">Compras recurrentes</h3>
      <ul class="gap-bond grid list-none">
        <li
          v-for="rule in investmentRules"
          :key="rule.id"
          class="border-line gap-x-group gap-y-bond py-item flex min-h-14 flex-wrap items-center justify-between border-t"
          :data-settings-investment-rule="rule.id"
        >
          <span class="grid min-w-0 flex-1 basis-[220px]">
            <button
              type="button"
              :class="[NAME_BUTTON, rule.active ? '' : 'opacity-60']"
              :aria-label="`Historial de la regla ${rule.name}`"
              @click="openHistory(rule.id)"
            >
              {{ rule.name }}
            </button>
            <span class="text-muted text-meta">{{ rule.detail }} · {{ rule.frequency }}</span>
          </span>
          <span class="text-soft text-meta">{{
            rule.active ? `Próxima: ${rule.next}` : rule.next
          }}</span>
          <span class="font-display text-[15px] font-semibold tabular-nums">{{ rule.amount }}</span>
          <NeonSwitch
            :model-value="rule.active"
            :label="`Regla ${rule.name} activa`"
            @update:model-value="recurringStore.toggleRule(rule.id, $event)"
          />
        </li>
      </ul>
    </section>
    <NeonRuleFormPanel v-model:open="adding" />
    <NeonRuleHistoryPanel
      v-model:open="historyOpen"
      :rule-id="historyRuleId"
      removable
      @remove="askDelete"
      @open-movement="openMovement"
    />
  </NeonSettingsBlock>
</template>
