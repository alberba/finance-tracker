import { computed, toRefs, watch } from 'vue'

import { buildBudgetViewModel } from '../../../domain/budget/view-model'
import { formatMonthName } from '../../../lib/format'
import { asMonth } from '../../../lib/month'
import { useBudgetStore } from '../../../stores/budget'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useNeonBudgetScreens } from './budget-screens'
import {
  allRows,
  buildPrepareGroups,
  cellsToWrite,
  defaultStart,
  freeFigures,
  hasSavedPlan,
  prepareTarget,
  repeatLabel,
  savedSummary,
  seedValue,
  split,
  startOptions,
  type StartMode,
} from './prepare-view-model'
import { parseDraft } from './year-view-model'

/**
 * The state of «Hacer el presupuesto»: the plan of next month, the value of
 * each category, where it started from and what saving writes. The desktop
 * screen and the mobile one both read it.
 */
export function usePrepareSession() {
  const budgetStore = useBudgetStore()
  const financialStateStore = useFinancialStateStore()
  const screens = useNeonBudgetScreens()

  // The month on screen stays as it was opened, even if the day changes meanwhile.
  const openedOn = new Date()
  const view = computed(() => buildBudgetViewModel(financialStateStore.state, openedOn))
  const target = computed(() => prepareTarget(view.value))
  const groups = computed(() => (target.value ? buildPrepareGroups(view.value, target.value) : []))
  const rows = computed(() => allRows(groups.value))
  const saved = computed(() => hasSavedPlan(groups.value))

  // The budget section unmounts when opening the subscriptions list.
  const { chosenStart, edited, drafts, repeat, confirmation } = toRefs(screens.prepareDraft)
  watch([() => view.value.year, target], ([year, month]) => screens.setPreparePeriod(year, month), {
    immediate: true,
  })
  const start = computed<StartMode>(() => {
    const chosen = chosenStart.value
    return chosen && (chosen !== 'saved' || saved.value) ? chosen : defaultStart(groups.value)
  })
  const values = computed(() =>
    Object.fromEntries(
      rows.value.map((row) => [row.key, edited.value[row.key] ?? seedValue(row, start.value)]),
    ),
  )
  const figure = computed(() => split(groups.value, values.value))
  const free = computed(() => freeFigures(figure.value.free))
  const currentMonth = computed(() => asMonth(view.value.currentMonth) ?? 1)
  const currentName = computed(() => formatMonthName(currentMonth.value))
  const targetName = computed(() =>
    target.value ? formatMonthName(target.value).toLowerCase() : '',
  )
  const options = computed(() => startOptions(currentMonth.value, saved.value))
  const repeatText = computed(() => (target.value ? repeatLabel(target.value) : null))
  const spendLegend = computed(() =>
    figure.value.groups.flatMap((g) => {
      const def = groups.value.find((x) => x.type === g.type)
      return def && !def.income ? [{ def, g }] : []
    }),
  )
  const segments = computed(() =>
    spendLegend.value
      .filter(({ g }) => g.total > 0)
      .map(({ def, g }) => ({ key: g.type, weight: g.total, swatch: def.swatch })),
  )
  const freeWeight = computed(() => Math.max(figure.value.free, 0))

  function groupTotal(type: string) {
    return figure.value.groups.find((g) => g.type === type)
  }

  function pickStart(mode: StartMode): void {
    chosenStart.value = mode
    edited.value = {}
    drafts.value = {}
    confirmation.value = ''
  }

  function setValue(key: string, value: number): void {
    edited.value = { ...edited.value, [key]: value }
    const next = { ...drafts.value }
    delete next[key]
    drafts.value = next
    confirmation.value = ''
  }

  function onInput(key: string, event: Event): void {
    const raw = (event.target as HTMLInputElement).value
    drafts.value = { ...drafts.value, [key]: raw }
    const value = parseDraft(raw)
    if (value !== null) edited.value = { ...edited.value, [key]: value }
    confirmation.value = ''
  }

  function onBlur(key: string): void {
    const next = { ...drafts.value }
    delete next[key]
    drafts.value = next
  }

  function save(): void {
    const month = target.value
    if (!month) return
    const withRepeat = repeat.value && month < 12
    for (const write of cellsToWrite(view.value, groups.value, values.value, month, withRepeat)) {
      budgetStore.updateBudgetValue(write.categoryId, view.value.year, write.month, write.value)
    }
    const summary = savedSummary(month, withRepeat)
    confirmation.value = `${summary}.`
    screens.prepared = { month, summary }
  }

  return {
    view,
    target,
    groups,
    rows,
    saved,
    start,
    edited,
    drafts,
    repeat,
    confirmation,
    values,
    figure,
    free,
    currentMonth,
    currentName,
    targetName,
    options,
    repeatText,
    spendLegend,
    segments,
    freeWeight,
    groupTotal,
    pickStart,
    setValue,
    onInput,
    onBlur,
    save,
  }
}
