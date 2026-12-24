import type { State } from '../../scripts/types'
import { isProviderGoverned } from '../transactions/provenance'

/**
 * Why an account or a category cannot be removed. The references are the ones
 * the server refuses on (`removeSql` and `removeCategorySql` in
 * `src/db/repositories/accounts.ts`), so the app says it before asking to
 * confirm. What the State does not carry — provider connections and the
 * categories of Stock Events mappings — is left to the server's rejection.
 */
export interface RemovalBlock {
  /** What uses it, and how many times. */
  uses: Array<{ label: string; count: number }>
  /** Some of it is kept forever, so taking the rest away would not be enough. */
  permanent: boolean
}

/** The movements, subscriptions, rules and occurrences that `uses` picks out. */
function movementBlock(
  state: State,
  uses: (item: {
    accountId: string
    destinationAccountId?: string
    categoryId: string | null
  }) => boolean,
): RemovalBlock {
  // Removing a rule takes its occurrences with it, except the confirmed ones.
  const ruleIds = new Set(state.recurringRules.map((rule) => rule.id))
  const occurrences = state.pendingMovements.filter(uses)
  return {
    uses: [
      { label: 'Movimientos', count: state.transactions.filter(uses).length },
      { label: 'Suscripciones', count: state.subscriptions.filter(uses).length },
      { label: 'Reglas recurrentes', count: state.recurringRules.filter(uses).length },
      { label: 'Ocurrencias de reglas', count: occurrences.length },
    ],
    permanent: occurrences.some((item) => !ruleIds.has(item.ruleId) || item.status === 'confirmed'),
  }
}

function block(...parts: RemovalBlock[]): RemovalBlock | null {
  const uses = parts.flatMap((part) => part.uses).filter(({ count }) => count > 0)
  return uses.length ? { uses, permanent: parts.some((part) => part.permanent) } : null
}

/** A use the user cannot take away. */
const kept = (label: string, count: number): RemovalBlock => ({
  uses: [{ label, count }],
  permanent: count > 0,
})

/** What keeps this account from being removed; null when nothing uses it. */
export function accountRemovalBlock(state: State, id: string): RemovalBlock | null {
  const inAccount = (item: { accountId: string; destinationAccountId?: string }) =>
    item.accountId === id || item.destinationAccountId === id
  const movements = movementBlock(state, inAccount)
  // An imported movement cannot change account.
  const imported = state.transactions.some((item) => isProviderGoverned(item) && inAccount(item))
  return block(
    { ...movements, permanent: movements.permanent || imported },
    kept(
      'Cierres de patrimonio',
      state.wealthSnapshots.filter((snapshot) => id in snapshot.balances).length,
    ),
    kept(
      'Aportaciones',
      state.contributions.filter((item) =>
        item.flowAllocations?.some((allocation) => allocation.accountId === id),
      ).length,
    ),
  )
}

/** What keeps this category from being removed; null when nothing uses it. */
export function categoryRemovalBlock(state: State, id: string): RemovalBlock | null {
  return block(
    movementBlock(state, (item) => item.categoryId === id),
    {
      uses: [
        {
          label: 'Objetivos de ahorro',
          count: state.goals.filter((goal) => goal.categoryId === id).length,
        },
      ],
      permanent: false,
    },
    kept('Meses de presupuesto', state.budgetCells.filter((cell) => cell.categoryId === id).length),
  )
}
