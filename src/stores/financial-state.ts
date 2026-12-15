import { defineStore } from 'pinia'
import { computed, shallowRef } from 'vue'

import {
  cashAccounts as deriveCashAccounts,
  investmentAccounts as deriveInvestmentAccounts,
  liabilityAccounts as deriveLiabilityAccounts,
} from '../lib/accounts'
import { DEFAULT_INVESTMENT_GROUPING } from '../lib/investment-grouping'
import { activeEntities } from '../lib/finance-core'
import { useToast } from '../composables/useToast'
import { newId } from '../lib/client/ids'
import type { State } from '../scripts/types'
import { clone } from '../scripts/utils'

type FinanceStoreStatus = 'idle' | 'loading' | 'saving' | 'error'

/**
 * The empty state the store holds before the session or the demo replaces it
 * on hydration (#606): no rows, the handful of starter categories a fresh
 * workspace offers, and the defaults every other field reads with.
 */
export function createEmptyState(year = new Date().getFullYear()): State {
  return {
    year,
    currency: 'EUR',
    onboardingPresented: false,
    onboardingDismissed: false,
    onboardingCompleted: false,
    onboardingStep: 0,
    tourDesktopSeen: false,
    tourMobileSeen: false,
    theme: null,
    dashboardLayout: null,
    investmentGrouping: DEFAULT_INVESTMENT_GROUPING,
    twrLiquidityAccountIds: [],
    accounts: [],
    // The starter categories mint their own identity like every other entity
    // (ADR 0001): a name-derived id would collide across workspaces on the
    // global categories PK, and nothing may recognise a row by its content.
    // A real workspace never publishes these placeholders — onboarding is
    // provisioned server-side and the demo has its own versioned bootstrap —
    // but if one ever travels, it travels under the id minted here.
    categories: [
      { id: newId(), kind: 'income', name: 'Nómina', sortOrder: 0 },
      { id: newId(), kind: 'income', name: 'Extra', sortOrder: 1 },
      { id: newId(), kind: 'expense', name: 'Comida', sortOrder: 0 },
      { id: newId(), kind: 'expense', name: 'Vivienda', sortOrder: 1 },
      {
        id: newId(),
        kind: 'saving',
        name: 'Fondo de emergencia',
        sortOrder: 0,
      },
      {
        id: newId(),
        kind: 'investment',
        name: 'Fondos Indexados',
        sortOrder: 0,
      },
    ],
    transactions: [],
    subscriptions: [],
    wealthSnapshots: [],
    budgetCells: [],
    goals: [],
    contributions: [],
    instruments: [],
    quotes: {},
    recurringRules: [],
    pendingMovements: [],
    stockEvents: {
      enabled: false,
      apiKey: '',
      tradesToCash: false,
      symbolMappings: [],
      cashMappings: [],
      cashSyncEntries: [],
    },
  }
}

function byDateThenId(
  left: { date: string; id: string },
  right: { date: string; id: string },
): number {
  return left.date.localeCompare(right.date) || left.id.localeCompare(right.id)
}

export const useFinancialStateStore = defineStore('financial-state', () => {
  // La sesión o el demo reemplazan este vacío al hidratar (#606).
  const state = shallowRef<State>(createEmptyState())
  const status = shallowRef<FinanceStoreStatus>('idle')
  const errorMessage = shallowRef<string | null>(null)

  const currency = computed(() => state.value.currency)
  const year = computed(() => state.value.year)
  /** Every account, by id and kind (#608); the by-kind lists below are derived from it. */
  const accounts = computed(() => state.value.accounts)
  const cashAccounts = computed(() => deriveCashAccounts(state.value.accounts))
  const investmentAccountsList = computed(() => deriveInvestmentAccounts(state.value.accounts))
  const liabilityAccounts = computed(() => deriveLiabilityAccounts(state.value.accounts))
  const transactions = computed(() => state.value.transactions)
  const subscriptions = computed(() => state.value.subscriptions)
  /** Every budget cell, of every year (#609); a year's plan is derived from it. */
  const budgetCells = computed(() => state.value.budgetCells)
  /** Every wealth snapshot, of every year (#610); a year's snapshots are derived from it. */
  const wealthSnapshots = computed(() => state.value.wealthSnapshots)
  const goals = computed(() => state.value.goals)
  /** Investment accounts offered for new movements: the archived ones stay out. */
  const activeInvestmentAccounts = computed(() => activeEntities(investmentAccountsList.value))
  const contributions = computed(() => state.value.contributions)
  const instruments = computed(() => state.value.instruments)
  const quotes = computed(() => state.value.quotes)
  const recurringRules = computed(() => state.value.recurringRules)
  const pendingMovements = computed(() => state.value.pendingMovements)

  /**
   * Installs a state built by the reading path (the projection, #605): it is
   * already the server's model, complete and typed, so nothing completes it
   * again here.
   */
  function replaceState(nextState: State): State {
    // Integration credentials live encrypted server-side and must never be
    // retained in the client financial snapshot.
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

  /**
   * The one door for mutating State: clone, mutate, renormalize the sorted
   * collections, install. Changing the active year moves nothing here
   * (#610): the snapshots of every year stay in the one collection, and the
   * year's reading is derived.
   */
  function commitState(mutator: (draft: State) => void): State {
    const draft = clone(state.value)
    mutator(draft)
    draft.transactions.sort(byDateThenId)
    draft.contributions.sort((a, b) =>
      byDateThenId(
        { date: a.portfolioDate || a.date, id: a.id },
        { date: b.portfolioDate || b.date, id: b.id },
      ),
    )
    return replaceState(draft)
  }

  /**
   * The acceptance half of a write: run the publish (already committed to
   * State by the caller) and surface its outcome once. A `false` — the
   * command never queued, typically an unresolved reference — toasts
   * `failureMessage` when given; a rejected publish is caught the same
   * way instead of escaping as an unhandled rejection. The local commit
   * always stays: this is the offline-first model, the queue retries.
   * Returns whether the command queued. Success toasts stay at call sites
   * (synchronous and optimistic where they already are).
   */
  async function acceptWrite(
    publish: () => Promise<boolean>,
    options?: { failureMessage?: string },
  ): Promise<boolean> {
    let saved: boolean
    try {
      saved = await publish()
    } catch {
      saved = false
    }
    if (!saved && options?.failureMessage) useToast().showToast(options.failureMessage)
    return saved
  }

  return {
    state,
    status,
    errorMessage,
    currency,
    year,
    accounts,
    cashAccounts,
    investmentAccounts: investmentAccountsList,
    liabilityAccounts,
    transactions,
    subscriptions,
    budgetCells,
    wealthSnapshots,
    goals,
    activeInvestmentAccounts,
    contributions,
    instruments,
    quotes,
    recurringRules,
    pendingMovements,
    replaceState,
    failLoad,
    commitState,
    acceptWrite,
  }
})
