<script setup lang="ts">
import type { ScreenDiagnostic } from '../../../domain/reports/diagnostic'
import { useScreenDiagnostic } from '../../reports/use-report-diagnostic'
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useTemplateRef, watch } from 'vue'

import { useMediaQuery } from '../../../composables/useMediaQuery'
import { useMovementDetailRequest } from '../../../composables/useMovementDetailRequest'
import { useMovementSetRequest, type MovementSet } from '../../../composables/useMovementSetRequest'
import { useToday } from '../../../composables/useToday'
import {
  accountingYear,
  buildMonthGroups,
  foldMonthGroups,
  hasTypeRestriction,
} from '../../../domain/transactions/registry'
import { moveFocus, recoverFocus } from '../../../lib/client/focus'
import { plannedAmount } from '../../../lib/budget-cells'
import { categoryNameOf } from '../../../lib/categories'
import { formatMonthYear } from '../../../lib/format'
import { atMonth, type Month } from '../../../lib/month'
import type { Transaction } from '../../../scripts/types'
import { todayISO } from '../../../scripts/utils'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useMovementsStore } from '../../../stores/movements'
import { useUiStore } from '../../../stores/ui'
import NeonButton from '../../ui/NeonButton.vue'
import NeonEmptyState from '../../ui/NeonEmptyState.vue'
import NeonUndoToast from '../../ui/NeonUndoToast.vue'
import { FRAME_QUERY } from '../../ui/sheet-drag'
import NeonBulkBar from './NeonBulkBar.vue'
import NeonLedger from './NeonLedger.vue'
import NeonMovementDetail from './NeonMovementDetail.vue'
import NeonRegistryAside from './NeonRegistryAside.vue'
import NeonRegistryFilters from './NeonRegistryFilters.vue'
import NeonRegistryMobileFilters from './NeonRegistryMobileFilters.vue'
import NeonRegistryMonthLine from './NeonRegistryMonthLine.vue'
import { swapView } from '../../ui/view-swap'
import { useMovementUndo } from './use-movement-undo'
import NeonReportPanel from './NeonReportPanel.vue'
import {
  buildLedgerMonths,
  categoryBreakdown,
  chosenType,
  emptyLedgerText,
  filterSummary,
  firstRows,
  hasExtraFilters,
  LEDGER_BATCH,
  ledgerMonthKey,
  monthCells,
  monthLineCount,
  moreRowsLabel,
  movementDetail,
  narrowMonthGroups,
  NO_EXTRA_FILTERS,
  olderMonthsLabel,
  rowsBeforeMonth,
  shownIds,
  type ExtraFilters,
} from './registry-view-model'

// «Registro» of Movimientos: search and filters, the year's ledger
// from the aside's month to the newest (older months fold away, as the domain
// rule says, and every match shows while filtering), the month's summary in
// the aside, the detail of a movement in the shared panel and the undo notice
// after deleting one. «Seleccionar» turns the rows into checkboxes for the
// bulk bar; «Exportar» opens the period report of what the filters leave.
//
// On the mobile frame (DESIGN.md, «Movimientos en móvil») the aside gives way
// to the month line, first, as the page's summary, with the twelve months and
// «Exportar» in its sheet; the filters go to one sheet opened from the top bar
// (`barActions`: the registry is the page in sight), with the ones on as chips
// under the month line, and the ledger runs edge to edge, without cards.
withDefaults(defineProps<{ staggerRows: boolean; barActions?: boolean }>(), {
  barActions: false,
})

const movementsStore = useMovementsStore()
const financialStateStore = useFinancialStateStore()
const ui = useUiStore().ui

const extra = ref<ExtraFilters>({ ...NO_EXTRA_FILTERS })
const showOlder = ref(false)
const currency = computed(() => financialStateStore.currency || 'EUR')
const root = useTemplateRef('root')
const results = useTemplateRef('results')
const hasFiltered = ref(false)

// Whether a filter changed since the page opened: the first rows' entrance
// only plays once.
watch(
  [
    () => ui.txFilters.types.join(),
    () => ui.txFilters.accountIds.join(),
    () => extra.value.categoryId,
    () => extra.value.date,
  ],
  () => {
    hasFiltered.value = true
  },
)

// A different year or start month folds the older months again.
watch(
  () => [ui.txYear, ui.txFilterMonth],
  () => {
    showOlder.value = false
  },
)

const groups = computed(() => narrowMonthGroups(movementsStore.monthGroups, extra.value))
const filtering = computed(() => {
  const filters = ui.txFilters
  return Boolean(
    filters.search.trim() ||
    hasTypeRestriction(filters.types) ||
    filters.accountIds.length ||
    hasExtraFilters(extra.value),
  )
})
const fold = computed(() =>
  foldMonthGroups(groups.value, ui.txFilterMonth, filtering.value || showOlder.value),
)
useScreenDiagnostic('transactions', () => {
  if (ui.txTab !== 'registry') return { subview: 'subscriptions', checks: ['insufficient'] }
  const options: NonNullable<ScreenDiagnostic['options']> = []
  const checks: ScreenDiagnostic['checks'] = []
  if (ui.txFilters.search.trim()) options.push('search')
  if (hasTypeRestriction(ui.txFilters.types)) options.push('type')
  if (ui.txFilters.accountIds.length) options.push('account')
  if (extra.value.categoryId !== undefined) options.push('category')
  if (extra.value.date) options.push('date')
  if (showOlder.value) options.push('older')
  const count = (all: typeof groups.value) =>
    all.reduce((total, group) => total + group.rows.length, 0)
  if (filtering.value) {
    const unfiltered = buildMonthGroups(
      financialStateStore.transactions,
      ui.txYear,
      {
        search: '',
        types: [],
        accountIds: [],
      },
      ui.txSort,
      (tx) => categoryNameOf(financialStateStore.state.categories, tx.categoryId),
    )
    checks.push(count(unfiltered) > count(groups.value) ? 'filters-reduce' : 'filters-active')
  } else {
    checks.push('filters-none')
  }
  if (fold.value.hidden.length > 0) checks.push('registry-folded')
  if (!months.value.length) checks.push('registry-empty', 'insufficient')
  return { subview: 'registry', year: ui.txYear, month: ui.txFilterMonth, options, checks }
})

const day = useToday()
const today = computed(() => todayISO(day.value))
// A search, an exact day and the movements asked for alone show whatever their year; the summary
// stays in its own.
const anyYear = computed(() =>
  Boolean(ui.txFilters.search.trim() || extra.value.date || extra.value.only),
)
const ledgerYears = computed(() => {
  if (!anyYear.value) return [{ year: ui.txYear, groups: fold.value.shown }]
  return movementsStore.years.map((year) => ({
    year,
    groups: narrowMonthGroups(
      buildMonthGroups(financialStateStore.transactions, year, ui.txFilters, ui.txSort, (tx) =>
        categoryNameOf(financialStateStore.state.categories, tx.categoryId),
      ),
      extra.value,
    ),
  }))
})
const months = computed(() =>
  ledgerYears.value.flatMap(({ year, groups: shownGroups }) =>
    buildLedgerMonths(shownGroups, {
      year,
      today: today.value,
      currency: currency.value,
      categories: financialStateStore.state.categories,
      accountName: accountName,
    }),
  ),
)

// A long ledger comes in batches. It reaches the start of the month picked,
// which the phone scrolls to; a filter starts again from the top.
const batches = ref(1)
const desktopFrame = useMediaQuery(FRAME_QUERY)
const reachesMonth = ref(true)
const rowLimit = computed(() => {
  const start = reachesMonth.value
    ? rowsBeforeMonth(months.value, ledgerMonthKey(ui.txYear, ui.txFilterMonth))
    : 0
  return start + batches.value * LEDGER_BATCH
})
const visibleMonths = computed(() => firstRows(months.value, rowLimit.value))
const moreLabel = computed(() => moreRowsLabel(shown.value.length, rowLimit.value))

watch(
  [() => ui.txFilters, extra],
  () => {
    batches.value = 1
    reachesMonth.value = !filtering.value
  },
  { deep: true },
)
watch(
  () => [ui.txYear, ui.txFilterMonth],
  () => {
    batches.value = 1
    // Only the phone scrolls to the month picked; on desktop the filtered list stays where it is.
    reachesMonth.value = !filtering.value || !desktopFrame.value
  },
)

function showMore(): void {
  batches.value += 1
  hasFiltered.value = true
}

function revealOlder(): void {
  showOlder.value = true
  batches.value += 1
}
const olderLabel = computed(() => olderMonthsLabel(fold.value.hidden))

const monthRows = computed(
  () => groups.value.find((group) => group.month === ui.txFilterMonth)?.rows ?? [],
)
const summary = computed(() => filterSummary(monthRows.value, ui.txFilters.types, currency.value))
// The split ignores the category filter, so the picked category stays among
// the others in the summary.
const breakdownRows = computed(
  () =>
    narrowMonthGroups(movementsStore.monthGroups, { ...extra.value, categoryId: undefined }).find(
      (group) => group.month === ui.txFilterMonth,
    )?.rows ?? [],
)
const breakdown = computed(() =>
  categoryBreakdown(
    breakdownRows.value,
    ui.txFilters.types,
    currency.value,
    financialStateStore.state.categories,
  ),
)

function pickCategory(categoryId: string | null | undefined): void {
  swapView(() => {
    extra.value = { ...extra.value, categoryId }
  })
}
const monthTitle = computed(() => formatMonthYear(ui.txFilterMonth, ui.txYear))

// --- The phone's month line ---------------------------------------------------

const monthLine = computed(() => ({
  count: monthLineCount(monthRows.value, ui.txFilters.types),
  cells: monthCells(groups.value, ui.txYear, today.value, ui.txFilters.types, currency.value),
  previousYear: Math.max(...movementsStore.years.filter((year) => year < ui.txYear)),
  nextYear: Math.min(...movementsStore.years.filter((year) => year > ui.txYear)),
}))
// The month line already names the month the ledger starts with.
const untitledMonth = computed(() => {
  const key = ledgerMonthKey(ui.txYear, ui.txFilterMonth)
  return months.value[0]?.key === key ? key : undefined
})

function stepYear(delta: -1 | 1): void {
  movementsStore.setYear(delta < 0 ? monthLine.value.previousYear : monthLine.value.nextYear)
}

// The ledger runs from the newest month down to the one picked: it scrolls to
// that month, or to the top when it is the first.
function pickMonth(month: Month): void {
  movementsStore.setMonth(month)
  reachesMonth.value = true
  void nextTick(() => {
    const key = ledgerMonthKey(ui.txYear, month)
    if (months.value[0]?.key === key) window.scrollTo({ top: 0 })
    else document.getElementById(`tx-month-${key}`)?.closest('section')?.scrollIntoView()
  })
}

function accountName(id: string): string {
  const asset = financialStateStore.investmentAccounts.find((candidate) => candidate.id === id)
  return asset?.name ?? movementsStore.getAccountName(id)
}

async function clearFilters(): Promise<void> {
  await swapView(() => {
    ui.txFilters.search = ''
    ui.txFilters.types = []
    ui.txFilters.accountIds = []
    extra.value = { ...NO_EXTRA_FILTERS }
  })
  // The button pressed leaves with the filters. The phone has no search here: its title takes it.
  recoverFocus(root.value?.querySelector<HTMLElement>('input[type="search"]'))
}

// --- Detail ---------------------------------------------------------------

// A copy, so the panel still reads the movement while it slides out after a
// delete took it from the list.
const detailMovement = shallowRef<Transaction | null>(null)
const detailOpen = ref(false)
const openId = computed(() => (detailOpen.value ? (detailMovement.value?.id ?? null) : null))

// The comparison is against this year's budget: only what counts in this year compares with it.
function plannedFor(tx: Transaction, year: number): number {
  if (year !== Number(today.value.slice(0, 4))) return 0
  if (!tx.categoryId) return 0
  return plannedAmount(financialStateStore.budgetCells, tx.categoryId, year, tx.month)
}

const detail = computed(() =>
  detailMovement.value
    ? movementDetail(detailMovement.value, financialStateStore.transactions, {
        currency: currency.value,
        categories: financialStateStore.state.categories,
        accountName,
        plannedFor,
        today: day.value,
      })
    : null,
)

function openDetail(id: string): void {
  const movement = financialStateStore.transactions.find((tx) => tx.id === id)
  if (!movement) return
  detailMovement.value = { ...movement }
  detailOpen.value = true
}

// A movement asked for from elsewhere (a row of the home) opens on arrival.
const detailRequest = useMovementDetailRequest()
watch(
  detailRequest.requested,
  (id) => {
    if (id) openDetail(detailRequest.take()!)
  },
  { immediate: true },
)

// A few movements asked for from elsewhere (what an account lacks to close) show
// alone, whatever their year; the summary starts at the latest one.
function showOnly(set: MovementSet): void {
  const latest = financialStateStore.transactions
    .filter((tx) => set.ids.includes(tx.id))
    .toSorted((a, b) => a.date.localeCompare(b.date))
    .at(-1)
  ui.txTab = 'registry'
  Object.assign(ui.txFilters, { search: '', types: [], accountIds: [] })
  extra.value = { ...NO_EXTRA_FILTERS, only: set }
  if (!latest) return
  movementsStore.setYear(accountingYear(latest) ?? ui.txYear)
  movementsStore.setMonth(latest.month)
}
const setRequest = useMovementSetRequest()
watch(
  setRequest.requested,
  (set) => {
    if (set) showOnly(setRequest.take()!)
  },
  { immediate: true },
)

// After an edit the panel shows the saved data.
watch(
  () => financialStateStore.transactions,
  (transactions) => {
    const current = detailMovement.value
    if (!current || !detailOpen.value) return
    const saved = transactions.find((tx) => tx.id === current.id)
    if (saved) detailMovement.value = { ...saved }
  },
)

// --- Delete and undo --------------------------------------------------------

const { undoOpen, undoMessage, offerUndo, undo } = useMovementUndo()

/** The row that takes the place of the ones about to go: the next one or, at the end, the one before. */
function rowAfter(ids: readonly string[]): string | undefined {
  const last = shown.value.findLastIndex((id) => ids.includes(id))
  if (last < 0) return undefined
  const stays = (id: string) => !ids.includes(id)
  return shown.value.slice(last).find(stays) ?? shown.value.slice(0, last).findLast(stays)
}

function focusRow(id: string | undefined): void {
  moveFocus(
    id ? results.value?.querySelector<HTMLElement>(`[data-tx-id="${CSS.escape(id)}"]`) : null,
  )
}

// The panel gives the focus back to the row that opened it, which is folding away.
let focusNext: (() => void) | null = null
function onDetailClosed(): void {
  focusNext?.()
  focusNext = null
}

async function remove(movement: Transaction): Promise<void> {
  const next = rowAfter([movement.id])
  if (!(await movementsStore.deleteTransaction(movement.id, { notify: false }))) return
  // Another movement may be on the panel by now.
  if (detailOpen.value && detailMovement.value?.id === movement.id) {
    focusNext = () => focusRow(next)
    detailOpen.value = false
  }
  const name =
    movement.description ||
    categoryNameOf(financialStateStore.state.categories, movement.categoryId)
  offerUndo(movement, name)
}

async function restore(): Promise<void> {
  const id = await undo()
  // The notice leaves with its button: the focus goes to the row that is back.
  if (id) void nextTick(() => focusRow(id))
}

// --- Selection and bulk actions ----------------------------------------------

// The store drops the selection when the year or a shared filter changes; the
// day and amount filters are this design's, so they drop it here. Either way
// a bulk action never reaches a row that does not match. It does reach the
// matches behind «Ver más»: the bar counts them all.
const selecting = ref(false)
const shown = computed(() => shownIds(months.value))
const allShownSelected = computed(
  () => shown.value.length > 0 && shown.value.every((id) => ui.txSelectedIds.includes(id)),
)

watch(extra, () => movementsStore.clearSelection())

// Pressing a row's icon selects it and enters the selection; it ends with the
// bulk bar's close button or when the last row is unselected.
function selectRow(id: string): void {
  // The undo notice would cover the bulk bar.
  undoOpen.value = false
  detailOpen.value = false
  movementsStore.setSelected(id, true)
  selecting.value = true
}

watch(
  () => ui.txSelectedIds.length,
  (count) => {
    if (count === 0) selecting.value = false
  },
)

function stopSelecting(): void {
  const [first] = ui.txSelectedIds
  movementsStore.clearSelection()
  selecting.value = false
  void nextTick(() => focusRow(first))
}

async function removeSelected(): Promise<void> {
  const next = rowAfter(ui.txSelectedIds)
  if (!(await movementsStore.deleteSelected())) {
    selecting.value = ui.txSelectedIds.length > 0
    return
  }
  void nextTick(() => focusRow(next))
}

function selectAllShown(): void {
  ui.txSelectedIds = [...shown.value]
}

onBeforeUnmount(() => movementsStore.clearSelection())

const reportOpen = ref(false)
</script>

<template>
  <div
    ref="root"
    class="registry @container/registry grid min-w-0"
    :class="desktopFrame ? 'gap-card' : 'gap-group'"
  >
    <template v-if="!desktopFrame">
      <NeonRegistryMonthLine
        :month-title="monthTitle"
        :count="monthLine.count"
        :total="summary.total"
        :is-net="!chosenType(ui.txFilters.types)"
        :year="ui.txYear"
        :months="monthLine.cells"
        :selected="ui.txFilterMonth"
        :has-previous-year="Number.isFinite(monthLine.previousYear)"
        :has-next-year="Number.isFinite(monthLine.nextYear)"
        @pick="pickMonth"
        @year="stepYear"
        @export="reportOpen = true"
      />
      <NeonRegistryMobileFilters
        v-model:extra="extra"
        :in-bar="barActions"
        :shown-count="shown.length"
        @clear="clearFilters"
      />
    </template>
    <NeonRegistryFilters v-else v-model:extra="extra" @clear="clearFilters">
      <template #actions>
        <NeonButton @click="reportOpen = true">Exportar</NeonButton>
      </template>
    </NeonRegistryFilters>
    <!-- Keep the sticky summary in place when the ledger is short. -->
    <div class="registry-body gap-card grid min-h-(--ui-dvh) min-w-0 content-start items-start">
      <div class="gap-group grid min-w-0">
        <div ref="results" class="registry-results min-w-0">
          <NeonLedger
            v-if="months.length"
            :months="visibleMonths"
            :untitled-month="desktopFrame ? undefined : untitledMonth"
            :summed-month="desktopFrame ? ledgerMonthKey(ui.txYear, ui.txFilterMonth) : undefined"
            :flat="!desktopFrame"
            :more-label="moreLabel"
            :older-label="olderLabel"
            :open-id="openId"
            :selecting="selecting"
            :selected-ids="ui.txSelectedIds"
            :stagger-rows="staggerRows && !hasFiltered"
            @open="openDetail"
            @toggle="movementsStore.setSelected($event, !ui.txSelectedIds.includes($event))"
            @select="selectRow"
            @show-more="showMore"
            @show-older="revealOlder"
          />
          <NeonEmptyState v-else role="status">
            {{ emptyLedgerText(anyYear ? null : ui.txYear, movementsStore.yearCount) }}
            <template v-if="filtering" #action>
              <NeonButton @click="clearFilters">Limpiar filtros</NeonButton>
            </template>
          </NeonEmptyState>
        </div>
        <NeonBulkBar
          v-if="selecting"
          :all-shown-selected="allShownSelected"
          @select-all="selectAllShown"
          @remove="removeSelected"
          @done="stopSelecting"
        />
      </div>
      <NeonRegistryAside
        v-if="desktopFrame"
        class="registry-aside"
        :month-title="monthTitle"
        :is-latest-month="movementsStore.isLatestMonth"
        :summary="summary"
        :breakdown="breakdown"
        :category-id="extra.categoryId"
        @step="movementsStore.stepMonth"
        @pick="pickCategory"
      />
    </div>
    <NeonMovementDetail
      v-model:open="detailOpen"
      :movement="detailMovement"
      :detail="detail"
      @delete="remove"
      @closed="onDetailClosed"
    />
    <NeonReportPanel v-model:open="reportOpen" :extra="extra" />
    <NeonUndoToast v-model:open="undoOpen" :message="undoMessage" @undo="restore" />
  </div>
</template>

<style scoped>
/* Two columns (content and a 400px aside) when the section is wide enough;
   one below, with the aside first so the month and its figure lead. */
.registry-aside {
  order: -1;
}

/* The ledger is the one part of a filter's list swap that crossfades
   (ui/view-swap.ts; the snapshots are in neon.css). */
.registry-results {
  /* eslint-disable-next-line css/use-baseline -- Chrome 111, Safari 18, Firefox 144; without it the list changes at once. */
  view-transition-name: tx-ledger;
}

@container registry (min-width: 1040px) {
  .registry-body {
    grid-template-columns: minmax(0, 1fr) 400px;
    align-content: stretch;
  }

  .registry-aside {
    order: 0;
    position: sticky;
    inset-block-start: 24px;
  }
}
</style>
