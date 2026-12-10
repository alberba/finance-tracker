import { observeReportOutcome } from '../lib/client/report-observations'
import { defineStore } from 'pinia'
import { computed } from 'vue'

import { buildSettingsViewModel } from '../domain/settings/view-model'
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
  syncListDiff,
  syncSettingsUpdate,
  syncTwrLiquidityAccounts,
} from '../lib/client/command-mapping'
import { categoriesOfKind } from '../lib/categories'
import type { BudgetType, Category, Entity, EntityKey, State } from '../scripts/types'
import { parseFloatSafe, parseIntSafe, round2, slug } from '../scripts/utils'
import { useFinancialStateStore } from './financial-state'
import { useMarketStore } from './market'

export type ReorderDirection = 'up' | 'down'

export type EntityField = 'name' | 'openingBalance'

const ACCOUNT_KIND_BY_KEY: Record<EntityKey, 'cash' | 'investment' | 'liability'> = {
  accounts: 'cash',
  investmentAssets: 'investment',
  liabilities: 'liability',
}

function buildAccountData(key: EntityKey, currency: string) {
  return (entity: Entity, previous?: Entity): Record<string, unknown> => {
    if (previous) {
      return {
        ...(entity.name !== previous.name ? { name: entity.name } : {}),
        ...(entity.openingBalance !== previous.openingBalance
          ? { openingBalance: entity.openingBalance }
          : {}),
      }
    }

    return {
      name: entity.name,
      kind: ACCOUNT_KIND_BY_KEY[key],
      currency,
      openingBalance: entity.openingBalance,
    }
  }
}

/**
 * One investment category per investment asset, named after it: the choices
 * the investment movement form offers. Returns the categories it created so
 * the caller can publish their creates after the commit.
 */
function syncInvestmentCategoriesWithAssets(draft: State): Category[] {
  const created: Category[] = []
  for (const asset of draft.investmentAssets) {
    const exists = draft.categories.some(
      (category) => category.kind === 'investment' && category.name === asset.name,
    )
    if (exists) continue
    const category: Category = {
      id: newId(),
      kind: 'investment',
      name: asset.name,
      sortOrder: draft.categories.filter((item) => item.kind === 'investment').length,
    }
    draft.categories.push(category)
    created.push(category)
  }
  return created
}

function publishCreatedCategories(categories: readonly Category[]): void {
  for (const category of categories) {
    void publishCategoryCreate(category)
  }
}

const ENTITY_SUBVIEW = {
  accounts: 'accounts',
  investmentAssets: 'assets',
  liabilities: 'liabilities',
} as const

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

  function saveCurrency(currency: string): void {
    financialStateStore.commitState((draft) => {
      draft.currency = String(currency || draft.currency || 'EUR')
        .toUpperCase()
        .slice(0, 3)
    })
    void syncSettingsUpdate({ currency: financialStateStore.currency })
    observeReportOutcome('settings', 'settings-saved', 'preferences')
  }

  /** Whether an account counts as liquidity: money the user could use tomorrow. */
  function setLiquidity(accountId: string, liquid: boolean): void {
    financialStateStore.commitState((draft) => {
      const others = (draft.twrLiquidityAccountIds || []).filter((id) => id !== accountId)
      draft.twrLiquidityAccountIds = liquid ? [...others, accountId] : others
    })
    void syncTwrLiquidityAccounts(financialStateStore.state.twrLiquidityAccountIds)
  }

  function syncEntities(key: EntityKey, before: readonly Entity[]): void {
    void syncListDiff(
      'account',
      before,
      financialStateStore.state[key],
      buildAccountData(key, financialStateStore.currency),
    )
  }

  /**
   * The trimmed name if it is usable for an entity of `key`, else null after
   * telling why. The duplicate check compares normalized names, so `Revolut`
   * and `revolut` keep colliding exactly as they did when the slug was the id.
   */
  function usableName(key: EntityKey, name: string, exceptId?: string): string | null {
    const trimmedName = name.trim()
    if (!trimmedName) {
      showToast('Indica un nombre.')
      return null
    }
    const normalized = slug(trimmedName)
    if (
      financialStateStore.state[key].some(
        (item) => item.id !== exceptId && slug(item.name) === normalized,
      )
    ) {
      showToast('Ese elemento ya existe.')
      return null
    }
    return trimmedName
  }

  function addEntity(key: EntityKey, name: string, openingBalance: string): boolean {
    const trimmedName = usableName(key, name)
    if (!trimmedName) {
      observeReportOutcome('settings', 'settings-rejected', ENTITY_SUBVIEW[key])
      return false
    }

    // The entity's identity is minted here and never derived from its name
    // (ADR 0001): renaming it later leaves the identity — and the row — alone.
    const id = newId()

    const before = financialStateStore.state[key]
    let createdCategories: Category[] = []
    financialStateStore.commitState((draft) => {
      draft[key].push({
        id,
        name: trimmedName,
        openingBalance: round2(parseFloatSafe(openingBalance, 0)),
      })
      if (key === 'investmentAssets') {
        createdCategories = syncInvestmentCategoriesWithAssets(draft)
      }
    })
    publishCreatedCategories(createdCategories)
    syncEntities(key, before)
    observeReportOutcome('settings', 'settings-saved', ENTITY_SUBVIEW[key])
    showToast('Elemento agregado.')
    return true
  }

  function updateEntityField(key: EntityKey, id: string, field: EntityField, value: string): void {
    const before = financialStateStore.state[key]
    let createdCategories: Category[] = []
    financialStateStore.commitState((draft) => {
      const item = draft[key].find((entry) => entry.id === id)
      if (!item) {
        return
      }

      if (field === 'name') {
        item.name = value
      } else {
        item.openingBalance = round2(parseFloatSafe(value, 0))
      }

      if (key === 'investmentAssets') {
        createdCategories = syncInvestmentCategoriesWithAssets(draft)
      }
    })
    publishCreatedCategories(createdCategories)
    syncEntities(key, before)
  }

  /** Saves the name and opening balance of an entity's card at once. */
  function saveEntity(key: EntityKey, id: string, name: string, openingBalance: number): boolean {
    const trimmedName = usableName(key, name, id)
    if (!trimmedName) {
      observeReportOutcome('settings', 'settings-rejected', ENTITY_SUBVIEW[key])
      return false
    }

    const before = financialStateStore.state[key]
    let createdCategories: Category[] = []
    financialStateStore.commitState((draft) => {
      const item = draft[key].find((entry) => entry.id === id)
      if (!item) return
      item.name = trimmedName
      item.openingBalance = round2(Number.isFinite(openingBalance) ? openingBalance : 0)
      if (key === 'investmentAssets') {
        createdCategories = syncInvestmentCategoriesWithAssets(draft)
      }
    })
    publishCreatedCategories(createdCategories)
    syncEntities(key, before)
    observeReportOutcome('settings', 'settings-saved', ENTITY_SUBVIEW[key])
    showToast('Cambios guardados.')
    return true
  }

  /** What keeps an account as the destination of savings, in words; empty when nothing does. */
  function savingDestinationUse(accountId: string): string {
    const state = financialStateStore.state
    const uses = [
      [
        state.transactions.filter(
          (tx) => tx.type === 'saving' && tx.destinationAccountId === accountId,
        ).length,
        'ahorro',
        'ahorros',
      ],
      [
        state.recurringRules.filter(
          (rule) => rule.type === 'saving' && rule.destinationAccountId === accountId,
        ).length,
        'regla recurrente de ahorro',
        'reglas recurrentes de ahorro',
      ],
      [
        state.pendingMovements.filter(
          (item) =>
            item.type === 'saving' &&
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
      (tx) => tx.type === 'investment' && tx.destinationAccountId === accountId,
    ).length
    return count > 0
      ? `${count} ${count === 1 ? 'movimiento de inversión' : 'movimientos de inversión'}`
      : ''
  }

  function removeEntity(key: EntityKey, id: string): void {
    if (key === 'investmentAssets') {
      const use = investmentDestinationUse(id)
      if (use) {
        const name = financialStateStore.state.investmentAssets.find((item) => item.id === id)?.name
        showToast(
          `No se puede eliminar${name ? ` «${name}»` : ''}: es la cuenta destino de ${use}.`,
        )
        return
      }
    }
    if (key === 'accounts') {
      const use = savingDestinationUse(id)
      if (use) {
        const name = financialStateStore.state.accounts.find((item) => item.id === id)?.name
        showToast(
          `No se puede eliminar${name ? ` «${name}»` : ''}: es la cuenta destino de ${use}.`,
        )
        return
      }
    }
    const before = financialStateStore.state[key]
    const quoteIds =
      key === 'investmentAssets'
        ? financialStateStore.instruments
            .filter((instrument) => instrument.investmentAssetId === id)
            .map((instrument) => instrument.id)
        : []
    const wasTwrLiquidity =
      key === 'accounts' && (financialStateStore.state.twrLiquidityAccountIds || []).includes(id)
    let createdCategories: Category[] = []
    financialStateStore.commitState((draft) => {
      draft[key] = draft[key].filter((item) => item.id !== id)

      if (key === 'accounts') {
        draft.transactions = draft.transactions.filter((tx) => tx.accountId !== id)
        draft.subscriptions = draft.subscriptions.filter(
          (subscription) => subscription.accountId !== id,
        )
        draft.twrLiquidityAccountIds = (draft.twrLiquidityAccountIds || []).filter(
          (accountId) => accountId !== id,
        )
      }
      if (key === 'investmentAssets') {
        // Its quote instruments only show on its card: they go with it.
        const gone = new Set(
          draft.instruments.filter((item) => item.investmentAssetId === id).map((item) => item.id),
        )
        draft.instruments = draft.instruments.filter((item) => !gone.has(item.id))
        gone.forEach((instrumentId) => delete draft.quotes[instrumentId])
        createdCategories = syncInvestmentCategoriesWithAssets(draft)
      }
    })
    publishCreatedCategories(createdCategories)
    for (const quoteId of quoteIds) useMarketStore().removeInstrument(quoteId)
    // Note (documented leftover): the cascade above also drops the
    // account's transactions/subscriptions from local state, but only the
    // `account` row's own removal is synced here — cascading those deletes
    // server-side is left to the `account` row's FK behavior rather than
    // emitting a `remove` per affected transaction/subscription.
    if (wasTwrLiquidity) {
      // The liquidity mark references the account, so it goes first.
      void syncTwrLiquidityAccounts(financialStateStore.state.twrLiquidityAccountIds).then(() =>
        syncEntities(key, before),
      )
    } else {
      syncEntities(key, before)
    }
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
    void publishCategoryCreate(category)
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
    void publishCategoryRename(id)
    observeReportOutcome('settings', 'settings-saved', 'categories')
    showToast('Categoría renombrada.')
    return true
  }

  function removeCategory(id: string): void {
    const current = financialStateStore.state.categories.find((category) => category.id === id)
    if (!current) return
    if (current.kind === 'saving') {
      const goal = financialStateStore.state.savingGoals.find((item) => item.categoryId === id)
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
    void publishCategoryRemove(id)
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
    void publishCategoryOrder(previousSortOrders)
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
    void publishCategoryEmoji(id, trimmedEmoji)
    observeReportOutcome('settings', 'settings-saved', 'categories')
    showToast('Emoji actualizado.')
  }

  function resetCategoryEmoji(id: string): void {
    financialStateStore.commitState((draft) => {
      const item = draft.categories.find((entry) => entry.id === id)
      if (item) delete item.emoji
    })
    void publishCategoryEmoji(id, null)
    showToast('Emoji restablecido.')
  }

  return {
    viewModel,
    saveGeneral,
    addEntity,
    updateEntityField,
    saveCurrency,
    setLiquidity,
    saveEntity,
    removeEntity,
    addCategory,
    renameCategory,
    removeCategory,
    reorderCategory,
    setCategoryEmoji,
    resetCategoryEmoji,
  }
})
