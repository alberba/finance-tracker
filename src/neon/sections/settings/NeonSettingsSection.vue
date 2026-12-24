<script setup lang="ts">
import { lastReportOutcome } from '../../../lib/client/report-observations'
import { useScreenDiagnostic } from '../../reports/use-report-diagnostic'
import { computed, nextTick, onMounted, ref } from 'vue'

import { useMediaQuery } from '../../../composables/useMediaQuery'
import { usePriceSourceRequest } from '../../../composables/usePriceSourceRequest'
import { useSecuritySettings } from '../../../composables/useSecuritySettings'
import { useSettingsAssets } from '../../../composables/useSettingsAssets'
import { buildAccountRows } from '../../../domain/settings/view-model'
import { accountsOfKind } from '../../../lib/accounts'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useRecurringStore } from '../../../stores/recurring'
import { useStockEventsStore } from '../../../stores/stockevents'
import { useUiStore } from '../../../stores/ui'
import NeonConfirmDialog from '../../ui/NeonConfirmDialog.vue'
import { FRAME_QUERY } from '../../ui/sheet-drag'
import NeonAccountBlock from './NeonAccountBlock.vue'
import NeonAccountsBlock from './NeonAccountsBlock.vue'
import NeonAssetsBlock from './NeonAssetsBlock.vue'
import NeonCategoriesBlock from './NeonCategoriesBlock.vue'
import NeonConnectionsBlock from './NeonConnectionsBlock.vue'
import NeonLiabilitiesBlock from './NeonLiabilitiesBlock.vue'
import NeonPreferencesBlock from './NeonPreferencesBlock.vue'
import NeonRulesBlock from './NeonRulesBlock.vue'
import NeonSecurityBlock from './NeonSecurityBlock.vue'
import NeonSettingsMobile from './NeonSettingsMobile.vue'
import type { PendingDeletion } from './deletion'
import { scrollToId, useScrollSpy } from './use-scroll-spy'
import {
  accountsTable,
  alertsLabel,
  assetsTable,
  liabilitiesTable,
  type MobilePartId,
  partCounts,
  rulesTable,
  SETTINGS_PARTS,
  type SettingsPartId,
} from './view-model'

// Configuración (artboard «Configuración · 2560 px», #443):
// one page with an index of its apartados on the left and, on the right, a
// panel with each of them in turn. Tables edit in place; the index follows the
// scroll and takes you to an apartado. The mobile frame gets its own
// composition of the same tables (NeonSettingsMobile, #444): it is the frame,
// not the container, that decides, so its media query picks.
withDefaults(defineProps<{ isActive?: boolean }>(), { isActive: false })

const desktopFrame = useMediaQuery(FRAME_QUERY)
/** The apartado open on its own mobile screen; null shows the index. */
const mobileView = ref<MobilePartId | null>(null)
/** What the month close asked to give a price source to; it opens on Activos. */
const priceSource = usePriceSourceRequest().take()
if (priceSource) mobileView.value = 'activos'

const financialStateStore = useFinancialStateStore()
const recurringStore = useRecurringStore()
const stockEventsStore = useStockEventsStore()
const uiStore = useUiStore()
const { assets } = useSettingsAssets()

const state = computed(() => financialStateStore.state)
const accounts = computed(() =>
  accountsTable(buildAccountRows(state.value), (id) => stockEventsStore.watchlistName(id)),
)
const assetRows = computed(() => assetsTable(assets.value, priceSource))
const liabilities = computed(() =>
  liabilitiesTable(accountsOfKind(state.value.accounts, 'liability')),
)
const rules = computed(() => rulesTable(recurringStore.rules, state.value.accounts))
const counts = computed(() => partCounts({ ...state.value, recurringRules: recurringStore.rules }))
const alerts = computed(() => alertsLabel(assetRows.value.alerts))

// «Acceso y seguridad» only exists where Better Auth is the sign-in.
const { available: securityAvailable } = useSecuritySettings()
const parts = computed(() =>
  SETTINGS_PARTS.filter((part) => part.id !== 'seguridad' || securityAvailable.value),
)
const ids = computed(() => parts.value.map((part) => `cfg-${part.id}`))
const current = useScrollSpy(ids)
const diagnosticViews = {
  cuentas: 'accounts',
  activos: 'assets',
  pasivos: 'liabilities',
  categorias: 'categories',
  recurrentes: 'recurring',
  preferencias: 'preferences',
  seguridad: 'security',
  conexiones: 'connections',
  cuenta: 'account',
} as const
useScreenDiagnostic('settings', () => {
  const view = desktopFrame.value ? current.value?.replace(/^cfg-/, '') : mobileView.value
  const subview =
    view && Object.hasOwn(diagnosticViews, view)
      ? diagnosticViews[view as keyof typeof diagnosticViews]
      : 'index'
  return { subview, checks: [lastReportOutcome('settings', subview) ?? 'insufficient'] }
})

function goTo(id: SettingsPartId): void {
  scrollToId(`cfg-${id}`)
}

// Presupuesto sends the user to an apartado through the old tab names.
const FROM_TAB: Record<string, SettingsPartId> = {
  categories: 'categorias',
}

onMounted(async () => {
  if (priceSource && desktopFrame.value) {
    await nextTick()
    const field = document.querySelector<HTMLElement>(
      `[data-asset-quote="${CSS.escape(priceSource.accountId)}"]`,
    )
    field?.focus({ preventScroll: true })
    field?.scrollIntoView({ block: 'center' })
  }
  // The watchlists feed the Stock Events lists the accounts and assets show.
  await stockEventsStore.initializeCredential()
  if (stockEventsStore.credentialConfigured) await stockEventsStore.loadWatchlists()
  if (priceSource) return
  const target = FROM_TAB[uiStore.settingsTab]
  if (target && !desktopFrame.value) mobileView.value = target
  else if (target) {
    await nextTick()
    goTo(target)
  }
})

const deletion = ref<PendingDeletion | null>(null)
const confirmOpen = computed({
  get: () => deletion.value !== null,
  set: (value: boolean) => {
    if (!value) deletion.value = null
  },
})
// The dialog keeps what it says while it closes.
const shown = ref<PendingDeletion | null>(null)

function ask(request: PendingDeletion): void {
  shown.value = request
  deletion.value = request
}

function confirmDeletion(): void {
  shown.value?.run?.()
}
</script>

<template>
  <section
    v-show="isActive"
    id="settings"
    class="gap-card @container mx-auto grid w-full max-w-[1640px] min-w-0 content-start"
    aria-labelledby="settings-title"
  >
    <NeonSettingsMobile
      v-if="!desktopFrame"
      v-model:view="mobileView"
      :is-active="isActive"
      :accounts="accounts"
      :assets="assetRows"
      :liabilities="liabilities"
      :rules="rules"
      :counts="counts"
      :security="securityAvailable"
      :open-asset-id="priceSource?.accountId"
      @ask="ask"
    />
    <header
      v-if="desktopFrame"
      class="gap-x-card gap-y-group flex flex-wrap items-end justify-between"
    >
      <div class="gap-item grid min-w-0">
        <p class="text-muted text-label tracking-label font-sans font-extrabold uppercase">
          Datos maestros
        </p>
        <h1
          id="settings-title"
          tabindex="-1"
          class="font-display text-[clamp(30px,3.2cqi,44px)] leading-[1.1] font-bold tracking-[-0.03em] outline-none"
        >
          Configuración
        </h1>
        <p class="text-soft text-lede">
          Cada cuenta, activo y regla con todo lo suyo en un solo sitio.
        </p>
      </div>
      <button
        v-if="alerts"
        type="button"
        class="text-text outline-accent gap-sibling px-group inline-flex min-h-11 items-center text-[14px] font-extrabold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2"
        data-settings-alerts
        @click="goTo('activos')"
      >
        <span class="bg-accent size-2 rounded-full" aria-hidden="true" />
        {{ alerts }}
      </button>
    </header>

    <div v-if="desktopFrame" class="gap-card grid items-start @3xl:grid-cols-[232px_minmax(0,1fr)]">
      <nav
        aria-label="Índice de configuración"
        class="gap-bond @3xl:top-card flex overflow-x-auto @3xl:sticky @3xl:flex-col @3xl:overflow-visible"
      >
        <a
          v-for="part in parts"
          :key="part.id"
          :href="`#cfg-${part.id}`"
          class="outline-accent rounded-field gap-sibling px-group flex min-h-[46px] shrink-0 items-center text-[15px] focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:active:scale-[0.97]"
          :class="
            current === `cfg-${part.id}`
              ? 'bg-nav-active-bg text-nav-active-text font-bold'
              : 'text-soft pointer-fine:hover:bg-panel2 font-semibold'
          "
          :aria-current="current === `cfg-${part.id}` ? 'location' : undefined"
          @click.prevent="goTo(part.id)"
        >
          <svg
            class="size-5 shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path :d="part.icon" />
          </svg>
          <span class="min-w-0 flex-1 truncate">{{ part.label }}</span>
          <span
            v-if="counts[part.id] !== null"
            class="text-muted text-meta shrink-0 font-bold"
            :data-settings-count="part.id"
          >
            {{ counts[part.id] }}
          </span>
        </a>
      </nav>

      <div
        class="bg-panel border-line rounded-card motion-safe:animate-rise px-card pbs-bond pbe-card min-w-0 border"
      >
        <NeonAccountsBlock :table="accounts" @ask="ask" />
        <NeonAssetsBlock :table="assetRows" @ask="ask" />
        <NeonLiabilitiesBlock :table="liabilities" @ask="ask" />
        <NeonCategoriesBlock @ask="ask" />
        <NeonRulesBlock :table="rules" @ask="ask" />
        <NeonPreferencesBlock />
        <NeonSecurityBlock />
        <NeonConnectionsBlock />
        <NeonAccountBlock />
      </div>
    </div>

    <NeonConfirmDialog
      v-model:open="confirmOpen"
      :title="shown?.title ?? ''"
      :confirm-label="shown?.confirmLabel"
      :uses="shown?.uses"
      @confirm="confirmDeletion"
    >
      {{ shown?.message }}
    </NeonConfirmDialog>
  </section>
</template>
