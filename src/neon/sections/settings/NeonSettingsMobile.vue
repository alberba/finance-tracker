<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, nextTick, onMounted, provide, ref, shallowRef, watch } from 'vue'

import { useAccountRequirement } from '../../../composables/useAccountRequirement'
import { useMovementDetailRequest } from '../../../composables/useMovementDetailRequest'
import { useSectionNavigation } from '../../../composables/useSectionNavigation'
import { baseCurrencyOf } from '../../../domain/investment/exchange-rates'
import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { isDemoMode } from '../../../scripts/demo-mode'
import type { BudgetType } from '../../../scripts/types'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useRecurringStore } from '../../../stores/recurring'
import { useSettingsStore } from '../../../stores/settings'
import NeonSwitch from '../../ui/NeonSwitch.vue'
import { ruleDeletion, type PendingDeletion } from './deletion'
import { useEntityActions, type EntityKind } from './entity-actions'
import NeonAccountBlock from './NeonAccountBlock.vue'
import NeonCategoryList from './NeonCategoryList.vue'
import NeonConnectionsBlock from './NeonConnectionsBlock.vue'
import NeonEntitySheet from './NeonEntitySheet.vue'
import NeonMobileRows from './NeonMobileRows.vue'
import NeonPreferencesBlock from './NeonPreferencesBlock.vue'
import NeonRuleFormPanel from './NeonRuleFormPanel.vue'
import NeonRuleHistoryPanel from './NeonRuleHistoryPanel.vue'
import NeonSecurityBlock from './NeonSecurityBlock.vue'
import NeonStockEventsPage from './NeonStockEventsPage.vue'
import { BARE_BLOCK } from './settings-layout'
import { MOBILE_CARD, PRESS } from './table-styles'
import {
  assetMeta,
  CATEGORY_KINDS,
  investmentRulesTable,
  mobileIndex,
  ruleMeta,
  STOCK_EVENTS_PAGE,
  type AccountsTable,
  type AssetsTable,
  type LiabilitiesTable,
  type MobilePartId,
  type RulesTable,
  type SettingsPageId,
  type SettingsPartId,
} from './view-model'

// Configuración in the mobile frame (artboard «Configuración · móvil · Pixel
// 10», #444): the same data as the desktop page, laid out for one column. An
// index of the apartados, grouped, each with how much it holds; tapping
// one opens it on its own screen with «‹ Ajustes» to go back. The tables
// become lists whose rows open a sheet to edit them; the rest of the blocks
// are the desktop ones, without their own title.
const props = defineProps<{
  /** The apartado open on its own screen; null shows the index. */
  view: MobilePartId | SettingsPageId | null
  isActive: boolean
  accounts: AccountsTable
  assets: AssetsTable
  liabilities: LiabilitiesTable
  rules: RulesTable
  counts: Record<SettingsPartId, number | null>
  security: boolean
  /** The asset whose sheet opens on arrival, to give it a price source. */
  openAssetId?: string
}>()
const emit = defineEmits<{
  ask: [deletion: PendingDeletion]
  open: [part: MobilePartId | SettingsPageId]
  close: [to?: MobilePartId]
}>()

provide(BARE_BLOCK, true)

const { viewModel } = storeToRefs(useSettingsStore())
const financialStateStore = useFinancialStateStore()
const recurringStore = useRecurringStore()
const { formatMoney } = useMoneyFormatter()
const { needsAccount } = useAccountRequirement()
const { request: requestMovementDetail } = useMovementDetailRequest()
const { navigateTo } = useSectionNavigation()

const groups = computed(() =>
  mobileIndex({
    counts: props.counts,
    alerts: props.assets.alerts,
    year: viewModel.value.year,
    currency: viewModel.value.currency,
    security: props.security,
    account: !isDemoMode(),
  }),
)
const page = computed(() => (props.view === STOCK_EVENTS_PAGE.id ? STOCK_EVENTS_PAGE : undefined))
const current = computed(
  () =>
    page.value ?? groups.value.flatMap((group) => group.items).find(({ id }) => id === props.view),
)

// Each screen starts at its top, with the focus on its title.
watch(
  () => props.view,
  async () => {
    window.scrollTo?.({ top: 0 })
    await nextTick()
    if (props.isActive) document.getElementById('settings-title')?.focus({ preventScroll: true })
  },
)

// ---- Cuentas, Activos, Pasivos ----
const accountRows = computed(() =>
  props.accounts.rows.map((row) => ({
    ...row,
    title: row.name,
    meta: row.liquidity,
    amount: formatMoney(row.openingBalance),
  })),
)
const assetRows = computed(() =>
  props.assets.rows.map((row) => ({
    ...row,
    title: row.name,
    meta: assetMeta(row),
    amount: formatMoney(row.openingBalance),
  })),
)
const liabilityRows = computed(() =>
  props.liabilities.rows.map((row) => ({
    id: row.id,
    name: row.name,
    openingBalance: row.openingBalance,
    title: row.name,
    meta: '',
    amount: formatMoney(row.openingBalance),
  })),
)

const ENTITY_PARTS = [
  { part: 'cuentas', kind: 'cash', rows: accountRows, totalLabel: 'Saldo inicial total' },
  { part: 'activos', kind: 'investment', rows: assetRows, totalLabel: 'Valor inicial total' },
  { part: 'pasivos', kind: 'liability', rows: liabilityRows, totalLabel: 'Deuda inicial total' },
] as const
const TOTALS: Record<EntityKind, () => number> = {
  cash: () => props.accounts.total,
  investment: () => props.assets.total,
  liability: () => props.liabilities.total,
}
const entityPart = computed(() => ENTITY_PARTS.find((entry) => entry.part === props.view))
const actions = {
  cash: useEntityActions('cash'),
  investment: useEntityActions('investment'),
  liability: useEntityActions('liability'),
}

type EntityRow = { id: string; name: string; openingBalance: number }
const sheet = shallowRef<{ kind: EntityKind; row: EntityRow | null } | null>(null)
const sheetOpen = ref(false)

function openSheet(kind: EntityKind, row: EntityRow | null): void {
  sheet.value = { kind, row }
  sheetOpen.value = true
}

onMounted(() => {
  const row = assetRows.value.find(({ id }) => id === props.openAssetId)
  if (row) openSheet('investment', row)
})

// ---- Categorías ----
const categoryTab = ref<BudgetType>('expense')
const category = computed(() => CATEGORY_KINDS.find((tab) => tab.kind === categoryTab.value)!)

// ---- Recurrentes ----
const ruleRows = computed(() =>
  props.rules.rows.map((row) => ({
    ...row,
    title: row.name,
    meta: ruleMeta(row),
    gain: row.income,
    muted: !row.active,
  })),
)
const ruleOpen = ref(false)
const historyRuleId = ref<string | null>(null)
const historyOpen = ref(false)
const investmentRuleRows = computed(() =>
  investmentRulesTable(
    recurringStore.rules,
    financialStateStore.state.accounts,
    financialStateStore.state.categories,
    baseCurrencyOf(financialStateStore.state),
  ).map((row) => ({
    id: row.id,
    title: row.name,
    meta: ruleMeta(row),
    amount: row.amount,
    active: row.active,
    muted: !row.active,
  })),
)

function openHistory(id: string): void {
  historyRuleId.value = id
  historyOpen.value = true
}

// The detail stays open under the question: cancelling goes back to it.
function askDeleteRule(id: string): void {
  const row = [...ruleRows.value, ...investmentRuleRows.value].find((item) => item.id === id)
  if (!row) return
  emit(
    'ask',
    ruleDeletion(row.title, () => {
      recurringStore.removeRule(id)
      historyOpen.value = false
    }),
  )
}

function openMovement(transactionId: string): void {
  requestMovementDetail(transactionId)
  navigateTo('transactions')
}

function newRule(): void {
  if (!needsAccount.value) ruleOpen.value = true
}
</script>

<template>
  <div
    v-if="!current"
    class="gap-card grid min-w-0 grid-cols-[minmax(0,1fr)]"
    data-settings-mobile="index"
  >
    <h1
      id="settings-title"
      tabindex="-1"
      class="font-display text-h1 motion-safe:animate-rise font-bold outline-none @max-[16rem]:text-[28px]"
    >
      Configuración
    </h1>
    <nav aria-label="Ajustes" :class="MOBILE_CARD">
      <template v-for="group in groups" :key="group.title">
        <h2
          class="text-muted text-label tracking-label px-bond pbs-group pbe-item font-sans font-extrabold uppercase"
        >
          {{ group.title }}
        </h2>
        <ul class="grid grid-cols-[minmax(0,1fr)]">
          <li v-for="item in group.items" :key="item.id" class="border-line border-t">
            <button
              type="button"
              class="rounded-field gap-sibling px-bond py-item flex min-h-16 w-full min-w-0 items-center text-start"
              :class="PRESS"
              :data-settings-open="item.id"
              @click="emit('open', item.id)"
            >
              <span
                class="bg-panel2 text-soft grid size-[40px] shrink-0 place-items-center rounded-full"
                aria-hidden="true"
              >
                <svg
                  class="size-[20px]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <path :d="item.icon" />
                </svg>
              </span>
              <span
                class="gap-x-sibling flex min-w-0 flex-1 items-center @max-[16rem]:flex-col @max-[16rem]:items-stretch"
              >
                <span
                  class="text-row min-w-0 flex-1 truncate font-bold @max-[16rem]:wrap-anywhere @max-[16rem]:whitespace-normal"
                  >{{ item.label }}</span
                >
                <span
                  v-if="item.meta"
                  class="text-muted text-meta shrink-0 font-bold"
                  :data-settings-meta="item.id"
                >
                  {{ item.meta }}
                </span>
              </span>
              <svg
                class="text-muted size-[18px] shrink-0 @max-[16rem]:hidden"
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
      </template>
    </nav>
  </div>

  <div v-else class="gap-group grid min-w-0" :data-settings-mobile="current.id">
    <div>
      <button
        type="button"
        class="text-accent-text text-row gap-bond pe-sibling inline-flex min-h-11 items-center font-extrabold"
        :class="PRESS"
        @click="emit('close', page?.parent.id)"
      >
        <svg
          class="size-5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M15 6l-6 6 6 6" />
        </svg>
        {{ page?.parent.label ?? 'Ajustes' }}
      </button>
    </div>
    <header class="gap-item grid min-w-0">
      <h1
        id="settings-title"
        tabindex="-1"
        class="font-display text-h1-detail tracking-h1 leading-[1.15] font-bold outline-none"
      >
        {{ current.label }}
      </h1>
      <p
        v-if="current.id === 'recurrentes' && rules.rows.length > 1"
        class="text-soft text-[15px] leading-normal"
      >
        Neto al mes de las activas
        <span
          class="font-display font-semibold whitespace-nowrap"
          :class="rules.net >= 0 ? 'text-gain' : 'text-loss'"
          data-settings-rules-net
          >{{ rules.netText }}</span
        >
      </p>
    </header>

    <NeonMobileRows
      v-if="entityPart"
      :label="current.label"
      :rows="entityPart.rows.value"
      :delete-label="(row) => `Eliminar ${row.name}`"
      :edit-label="(row) => `Editar ${row.name}`"
      :add-label="actions[entityPart.kind].words.fresh"
      :total="
        entityPart.rows.value.length > 1
          ? {
              label: entityPart.totalLabel,
              value: formatMoney(TOTALS[entityPart.kind]()),
              hook: entityPart.part,
            }
          : undefined
      "
      @edit="openSheet(entityPart.kind, $event)"
      @remove="emit('ask', actions[entityPart.kind].deletion($event))"
      @add="openSheet(entityPart.kind, null)"
    />

    <template v-else-if="current.id === 'categorias'">
      <div
        role="group"
        aria-label="Tipo de categoría"
        class="bg-panel2 rounded-pill gap-bond p-bond @max-[16rem]:rounded-card flex w-fit max-w-full justify-self-center @max-[16rem]:flex-wrap"
      >
        <button
          v-for="tab in CATEGORY_KINDS"
          :key="tab.kind"
          type="button"
          class="rounded-pill text-note px-item min-h-9 font-extrabold pointer-coarse:min-h-11"
          :class="[PRESS, tab.kind === categoryTab ? 'bg-sel-bg text-sel-text' : 'text-soft']"
          :aria-pressed="tab.kind === categoryTab"
          @click="categoryTab = tab.kind"
        >
          {{ tab.label }}
        </button>
      </div>
      <div :class="MOBILE_CARD">
        <NeonCategoryList
          :key="category.kind"
          :title="category.label"
          :noun="category.noun"
          :kind="category.kind"
          :tags="viewModel[category.tagsKey]"
          @ask="emit('ask', $event)"
        />
      </div>
    </template>

    <template v-else-if="current.id === 'recurrentes'">
      <p v-if="needsAccount" class="text-muted text-note">
        Crea una cuenta para añadir reglas recurrentes.
      </p>
      <NeonMobileRows
        label="Reglas recurrentes"
        :rows="ruleRows"
        :edit-label="(row) => `Ver ${row.name}`"
        :add-label="needsAccount ? undefined : 'Nueva regla'"
        @edit="openHistory($event.id)"
        @add="newRule"
      >
        <template #trailing="{ row }">
          <NeonSwitch
            :model-value="row.active"
            :label="`Regla ${row.name} activa`"
            @update:model-value="recurringStore.toggleRule(row.id, $event)"
          />
        </template>
      </NeonMobileRows>
      <template v-if="investmentRuleRows.length">
        <h2 class="text-[16px] font-extrabold">Compras recurrentes</h2>
        <NeonMobileRows
          label="Compras recurrentes"
          :rows="investmentRuleRows"
          :edit-label="(row) => `Historial de la regla ${row.title}`"
          @edit="openHistory($event.id)"
        >
          <template #trailing="{ row }">
            <NeonSwitch
              :model-value="row.active"
              :label="`Regla ${row.title} activa`"
              @update:model-value="recurringStore.toggleRule(row.id, $event)"
            />
          </template>
        </NeonMobileRows>
      </template>
      <NeonRuleFormPanel v-model:open="ruleOpen" />
    </template>

    <div v-else-if="current.id === 'preferencias'" :class="MOBILE_CARD">
      <NeonPreferencesBlock />
    </div>
    <div v-else-if="current.id === 'seguridad'" :class="MOBILE_CARD">
      <NeonSecurityBlock />
    </div>
    <NeonConnectionsBlock v-else-if="current.id === 'conexiones'" @open="emit('open', $event)" />
    <NeonStockEventsPage
      v-else-if="current.id === STOCK_EVENTS_PAGE.id"
      @ask="emit('ask', $event)"
    />
    <div v-else-if="current.id === 'cuenta'" :class="MOBILE_CARD">
      <NeonAccountBlock />
    </div>

    <NeonRuleHistoryPanel
      v-model:open="historyOpen"
      :rule-id="historyRuleId"
      removable
      @remove="askDeleteRule"
      @open-movement="openMovement"
    />

    <NeonEntitySheet
      v-if="sheet"
      :key="sheet.kind"
      v-model:open="sheetOpen"
      :kind="sheet.kind"
      :row="sheet.row"
      @ask="emit('ask', $event)"
    />
  </div>
</template>
