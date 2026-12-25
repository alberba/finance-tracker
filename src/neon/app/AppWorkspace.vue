<script setup lang="ts">
import { computed, defineAsyncComponent, h, onMounted, ref, watch } from 'vue'
import type { AsyncComponentLoader, Component } from 'vue'

import { useFinanceReady } from '../../composables/useFinanceReady'
import { useUserTheme } from '../../composables/useNeonTheme'
import { pageTitle } from '../../config/app-sections'
import { recoverFocus } from '../../lib/client/focus'
import { reloadPage } from '../../lib/client/sync-connection'
import { retryLoad } from '../../scripts/app/load-retry'
import type { SectionId } from '../../scripts/types'
import NeonLoadError from './NeonLoadError.vue'
import { reportsLoader, sectionLoaders } from './section-loaders'
import { useYearTurn } from './use-year-turn'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useStockEventsStore } from '../../stores/stockevents'
import { useUiStore } from '../../stores/ui'
import NeonReportLauncher from '../layout/NeonReportLauncher.vue'
import NeonSetup from '../onboarding/NeonSetup.vue'
import NeonTour from '../onboarding/NeonTour.vue'

/** A page mounted again downloads its code again, if it had failed. */
const attempt = ref(0)
const PageError = () =>
  h(NeonLoadError, {
    message: 'No se ha podido abrir esta sección.',
    retried: attempt.value > 0,
    onRetry: () => {
      // Some browsers keep the failed download until the page loads again.
      if (attempt.value > 0 && navigator.onLine) return reloadPage()
      moved = true
      attempt.value += 1
    },
  })
const lazyPage = (loader: AsyncComponentLoader) =>
  defineAsyncComponent({ loader, errorComponent: PageError })

const ReportsPage = lazyPage(reportsLoader)

const sectionComponents = {
  dashboard: lazyPage(sectionLoaders.dashboard),
  transactions: lazyPage(sectionLoaders.transactions),
  budget: lazyPage(sectionLoaders.budget),
  wealth: lazyPage(sectionLoaders.wealth),
  investment: lazyPage(sectionLoaders.investment),
  goals: lazyPage(sectionLoaders.goals),
  settings: lazyPage(sectionLoaders.settings),
  data: lazyPage(sectionLoaders.data),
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
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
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
  void Promise.all([pageLoaded, shown, firstPageLoad.catch(() => undefined)]).then(schedulePrefetch)
})

const uiStore = useUiStore()
useUserTheme()
useYearTurn()
const stockEventsStore = useStockEventsStore()
uiStore.setActiveSection(props.activeSection)
uiStore.setPage(props.page)

const currentSection = computed(() => uiStore.ui.activeSection)
const activeSectionComponent = computed(() => sectionComponents[currentSection.value])
const isReportsPage = computed(() => uiStore.page === 'reports')
// Going to another page from a link of the one that leaves takes the focus away
// with it: it goes on from the new title. The menu's button keeps its own, so a
// screen reader is told where it is now. The page this load opened leaves both
// to the browser.
let moved = false
const arrivalNotice = ref('')
watch([currentSection, isReportsPage], () => {
  moved = true
})
function onPageMounted(): void {
  if (!moved) return
  const titleSaysIt = recoverFocus()
  arrivalNotice.value = titleSaysIt
    ? ''
    : pageTitle(isReportsPage.value ? 'reports' : currentSection.value)
}
// A section shows once the shell has the data (sync, or the demo's local copy),
// not before: mounted on the empty state it would draw its empty cards and
// then jump when the data arrives, its entrance spent on nothing. If nothing
// could be loaded, it never shows: it would read as an account with no data.
const financeReady = useFinanceReady()
const financialStateStore = useFinancialStateStore()
const loadFailed = computed(() => financialStateStore.status === 'error')
const canShow = computed(() => financeReady.value || loadFailed.value)
const retrying = ref(false)
async function retryData(): Promise<void> {
  // The button that had the focus leaves with the screen: it goes on to the title.
  moved = true
  retrying.value = true
  await retryLoad()
  retrying.value = false
}
</script>

<template>
  <div class="contents" data-finance-workspace>
    <NeonSetup />
    <NeonTour />
    <!-- «Mis reportes» reads nothing of the financial data: it does not wait for it. -->
    <ReportsPage v-if="isReportsPage" :key="attempt" @vue:mounted="onPageMounted" />
    <template v-else-if="!canShow" />
    <NeonLoadError
      v-else-if="loadFailed"
      message="No se han podido cargar tus datos. No se ha borrado nada."
      :busy="retrying"
      @retry="retryData"
    />
    <component
      :is="activeSectionComponent"
      v-else
      :key="`${currentSection}-${attempt}`"
      :is-active="true"
      @vue:mounted="onPageMounted"
    />
    <NeonReportLauncher />
    <p class="sr-only" aria-live="polite" data-arrival-notice>{{ arrivalNotice }}</p>
  </div>
</template>
