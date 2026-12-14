<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, watch } from 'vue'
import type { Component } from 'vue'

import { useFinanceReady } from '../../composables/useFinanceReady'
import { useUserTheme } from '../../composables/useNeonTheme'
import type { SectionId } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useStockEventsStore } from '../../stores/stockevents'
import { useUiStore } from '../../stores/ui'
import NeonReportLauncher from '../layout/NeonReportLauncher.vue'
import NeonSetup from '../onboarding/NeonSetup.vue'
import NeonTour from '../onboarding/NeonTour.vue'

const sectionLoaders = {
  dashboard: () => import('../dashboard/NeonDashboardSection.vue'),
  transactions: () => import('../sections/transactions/NeonTransactionsSection.vue'),
  budget: () => import('../sections/budget/NeonBudgetSection.vue'),
  wealth: () => import('../sections/wealth/NeonWealthSection.vue'),
  investment: () => import('../sections/investment/NeonInvestmentSection.vue'),
  goals: () => import('../sections/goals/NeonGoalsSection.vue'),
  settings: () => import('../sections/settings/NeonSettingsSection.vue'),
  data: () => import('../sections/data/NeonDataSection.vue'),
} satisfies Record<SectionId, () => Promise<unknown>>

/** «Mis reportes» is a page, not a section. */
const reportsLoader = () => import('../sections/reports/NeonReportsSection.vue')

const ReportsPage = defineAsyncComponent(reportsLoader)

const sectionComponents = {
  dashboard: defineAsyncComponent(sectionLoaders.dashboard),
  transactions: defineAsyncComponent(sectionLoaders.transactions),
  budget: defineAsyncComponent(sectionLoaders.budget),
  wealth: defineAsyncComponent(sectionLoaders.wealth),
  investment: defineAsyncComponent(sectionLoaders.investment),
  goals: defineAsyncComponent(sectionLoaders.goals),
  settings: defineAsyncComponent(sectionLoaders.settings),
  data: defineAsyncComponent(sectionLoaders.data),
} satisfies Record<SectionId, Component>

const props = withDefaults(
  defineProps<{
    activeSection?: SectionId
    page?: 'section' | 'reports'
  }>(),
  { activeSection: 'dashboard', page: 'section' },
)

/**
 * The page this load opened starts downloading right away, alongside the
 * session and data bootstrap, instead of once they are done: its chunk is
 * the one the first render waits for.
 */
const firstPageLoad: Promise<unknown> =
  props.page === 'reports' ? reportsLoader() : sectionLoaders[props.activeSection]()

/**
 * Warm every section chunk once the first page is on screen and the browser
 * goes idle.
 *
 * Lazy sections keep the first paint cheap, but a chunk that has never been
 * fetched cannot be fetched at all once the app is offline — so navigating to
 * a section you had not already visited rendered nothing, which defeats the
 * point of the offline/outbox mode. Prefetching afterwards keeps the initial
 * render exactly as light (only the opened page is in the critical path) while
 * making every section reachable offline shortly after load. Failures are
 * ignored on purpose: this is opportunistic, and the real navigation still
 * awaits the same loader.
 */
onMounted(() => {
  // /reportes has its own lazy page and data; warming eight section chunks
  // there only competes with the reports request. Data Saver users opt out of
  // background downloads entirely.
  if (props.page === 'reports') return
  const connection = (
    navigator as Navigator & { connection?: { saveData?: boolean } }
  ).connection
  if (connection?.saveData) return

  const prefetchSections = () => {
    for (const load of [...Object.values(sectionLoaders), reportsLoader]) {
      void load().catch(() => undefined)
    }
  }

  // Wait for the page load, the opened page's chunk and data, and the first
  // idle window: hydration, the session lookup and the first paint must not
  // share bandwidth with eight background chunks. `load` alone is not enough:
  // a directly opened section fetches its chunk after the islands, so `load`
  // can fire before it. Offline sections are still warmed a few seconds later.
  const schedulePrefetch = () => {
    if ('requestIdleCallback' in window) {
      window.requestIdleCallback(prefetchSections, { timeout: 5000 })
    } else {
      setTimeout(prefetchSections, 2000)
    }
  }
  const pageLoaded = new Promise<void>((resolve) => {
    if (document.readyState === 'complete') resolve()
    else window.addEventListener('load', () => resolve(), { once: true })
  })
  const shown = new Promise<void>((resolve) => {
    const stop = watch(
      canShow,
      (ready) => {
        if (!ready) return
        queueMicrotask(() => stop())
        resolve()
      },
      { immediate: true },
    )
  })
  void Promise.all([pageLoaded, shown, firstPageLoad.catch(() => undefined)]).then(
    schedulePrefetch,
  )
})

const uiStore = useUiStore()
useUserTheme()
const stockEventsStore = useStockEventsStore()
uiStore.setActiveSection(props.activeSection)
uiStore.setPage(props.page)

const currentSection = computed(() => uiStore.ui.activeSection)
const activeSectionComponent = computed(() => sectionComponents[currentSection.value])
const isReportsPage = computed(() => uiStore.page === 'reports')
// A section shows once the shell has the data (sync, or the demo's local copy),
// not before: mounted on the empty state it would draw its empty cards and
// then jump when the data arrives, its entrance spent on nothing. If loading
// fails, it shows anyway, with whatever the client has.
const financeReady = useFinanceReady()
const financialStateStore = useFinancialStateStore()
const canShow = computed(() => financeReady.value || financialStateStore.status === 'error')
</script>

<template>
  <div class="contents" data-finance-workspace>
    <NeonSetup />
    <NeonTour />
    <template v-if="!canShow" />
    <ReportsPage v-else-if="isReportsPage" />
    <component :is="activeSectionComponent" v-else :key="currentSection" :is-active="true" />
    <NeonReportLauncher />
  </div>
</template>
