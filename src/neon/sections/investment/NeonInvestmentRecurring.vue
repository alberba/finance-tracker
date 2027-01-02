<script setup lang="ts">
import { computed, ref } from 'vue'

import { useAccountRequirement } from '../../../composables/useAccountRequirement'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useRecurringStore } from '../../../stores/recurring'
import NeonButton from '../../ui/NeonButton.vue'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'
import NeonEmptyState from '../../ui/NeonEmptyState.vue'
import NeonSwitch from '../../ui/NeonSwitch.vue'
import NeonMobileRows from '../settings/NeonMobileRows.vue'
import NeonRuleFormPanel from '../settings/NeonRuleFormPanel.vue'
import { investmentRulesSummary, investmentRulesTable, ruleMeta } from '../settings/view-model'

// «Recurrentes»: the button of the cover that opens the purchases that repeat,
// the same ones as in Configuración → Recurrentes. Each is paused in its row,
// and opens in the panel that edits it, over this one. The dot says that one
// needs something from the person.
const financialStateStore = useFinancialStateStore()
const recurringStore = useRecurringStore()
const { needsAccount } = useAccountRequirement()

const open = ref(false)
const ruleOpen = ref(false)
const ruleId = ref<string | null>(null)

const rows = computed(() => {
  const { state, currency } = financialStateStore
  return investmentRulesTable(
    recurringStore.rules,
    state.accounts,
    state.categories,
    currency || 'EUR',
  ).map((row) => ({
    ...row,
    title: row.name,
    meta: row.incomplete ? 'Falta la cuenta de inversión' : ruleMeta(row),
    muted: !row.active,
  }))
})
const incomplete = computed(() => rows.value.some((row) => row.incomplete))
const summary = computed(() =>
  investmentRulesSummary(recurringStore.rules, financialStateStore.currency || 'EUR'),
)

/** The panel of a purchase or, without `id`, of a new one. */
function openRule(id: string | null): void {
  ruleId.value = id
  ruleOpen.value = true
}
</script>

<template>
  <button
    type="button"
    class="border-ctrl-line text-soft outline-accent rounded-pill gap-item px-group text-note relative inline-flex min-h-11 items-center border font-extrabold whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.97]"
    aria-haspopup="dialog"
    data-investment-recurring
    @click="open = true"
  >
    <svg
      class="size-4"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3" />
    </svg>
    Recurrentes
    <span v-if="incomplete" class="bg-peach size-2 rounded-full" aria-hidden="true"></span>
    <span v-if="incomplete" class="sr-only">, una necesita tu atención</span>
  </button>

  <NeonDetailPanel v-model:open="open" title="Compras recurrentes">
    <p v-if="rows.length" class="text-muted text-note" data-recurring-summary>{{ summary }}</p>
    <NeonMobileRows
      v-if="rows.length"
      label="Compras recurrentes"
      :rows="rows"
      :edit-label="(row) => `Editar ${row.title}`"
      @edit="openRule($event.id)"
    >
      <template #trailing="{ row }">
        <NeonSwitch
          :model-value="row.active"
          :label="`Regla ${row.title} activa`"
          @update:model-value="recurringStore.toggleRule(row.id, $event)"
        />
      </template>
    </NeonMobileRows>
    <NeonEmptyState v-else>
      {{
        needsAccount
          ? 'Crea una cuenta para añadir compras recurrentes.'
          : 'Aún no tienes compras recurrentes.'
      }}
    </NeonEmptyState>
    <template v-if="!needsAccount" #footer>
      <NeonButton @click="openRule(null)">Nueva compra recurrente</NeonButton>
    </template>
  </NeonDetailPanel>
  <NeonRuleFormPanel
    v-model:open="ruleOpen"
    :rule-id="ruleId"
    fixed-type="investment"
    @left="open = false"
  />
</template>
