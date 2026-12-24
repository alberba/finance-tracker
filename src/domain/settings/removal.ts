import type { State } from '../../scripts/types'
import { isProviderGoverned } from '../transactions/provenance'

/**
 * Why an account or a category cannot be removed. The references are the ones
 * the server refuses on (`removeSql` and `removeCategorySql` in
 * `src/db/repositories/accounts.ts`), so the app says it before asking to
 * confirm. What the State does not carry — provider connections and the
 * categories of Stock Events mappings — is left to the server's rejection.
 */
interface Use {
  /** What uses it, in words: «2 movimientos». */
  label: string
  /** Set when the user cannot take this data away, so it can never be removed. */
  permanent?: string
}

const list = new Intl.ListFormat('es', { type: 'conjunction' })

function counted(count: number, one: string, many: string, permanent?: string): Use[] {
  return count > 0 ? [{ label: `${count} ${count === 1 ? one : many}`, permanent }] : []
}

/** The movements, subscriptions, rules and occurrences that `uses` picks out. */
function movementUses(
  state: Pick<State, 'transactions' | 'subscriptions' | 'recurringRules' | 'pendingMovements'>,
  uses: (item: {
    accountId: string
    destinationAccountId?: string
    categoryId: string | null
  }) => boolean,
): Use[] {
  // Removing a rule takes its occurrences with it, except the confirmed ones.
  const ruleIds = new Set(state.recurringRules.map((rule) => rule.id))
  const occurrences = state.pendingMovements.filter(uses)
  const removable = occurrences.filter(
    (item) => ruleIds.has(item.ruleId) && item.status !== 'confirmed',
  ).length
  return [
    ...counted(state.transactions.filter(uses).length, 'movimiento', 'movimientos'),
    ...counted(state.subscriptions.filter(uses).length, 'suscripción', 'suscripciones'),
    ...counted(state.recurringRules.filter(uses).length, 'regla recurrente', 'reglas recurrentes'),
    ...counted(removable, 'ocurrencia de una regla', 'ocurrencias de reglas'),
    ...counted(
      occurrences.length - removable,
      'ocurrencia del historial de reglas',
      'ocurrencias del historial de reglas',
      'El historial de las reglas recurrentes se conserva',
    ),
  ]
}

function reason(name: string, uses: readonly Use[], advice: string): string | null {
  if (!uses.length) return null
  const permanent = uses.find((use) => use.permanent)?.permanent
  return `«${name}» está en uso en ${list.format(uses.map((use) => use.label))}. ${
    permanent
      ? `${permanent}, así que no se puede eliminar. Sí puedes cambiarle el nombre.`
      : advice
  }`
}

/** Why this account cannot be removed and what to do about it; null when nothing uses it. */
export function accountRemovalBlock(state: State, id: string): string | null {
  const account = state.accounts.find((item) => item.id === id)
  if (!account) return null
  const inAccount = (item: { accountId: string; destinationAccountId?: string }) =>
    item.accountId === id || item.destinationAccountId === id
  const uses = [
    ...movementUses(
      { ...state, transactions: state.transactions.filter((item) => !isProviderGoverned(item)) },
      inAccount,
    ),
    ...counted(
      state.transactions.filter((item) => isProviderGoverned(item) && inAccount(item)).length,
      'movimiento importado',
      'movimientos importados',
      'Los movimientos importados no cambian de cuenta',
    ),
    ...counted(
      state.wealthSnapshots.filter((snapshot) => id in snapshot.balances).length,
      'cierre de patrimonio',
      'cierres de patrimonio',
      'Los cierres de patrimonio se conservan',
    ),
    ...counted(
      state.contributions.filter((item) =>
        item.flowAllocations?.some((allocation) => allocation.accountId === id),
      ).length,
      'aportación',
      'aportaciones',
      'Las aportaciones se conservan',
    ),
  ]
  return reason(account.name, uses, 'Cámbialo todo de cuenta o elimínalo antes.')
}

/** Why this category cannot be removed and what to do about it; null when nothing uses it. */
export function categoryRemovalBlock(state: State, id: string): string | null {
  const category = state.categories.find((item) => item.id === id)
  if (!category) return null
  const uses = [
    ...movementUses(state, (item) => item.categoryId === id),
    ...state.goals
      .filter((goal) => goal.categoryId === id)
      .map((goal) => ({ label: `el objetivo de ahorro «${goal.name}»` })),
    ...(state.budgetCells.some((cell) => cell.categoryId === id)
      ? [{ label: 'el presupuesto', permanent: 'El presupuesto conserva sus categorías' }]
      : []),
  ]
  return reason(category.name, uses, 'Cámbialo todo de categoría o elimínalo antes.')
}
