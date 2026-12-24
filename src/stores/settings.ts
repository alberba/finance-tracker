import { observeReportOutcome } from '../lib/client/report-observations'
import { defineStore } from 'pinia'
import { computed } from 'vue'

import { buildSettingsViewModel } from '../domain/settings/view-model'
import { isTrade, isTransfer, MOVEMENT_TYPES } from '../domain/transactions/movement-types'
import { useToast } from '../composables/useToast'
import { newId } from '../lib/client/ids'
import {
  publishCategoryCreate,
  publishCategoryEmoji,
  publishCategoryOrder,
  publishCategoryRemove,
  publishCategoryRename,
} from '../lib/client/category-write'
import {
  publishAccountCreate,
  publishAccountKindChange,
  publishAccountManualClose,
  publishAccountRemove,
  publishAccountUpdate,
  syncTwrLiquidityAccounts,
} from '../lib/client/account-write'
import { syncSettingsUpdate } from '../lib/client/command-mapping'
import { runClientHttp } from '../lib/client/runtime'
import { accountsOfKind } from '../lib/accounts'
import { categoriesOfKind } from '../lib/categories'
import type { Account, AccountKind, BudgetType, Category, State } from '../scripts/types'
import { parseFloatSafe, parseIntSafe, round2, slug } from '../scripts/utils'
import { useFinancialStateStore } from './financial-state'
import { useSyncStore } from './sync'

export type ReorderDirection = 'up' | 'down'

/** The settings patch a `settingsUpdate` carries (command-mapping's shape). */
export type SettingsPatch = Parameters<typeof syncSettingsUpdate>[0]

export type EntityField = 'name' | 'openingBalance'

/**
 * One investment category per investment account, named after it: the choices
 * the investment movement form offers. Returns the categories it created so
 * the caller can publish their creates after the commit.
 */
function syncInvestmentCategoriesWithAssets(draft: State): Category[] {
  const created: Category[] = []
  for (const asset of accountsOfKind(draft.accounts, 'investment')) {
    const exists = draft.categories.some(
      (category) => MOVEMENT_TYPES[category.kind].trade && category.name === asset.name,
    )
    if (exists) continue
    const category: Category = {
      id: newId(),
      kind: 'investment',
      name: asset.name,
      sortOrder: draft.categories.filter((item) => MOVEMENT_TYPES[item.kind].trade).length,
    }
    draft.categories.push(category)
    created.push(category)
  }
  return created
}

/** Publishes an account the State already shows (or no longer shows). */
function publishShownAccount(
  id: string,
  publication: ReturnType<typeof publishAccountUpdate>,
): Promise<void> {
  return useSyncStore().publishShown('accounts', [id], publication, undefined)
}

/** Publishes categories the State already shows (or no longer shows). */
function publishShownCategories(
  ids: readonly string[],
  publication: ReturnType<typeof publishCategoryRename>,
): Promise<void> {
  return useSyncStore().publishShown('categories', ids, publication, undefined)
}

function publishCreatedCategories(categories: readonly Category[]): void {
  for (const category of categories) {
    void publishShownCategories([category.id], publishCategoryCreate(category))
  }
}

const ENTITY_SUBVIEW: Record<AccountKind, 'accounts' | 'assets' | 'liabilities'> = {
  cash: 'accounts',
  investment: 'assets',
  liability: 'liabilities',
}

export const useSettingsStore = defineStore('settings', () => {
  const financialStateStore = useFinancialStateStore()
  const { showToast } = useToast()

  const viewModel = computed(() => buildSettingsViewModel(financialStateStore.state))

  function saveGeneral(year: string, currency: string): void {
    financialStateStore.commitState((draft) => {
      draft.year = parseIntSafe(year, draft.year)
    })
    // `year` has no counterpart in `user_settings`/`settingsUpdateCommandSchema`
    // (currency/locale/theme only) — it stays a client-only concept, not synced.
    saveCurrency(currency)
    showToast('Configuración general guardada.')
  }

  /**
   * Applies a settings patch to the live state and queues it (#625 review):
   * the one store action the theme, setup, tour and presentation stores go
   * through, so only store actions run the sync runner — composables and
   * neon components never execute an Effect.
   */
  function applySettingsPatch(patch: SettingsPatch): Promise<void> {
    const shown = patch as Partial<State>
    financialStateStore.commitState((draft) => Object.assign(draft, shown))
    return useSyncStore().queueShownSettings(shown, syncSettingsUpdate(patch))
  }

  function saveCurrency(currency: string): void {
    const next = String(currency || financialStateStore.state.currency || 'EUR')
      .toUpperCase()
      .slice(0, 3)
    void applySettingsPatch({ currency: next })
    observeReportOutcome('settings', 'settings-saved', 'preferences')
  }

  /** What the server answered in this page load: neither value changes while it is open. */
  let security: { ownerId: string | null; available: boolean; admin: boolean } | null = null

  /**
   * Whether the deployment uses Better Auth (PIN/passkey security settings
   * available) and whether this user is an admin, for the settings section.
   * The HTTP effect runs here, in a store action, not in the composable.
   */
  async function fetchSecurityAvailability(): Promise<{ available: boolean; admin: boolean }> {
    const ownerId = useSyncStore().userId
    if (ownerId && security?.ownerId === ownerId) return security
    try {
      const { authenticationRequest } = await import('../lib/client/authentication-request')
      const session = await runClientHttp(
        authenticationRequest<{
          user: { isAdmin?: boolean }
          authentication?: string
        }>('/api/session'),
      )
      security = {
        ownerId,
        available: session.authentication === 'better-auth',
        admin: session.user.isAdmin === true,
      }
      return security
    } catch {
      return { available: false, admin: false }
    }
  }

  /** Whether an account counts as liquidity: money the user could use tomorrow. */
  function setLiquidity(accountId: string, liquid: boolean): void {
    financialStateStore.commitState((draft) => {
      const others = (draft.twrLiquidityAccountIds || []).filter((id) => id !== accountId)
      draft.twrLiquidityAccountIds = liquid ? [...others, accountId] : others
    })
    const { twrLiquidityAccountIds } = financialStateStore.state
    void useSyncStore().queueShownSettings(
      { twrLiquidityAccountIds },
      syncTwrLiquidityAccounts(twrLiquidityAccountIds),
    )
  }

  /**
   * The trimmed name if it is usable for an account of `kind`, else null after
   * telling why. The duplicate check compares normalized names among the
   * accounts of that kind, so `Revolut` and `revolut` keep colliding exactly
   * as they did when the slug was the id.
   */
  function usableName(kind: AccountKind, name: string, exceptId?: string): string | null {
    const trimmedName = name.trim()
    if (!trimmedName) {
      showToast('Indica un nombre.')
      return null
    }
    const normalized = slug(trimmedName)
    if (
      accountsOfKind(financialStateStore.state.accounts, kind).some(
        (item) => item.id !== exceptId && slug(item.name) === normalized,
      )
    ) {
      showToast('Ese elemento ya existe.')
      return null
    }
    return trimmedName
  }

  function liveAccount(id: string): Account | null {
    return financialStateStore.state.accounts.find((account) => account.id === id) ?? null
  }

  /**
   * Adds an account of `kind`, minted with its own id at acceptance: the id
   * is the server row's primary key, and the kind travels on the account
   * itself (#608) instead of being read from the list it was added to.
   */
  function addEntity(kind: AccountKind, name: string, openingBalance: string): boolean {
    const trimmedName = usableName(kind, name)
    if (!trimmedName) {
      observeReportOutcome('settings', 'settings-rejected', ENTITY_SUBVIEW[kind])
      return false
    }

    const account: Account = {
      id: newId(),
      kind,
      name: trimmedName,
      openingBalance: round2(parseFloatSafe(openingBalance, 0)),
    }

    let createdCategories: Category[] = []
    financialStateStore.commitState((draft) => {
      draft.accounts.push(account)
      if (kind === 'investment') {
        createdCategories = syncInvestmentCategoriesWithAssets(draft)
      }
    })
    publishCreatedCategories(createdCategories)
    void publishShownAccount(account.id, publishAccountCreate(account))
    observeReportOutcome('settings', 'settings-saved', ENTITY_SUBVIEW[kind])
    showToast('Elemento agregado.')
    return true
  }

  function updateEntityField(id: string, field: EntityField, value: string): void {
    const account = liveAccount(id)
    let createdCategories: Category[] = []
    financialStateStore.commitState((draft) => {
      const item = draft.accounts.find((entry) => entry.id === id)
      if (!item) {
        return
      }

      if (field === 'name') {
        item.name = value
      } else {
        item.openingBalance = round2(parseFloatSafe(value, 0))
      }

      if (item.kind === 'investment') {
        createdCategories = syncInvestmentCategoriesWithAssets(draft)
      }
    })
    publishCreatedCategories(createdCategories)
    if (account) void publishShownAccount(id, publishAccountUpdate(id))
  }

  /** Saves the name and opening balance of an account's card at once. */
  function saveEntity(id: string, name: string, openingBalance: number): boolean {
    const account = liveAccount(id)
    if (!account) return false
    const trimmedName = usableName(account.kind, name, id)
    if (!trimmedName) {
      observeReportOutcome('settings', 'settings-rejected', ENTITY_SUBVIEW[account.kind])
      return false
    }

    let createdCategories: Category[] = []
    financialStateStore.commitState((draft) => {
      const item = draft.accounts.find((entry) => entry.id === id)
      if (!item) return
      item.name = trimmedName
      item.openingBalance = round2(Number.isFinite(openingBalance) ? openingBalance : 0)
      if (item.kind === 'investment') {
        createdCategories = syncInvestmentCategoriesWithAssets(draft)
      }
    })
    publishCreatedCategories(createdCategories)
    void publishShownAccount(id, publishAccountUpdate(id))
    observeReportOutcome('settings', 'settings-saved', ENTITY_SUBVIEW[account.kind])
    showToast('Cambios guardados.')
    return true
  }

  /**
   * Changes an account's kind in place: same id, one `update` intention, so
   * its movements, snapshots and instruments keep hanging off it (#608). The
   * account leaves the derived list of its old kind and joins the new one —
   * nothing moves it between stored lists, because there is only one.
   */
  function changeEntityKind(id: string, kind: AccountKind): boolean {
    const account = liveAccount(id)
    if (!account) return false
    if (account.kind === kind) return true

    financialStateStore.commitState((draft) => {
      const item = draft.accounts.find((entry) => entry.id === id)
      if (item) item.kind = kind
    })
    void publishShownAccount(id, publishAccountKindChange(id))
    observeReportOutcome('settings', 'settings-saved', ENTITY_SUBVIEW[kind])
    showToast('Tipo actualizado.')
    return true
  }

  /** Marks an account to be kept by hand, or no longer: the close says nothing of what it lacks (#703). */
  function setManualClose(id: string, manual: boolean): void {
    financialStateStore.commitState((draft) => {
      const item = draft.accounts.find((entry) => entry.id === id)
      if (!item) return
      if (manual) item.manualClose = true
      else delete item.manualClose
    })
    void publishShownAccount(id, publishAccountManualClose(id))
  }

  /** What keeps an account as the destination of savings, in words; empty when nothing does. */
  function savingDestinationUse(accountId: string): string {
    const state = financialStateStore.state
    const uses = [
      [
        state.transactions.filter(
          (tx) => isTransfer(tx.type) && tx.destinationAccountId === accountId,
        ).length,
        'ahorro',
        'ahorros',
      ],
      [
        state.recurringRules.filter(
          (rule) => isTransfer(rule.type) && rule.destinationAccountId === accountId,
        ).length,
        'regla recurrente de ahorro',
        'reglas recurrentes de ahorro',
      ],
      [
        state.pendingMovements.filter(
          (item) =>
            isTransfer(item.type) &&
            item.status === 'pending' &&
            item.destinationAccountId === accountId,
        ).length,
        'pendiente de ahorro',
        'pendientes de ahorro',
      ],
    ] as const
    return uses
      .filter(([count]) => count > 0)
      .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`)
      .join(', ')
  }

  /** What keeps an investment account as the destination of purchases and sales, in words. */
  function investmentDestinationUse(accountId: string): string {
    const count = financialStateStore.state.transactions.filter(
      (tx) => isTrade(tx.type) && tx.destinationAccountId === accountId,
    ).length
    return count > 0
      ? `${count} ${count === 1 ? 'movimiento de inversión' : 'movimientos de inversión'}`
      : ''
  }

  function removeEntity(id: string): void {
    const account = liveAccount(id)
    if (!account) return
    const name = account.name
    if (account.kind === 'investment') {
      const use = investmentDestinationUse(id)
      if (use) {
        showToast(
          `No se puede eliminar${name ? ` «${name}»` : ''}: es la cuenta destino de ${use}.`,
        )
        return
      }
    }
    if (account.kind === 'cash') {
      const use = savingDestinationUse(id)
      if (use) {
        showToast(
          `No se puede eliminar${name ? ` «${name}»` : ''}: es la cuenta destino de ${use}.`,
        )
        return
      }
    }
    const wasTwrLiquidity =
      account.kind === 'cash' &&
      (financialStateStore.state.twrLiquidityAccountIds || []).includes(id)
    let createdCategories: Category[] = []
    financialStateStore.commitState((draft) => {
      draft.accounts = draft.accounts.filter((item) => item.id !== id)

      if (account.kind === 'cash') {
        draft.transactions = draft.transactions.filter((tx) => tx.accountId !== id)
        draft.subscriptions = draft.subscriptions.filter(
          (subscription) => subscription.accountId !== id,
        )
        draft.twrLiquidityAccountIds = (draft.twrLiquidityAccountIds || []).filter(
          (accountId) => accountId !== id,
        )
      }
      if (account.kind === 'investment') {
        // #622: sus instrumentos son del catálogo compartido y pueden
        // tener posiciones en otras cuentas: se quedan.
        createdCategories = syncInvestmentCategoriesWithAssets(draft)
      }
    })
    publishCreatedCategories(createdCategories)
    // Note (documented leftover): the cascade above also drops the
    // account's transactions/subscriptions from local state, but only the
    // `account` row's own removal is synced here — cascading those deletes
    // server-side is left to the `account` row's FK behavior rather than
    // emitting a `remove` per affected transaction/subscription.
    const syncStore = useSyncStore()
    void syncStore.queueShown('accounts', [id], async () => {
      if (wasTwrLiquidity) {
        // The liquidity mark references the account, so it goes first.
        await syncStore.runIntention(
          syncTwrLiquidityAccounts(financialStateStore.state.twrLiquidityAccountIds),
          undefined,
        )
      }
      await syncStore.runIntention(publishAccountRemove(id, account.version), undefined)
    })
    showToast('Elemento eliminado.')
  }

  /**
   * Adds a category of `kind`, minted with its own id at acceptance: the id
   * is the server row's primary key, so every later reference (a movement,
   * a budget cell) carries it from the start. Returns the category — the
   * existing one when the name is already taken in that kind — or null.
   */
  function addCategory(kind: BudgetType, name: string): Category | null {
    const trimmedName = name.trim()
    if (!trimmedName) {
      observeReportOutcome('settings', 'settings-rejected', 'categories')
      return null
    }
    const existing = categoriesOfKind(financialStateStore.state.categories, kind).find(
      (category) => category.name === trimmedName,
    )
    if (existing) return existing

    const category: Category = {
      id: newId(),
      kind,
      name: trimmedName,
      sortOrder: categoriesOfKind(financialStateStore.state.categories, kind).length,
    }
    financialStateStore.commitState((draft) => {
      draft.categories.push(category)
    })
    void publishShownCategories([category.id], publishCategoryCreate(category))
    observeReportOutcome('settings', 'settings-saved', 'categories')
    showToast('Categoría agregada.')
    return category
  }

  /**
   * Renames a category in place: same id, one `update` intention, so its
   * movements, budget cells and goals keep hanging off it (#607).
   */
  function renameCategory(id: string, name: string): boolean {
    const trimmedName = name.trim()
    const current = financialStateStore.state.categories.find((category) => category.id === id)
    if (!trimmedName || !current) {
      observeReportOutcome('settings', 'settings-rejected', 'categories')
      return false
    }
    const clash = categoriesOfKind(financialStateStore.state.categories, current.kind).some(
      (category) => category.id !== id && category.name === trimmedName,
    )
    if (clash) {
      showToast('Ese elemento ya existe.')
      return false
    }
    if (current.name === trimmedName) return true

    financialStateStore.commitState((draft) => {
      const item = draft.categories.find((entry) => entry.id === id)
      if (item) item.name = trimmedName
    })
    void publishShownCategories([id], publishCategoryRename(id))
    observeReportOutcome('settings', 'settings-saved', 'categories')
    showToast('Categoría renombrada.')
    return true
  }

  function removeCategory(id: string): void {
    const current = financialStateStore.state.categories.find((category) => category.id === id)
    if (!current) return
    if (MOVEMENT_TYPES[current.kind].savingsGoal) {
      const goal = financialStateStore.state.goals.find((item) => item.categoryId === id)
      if (goal) {
        showToast(
          `No se puede eliminar «${current.name}»: la usa el objetivo de ahorro «${goal.name}».`,
        )
        return
      }
    }
    financialStateStore.commitState((draft) => {
      draft.categories = draft.categories.filter((item) => item.id !== id)
    })
    void publishShownCategories([id], publishCategoryRemove(id, current.version))
    showToast('Categoría eliminada.')
  }

  function reorderCategory(kind: BudgetType, id: string, direction: ReorderDirection): void {
    const previousSortOrders = new Map(
      financialStateStore.state.categories.map((category) => [category.id, category.sortOrder]),
    )
    financialStateStore.commitState((draft) => {
      const ordered = categoriesOfKind(draft.categories, kind)
      const index = ordered.findIndex((category) => category.id === id)
      const targetIndex = direction === 'up' ? index - 1 : index + 1
      if (index === -1 || targetIndex < 0 || targetIndex >= ordered.length) {
        return
      }
      const [moved] = ordered.splice(index, 1)
      ordered.splice(targetIndex, 0, moved)
      ordered.forEach((category, position) => {
        category.sortOrder = position
      })
    })
    // One intention publishes the sortOrder of the rows that moved.
    void publishShownCategories(
      [...previousSortOrders.keys()],
      publishCategoryOrder(previousSortOrders),
    )
  }

  function setCategoryEmoji(id: string, emoji: string): void {
    const trimmedEmoji = emoji.trim()
    if (!trimmedEmoji) {
      observeReportOutcome('settings', 'settings-rejected', 'categories')
      return
    }

    financialStateStore.commitState((draft) => {
      const item = draft.categories.find((entry) => entry.id === id)
      if (item) item.emoji = trimmedEmoji
    })
    void publishShownCategories([id], publishCategoryEmoji(id, trimmedEmoji))
    observeReportOutcome('settings', 'settings-saved', 'categories')
    showToast('Emoji actualizado.')
  }

  function resetCategoryEmoji(id: string): void {
    financialStateStore.commitState((draft) => {
      const item = draft.categories.find((entry) => entry.id === id)
      if (item) delete item.emoji
    })
    void publishShownCategories([id], publishCategoryEmoji(id, null))
    showToast('Emoji restablecido.')
  }

  return {
    viewModel,
    applySettingsPatch,
    fetchSecurityAvailability,
    saveGeneral,
    addEntity,
    updateEntityField,
    saveCurrency,
    setLiquidity,
    saveEntity,
    removeEntity,
    changeEntityKind,
    setManualClose,
    addCategory,
    renameCategory,
    removeCategory,
    reorderCategory,
    setCategoryEmoji,
    resetCategoryEmoji,
  }
})
