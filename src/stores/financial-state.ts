import { defineStore } from 'pinia'
import { computed, shallowRef } from 'vue'

import { activeEntities } from '../lib/finance-core'
import { BASE_SEED, EMPTY_STATE_SEED, normalizeState } from '../scripts/state'
import type { State } from '../scripts/types'
import { isDemoMode } from '../scripts/demo-mode'
import { clone } from '../scripts/utils'

type FinanceStoreStatus = 'idle' | 'loading' | 'saving' | 'error'

export const useFinancialStateStore = defineStore('financial-state', () => {
  const state = shallowRef<State>(
    normalizeState(clone(isDemoMode() ? BASE_SEED : EMPTY_STATE_SEED)),
  )
  const status = shallowRef<FinanceStoreStatus>('idle')
  const errorMessage = shallowRef<string | null>(null)

  const currency = computed(() => state.value.currency)
  const year = computed(() => state.value.year)
  const accounts = computed(() => state.value.accounts)
  const transactions = computed(() => state.value.transactions)
  const subscriptions = computed(() => state.value.subscriptions)
  const budget = computed(() => state.value.budget)
  const goals = computed(() => state.value.goals)
  const investmentAssets = computed(() => state.value.investmentAssets)
  /** Investment accounts offered for new movements: the archived ones stay out. */
  const activeInvestmentAssets = computed(() => activeEntities(state.value.investmentAssets))
  const contributions = computed(() => state.value.contributions)
  const instruments = computed(() => state.value.instruments)
  const quotes = computed(() => state.value.quotes)
  const recurringRules = computed(() => state.value.recurringRules)
  const pendingMovements = computed(() => state.value.pendingMovements)

  function replaceState(nextState: unknown): State {
    return replaceNormalizedState(normalizeState(nextState))
  }

  /**
   * Installs a state that is already normalized (the sync reading path
   * normalizes once, inside the projection) without paying for a second
   * pass over data this same code just built (#605).
   */
  function replaceNormalizedState(nextState: State): State {
    // Integration credentials live encrypted server-side and must never be
    // retained in the client financial snapshot or its legacy persistence.
    nextState.stockEvents.apiKey = ''
    state.value = nextState
    errorMessage.value = null
    status.value = 'idle'
    return state.value
  }

  function failLoad(message: string): void {
    status.value = 'error'
    errorMessage.value = message
  }

  function patchState(mutator: (draft: State) => void): State {
    const draft = clone(state.value)
    const previousYear = draft.year
    mutator(draft)
    if (draft.year !== previousYear) {
      if (draft.historicalSnapshots) {
        if (Object.keys(draft.snapshots).length)
          draft.historicalSnapshots[previousYear] = draft.snapshots
        draft.snapshots = draft.historicalSnapshots[draft.year] ?? {}
        delete draft.historicalSnapshots[draft.year]
      }
      if (draft.historicalBudget) {
        draft.historicalBudget[previousYear] = draft.budget
        draft.budget = draft.historicalBudget[draft.year] ?? {
          income: {},
          expense: {},
          saving: {},
          investment: {},
        }
        delete draft.historicalBudget[draft.year]
      }
    }
    return replaceState(draft)
  }

  function commitState(mutator: (draft: State) => void): State {
    return patchState(mutator)
  }

  return {
    state,
    status,
    errorMessage,
    currency,
    year,
    accounts,
    transactions,
    subscriptions,
    budget,
    goals,
    investmentAssets,
    activeInvestmentAssets,
    contributions,
    instruments,
    quotes,
    recurringRules,
    pendingMovements,
    replaceState,
    replaceNormalizedState,
    failLoad,
    patchState,
    commitState,
  }
})
