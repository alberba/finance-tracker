import { computed, toRefs, watch } from 'vue'

import { formatMonthName } from '../../../lib/format'
import { asMonth } from '../../../lib/month'
import { useBudgetStore } from '../../../stores/budget'
import { useNeonBudgetScreens } from './budget-screens'
import {
  allRows,
  buildPrepareGroups,
  defaultStart,
  freeFigures,
  hasAverage,
  hasSavedPlan,
  plansToSave,
  prepareTarget,
  repeatLabel,
  savedSummary,
  seedValue,
  split,
  startOptions,
  type PrepareRow,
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
  const screens = useNeonBudgetScreens()

  const view = computed(() => screens.view)
  const target = computed(() => prepareTarget(view.value))
  /** The year of the month to prepare: in December, the next one. */
  const targetView = computed(() =>
    target.value && target.value.year !== view.value.year
      ? screens.viewOf(target.value.year)
      : view.value,
  )
  /** The year of the month before the one in progress: in January, the one before. */
  const previousView = computed(() =>
    view.value.currentMonth === 1 ? screens.viewOf(view.value.year - 1) : view.value,
  )
  const groups = computed(() =>
    target.value
      ? buildPrepareGroups(view.value, target.value.month, targetView.value, previousView.value)
      : [],
  )
  const rows = computed(() => allRows(groups.value))
  const saved = computed(() => hasSavedPlan(groups.value))

  // The budget section unmounts when opening the subscriptions list.
  const { chosenStart, storedAtStart, edited, drafts, repeat, confirmation } = toRefs(
    screens.prepareDraft,
  )
  watch(target, (period) => screens.setPreparePeriod(period), { immediate: true })
  const start = computed<StartMode>(() => {
    const chosen = chosenStart.value
    return chosen && (chosen !== 'saved' || saved.value) ? chosen : defaultStart(groups.value)
  })
  // Coming back, what was stored meanwhile («El año», another device) is newer than the draft.
  for (const row of rows.value) {
    if (row.key in edited.value && row.stored !== storedAtStart.value[row.key]) {
      delete edited.value[row.key]
      delete drafts.value[row.key]
    }
  }
  /** What was stored after choosing the start (another device, «El año») wins over that start. */
  function untouchedValue(row: PrepareRow): number {
    const before = storedAtStart.value[row.key] ?? 0
    return row.stored === before ? seedValue(row, start.value) : row.stored
  }
  const values = computed(() =>
    Object.fromEntries(
      rows.value.map((row) => [row.key, edited.value[row.key] ?? untouchedValue(row)]),
    ),
  )
  const figure = computed(() => split(groups.value, values.value))
  const free = computed(() => freeFigures(figure.value.free))
  const currentMonth = computed(() => asMonth(view.value.currentMonth) ?? 1)
  const currentName = computed(() => formatMonthName(currentMonth.value))
  const targetName = computed(() =>
    target.value ? formatMonthName(target.value.month).toLowerCase() : '',
  )
  const options = computed(() =>
    startOptions(currentMonth.value, saved.value, hasAverage(groups.value)),
  )
  const repeatText = computed(() => (target.value ? repeatLabel(target.value.month) : null))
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
    storedAtStart.value = Object.fromEntries(rows.value.map((row) => [row.key, row.stored]))
    edited.value = {}
    drafts.value = {}
    confirmation.value = ''
  }

  function edit(key: string, value: number): void {
    edited.value = { ...edited.value, [key]: value }
    const stored = rows.value.find((row) => row.key === key)?.stored ?? 0
    storedAtStart.value = { ...storedAtStart.value, [key]: stored }
  }

  function setValue(key: string, value: number): void {
    edit(key, value)
    const next = { ...drafts.value }
    delete next[key]
    drafts.value = next
    confirmation.value = ''
  }

  function onInput(key: string, event: Event): void {
    typeValue(key, (event.target as HTMLInputElement).value)
  }

  function typeValue(key: string, raw: string): void {
    drafts.value = { ...drafts.value, [key]: raw }
    const value = parseDraft(raw)
    if (value !== null) edit(key, value)
    confirmation.value = ''
  }

  function onBlur(key: string): void {
    const next = { ...drafts.value }
    delete next[key]
    drafts.value = next
  }

  async function save(): Promise<void> {
    if (!target.value) return
    const { year, month } = target.value
    const withRepeat = repeat.value && month < 12
    const saved = await budgetStore.saveBudgetPlans(
      plansToSave(targetView.value, groups.value, values.value, month, withRepeat),
      year,
      // What another device already put in the new year stays, as when copying the plan.
      { onlyIfMissing: year !== view.value.year },
    )
    if (!saved) return
    screens.clearPrepareDraft()
    repeat.value = withRepeat
    const summary = savedSummary(month, withRepeat)
    confirmation.value = `${summary}.`
    screens.prepared = { month, summary }
  }

  return {
    target,
    groups,
    start,
    drafts,
    repeat,
    confirmation,
    values,
    figure,
    free,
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
    typeValue,
    onBlur,
    save,
  }
}
