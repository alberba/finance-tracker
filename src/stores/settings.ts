import { observeReportOutcome } from '../lib/client/report-observations'
import { defineStore } from 'pinia'
import { computed } from 'vue'

import {
  accountRemovalBlock,
  categoryRemovalBlock,
  type RemovalBlock,
} from '../domain/settings/removal'
import { buildSettingsViewModel } from '../domain/settings/view-model'
import { MOVEMENT_TYPES } from '../domain/transactions/movement-types'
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
import { parseFloatSafe, round2, slug } from '../scripts/utils'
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

/** Publishes an account the State already shows (or no longer shows); false when it could not be queued. */
function publishShownAccount(
  id: string,
  publication: ReturnType<typeof publishAccountUpdate>,
): Promise<boolean> {
  return useSyncStore().publishShown('accounts', [id], publication, false)
}

/** Publishes categories the State already shows (or no longer shows); false when they could not be queued. */
function publishShownCategories(
  ids: readonly string[],
  publication: ReturnType<typeof publishCategoryRename>,
): Promise<boolean> {
  return useSyncStore().publishShown('categories', ids, publication, false)
}

const ENTITY_SUBVIEW: Record<AccountKind, 'accounts' | 'assets' | 'liabilities'> = {
  cash: 'accounts',
  investment: 'assets',
  liability: 'liabilities',
}

const MISSING_NAME = 'Indica un nombre.'
const TAKEN_NAME = 'Ese elemento ya existe.'
const NOT_SAVED = 'No se pudo guardar. Inténtalo de nuevo.'
const NOT_REMOVED = 'No se pudo eliminar. Inténtalo de nuevo.'
const CATEGORY_NOT_SAVED = 'No se pudo guardar la categoría.'

export const useSettingsStore = defineStore('settings', () => {
  const financialStateStore = useFinancialStateStore()
  const { showToast } = useToast()

  const viewModel = computed(() => buildSettingsViewModel(financialStateStore.state))

  /**
   * Waits for a change the State already shows to be in the local queue, and only then says it is
   * saved. One that could not be queued is taken back and the user told, so nothing passes as saved.
   */
  async function confirmSaved(
    published: Promise<boolean>,
    undo: (draft: State) => void,
    message: { saved?: string; failed: string },
  ): Promise<boolean> {
    const saved = await published
    if (!saved) financialStateStore.commitState(undo)
    const notice = saved ? message.saved : message.failed
    if (notice) showToast(notice)
    return saved
  }

  /** Publishes a category the State already shows as added. */
  function confirmCreatedCategory(category: Category, saved?: string): Promise<boolean> {
    return confirmSaved(
      publishShownCategories([category.id], publishCategoryCreate(category)),
      (draft) => {
        draft.categories = draft.categories.filter((item) => item.id !== category.id)
      },
      { saved, failed: CATEGORY_NOT_SAVED },
    )
  }

  function publishCreatedCategories(categories: readonly Category[]): void {
    for (const category of categories) void confirmCreatedCategory(category)
  }

  /** The working year has no counterpart in `user_settings`: it stays in this client, not synced. */
  function saveYear(year: number): void {
    financialStateStore.commitState((draft) => {
      draft.year = year
    })
  }

  /**
   * Applies a settings patch to the live state and queues it (#625 review):
   * the one store action the theme, setup, tour and presentation stores go
   * through, so only store actions run the sync runner — composables and
   * neon components never execute an Effect. False when it could not be queued.
   */
  async function applySettingsPatch(patch: SettingsPatch): Promise<boolean> {
    const shown = patch as Partial<State>
    financialStateStore.commitState((draft) => Object.assign(draft, shown))
    return (await useSyncStore().queueShownSettings(shown, syncSettingsUpdate(patch))) === true
  }

  async function saveCurrency(currency: string): Promise<boolean> {
    const previous = financialStateStore.state.currency
    const next = String(currency || previous || 'EUR')
      .toUpperCase()
      .slice(0, 3)
    const saved = await confirmSaved(
      applySettingsPatch({ currency: next }),
      (draft) => {
        if (draft.currency === next) draft.currency = previous
      },
      { failed: NOT_SAVED },
    )
    if (saved) observeReportOutcome('settings', 'settings-saved', 'preferences')
    return saved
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
  function setLiquidity(accountId: string, liquid: boolean): Promise<boolean> {
    const mark = (draft: State, marked: boolean) => {
      const others = (draft.twrLiquidityAccountIds || []).filter((id) => id !== accountId)
      draft.twrLiquidityAccountIds = marked ? [...others, accountId] : others
    }
    financialStateStore.commitState((draft) => mark(draft, liquid))
    const { twrLiquidityAccountIds } = financialStateStore.state
    return confirmSaved(
      useSyncStore()
        .queueShownSettings(
          { twrLiquidityAccountIds },
          syncTwrLiquidityAccounts(twrLiquidityAccountIds),
        )
        .then((queued) => queued === true),
      (draft) => mark(draft, !liquid),
      { failed: NOT_SAVED },
    )
  }

  /**
   * What is wrong with a name for an account of `kind`, or null. The duplicate check compares normalized names among the
   * accounts of that kind, so `Revolut` and `revolut` keep colliding exactly
   * as they did when the slug was the id.
   */
  function entityNameProblem(kind: AccountKind, name: string, exceptId?: string): string | null {
    const trimmedName = name.trim()
    if (!trimmedName) return MISSING_NAME
    const normalized = slug(trimmedName)
    const taken = accountsOfKind(financialStateStore.state.accounts, kind).some(
      (item) => item.id !== exceptId && slug(item.name) === normalized,
    )
    return taken ? TAKEN_NAME : null
  }

  /** The trimmed name if it is usable for an account of `kind`, else null after telling why. */
  function usableName(kind: AccountKind, name: string, exceptId?: string): string | null {
    const problem = entityNameProblem(kind, name, exceptId)
    if (!problem) return name.trim()
    showToast(problem)
    return null
  }

  function liveAccount(id: string): Account | null {
    return financialStateStore.state.accounts.find((account) => account.id === id) ?? null
  }

  /**
   * Adds an account of `kind`, minted with its own id at acceptance: the id
   * is the server row's primary key, and the kind travels on the account
   * itself (#608) instead of being read from the list it was added to.
   */
  async function addEntity(
    kind: AccountKind,
    name: string,
    openingBalance: string,
  ): Promise<boolean> {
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
    const saved = await confirmSaved(
      publishShownAccount(account.id, publishAccountCreate(account)),
      (draft) => {
        draft.accounts = draft.accounts.filter((item) => item.id !== account.id)
      },
      { saved: 'Elemento agregado.', failed: NOT_SAVED },
    )
    if (saved) observeReportOutcome('settings', 'settings-saved', ENTITY_SUBVIEW[kind])
    return saved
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
  async function saveEntity(id: string, name: string, openingBalance: number): Promise<boolean> {
    const account = liveAccount(id)
    if (!account) return false
    const trimmedName = usableName(account.kind, name, id)
    if (!trimmedName) {
      observeReportOutcome('settings', 'settings-rejected', ENTITY_SUBVIEW[account.kind])
      return false
    }

    const { name: previousName, openingBalance: previousBalance } = account
    const balance = round2(Number.isFinite(openingBalance) ? openingBalance : 0)
    let createdCategories: Category[] = []
    financialStateStore.commitState((draft) => {
      const item = draft.accounts.find((entry) => entry.id === id)
      if (!item) return
      item.name = trimmedName
      item.openingBalance = balance
      if (item.kind === 'investment') {
        createdCategories = syncInvestmentCategoriesWithAssets(draft)
      }
    })
    publishCreatedCategories(createdCategories)
    const saved = await confirmSaved(
      publishShownAccount(id, publishAccountUpdate(id)),
      (draft) => {
        const item = draft.accounts.find((entry) => entry.id === id)
        if (item?.name === trimmedName) item.name = previousName
        if (item?.openingBalance === balance) item.openingBalance = previousBalance
      },
      { saved: 'Cambios guardados.', failed: NOT_SAVED },
    )
    if (saved) observeReportOutcome('settings', 'settings-saved', ENTITY_SUBVIEW[account.kind])
    return saved
  }

  /**
   * Changes an account's kind in place: same id, one `update` intention, so
   * its movements, snapshots and instruments keep hanging off it (#608). The
   * account leaves the derived list of its old kind and joins the new one —
   * nothing moves it between stored lists, because there is only one.
   */
  async function changeEntityKind(id: string, kind: AccountKind): Promise<boolean> {
    const account = liveAccount(id)
    if (!account) return false
    const previousKind = account.kind
    if (previousKind === kind) return true

    financialStateStore.commitState((draft) => {
      const item = draft.accounts.find((entry) => entry.id === id)
      if (item) item.kind = kind
    })
    const saved = await confirmSaved(
      publishShownAccount(id, publishAccountKindChange(id)),
      (draft) => {
        const item = draft.accounts.find((entry) => entry.id === id)
        if (item?.kind === kind) item.kind = previousKind
      },
      { saved: 'Tipo actualizado.', failed: NOT_SAVED },
    )
    if (saved) observeReportOutcome('settings', 'settings-saved', ENTITY_SUBVIEW[kind])
    return saved
  }

  /** Marks an account to be kept by hand, or no longer: the close says nothing of what it lacks (#703). */
  function setManualClose(id: string, manual: boolean): Promise<boolean> {
    const mark = (draft: State, marked: boolean) => {
      const item = draft.accounts.find((entry) => entry.id === id)
      if (!item) return
      if (marked) item.manualClose = true
      else delete item.manualClose
    }
    financialStateStore.commitState((draft) => mark(draft, manual))
    return confirmSaved(
      publishShownAccount(id, publishAccountManualClose(id)),
      (draft) => mark(draft, !manual),
      { failed: NOT_SAVED },
    )
  }

  /** What keeps the account from being removed; null when nothing does. */
  function entityBlock(id: string): RemovalBlock | null {
    return accountRemovalBlock(financialStateStore.state, id)
  }

  /** What keeps the category from being removed; null when nothing does. */
  function categoryBlock(id: string): RemovalBlock | null {
    return categoryRemovalBlock(financialStateStore.state, id)
  }

  function removeEntity(id: string): Promise<boolean> {
    const account = liveAccount(id)
    if (!account) return Promise.resolve(false)
    if (entityBlock(id)) {
      showToast('No se puede eliminar: está en uso.')
      return Promise.resolve(false)
    }
    const index = financialStateStore.state.accounts.findIndex((item) => item.id === id)
    const wasTwrLiquidity =
      account.kind === 'cash' &&
      (financialStateStore.state.twrLiquidityAccountIds || []).includes(id)
    let createdCategories: Category[] = []
    financialStateStore.commitState((draft) => {
      draft.accounts = draft.accounts.filter((item) => item.id !== id)

      if (account.kind === 'cash') {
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
    const syncStore = useSyncStore()
    let unmarked = false
    const removed = syncStore.queueShown('accounts', [id], async () => {
      if (wasTwrLiquidity) {
        // The liquidity mark references the account, so it goes first.
        unmarked = await syncStore.runIntention(
          syncTwrLiquidityAccounts(financialStateStore.state.twrLiquidityAccountIds),
          false,
        )
        if (!unmarked) return false
      }
      return syncStore.runIntention(publishAccountRemove(id, account.version), false)
    })
    return confirmSaved(
      removed,
      (draft) => {
        if (draft.accounts.some((item) => item.id === id)) return
        draft.accounts.splice(index, 0, account)
        if (wasTwrLiquidity && !unmarked) {
          draft.twrLiquidityAccountIds = [...(draft.twrLiquidityAccountIds || []), id]
        }
      },
      { saved: 'Elemento eliminado.', failed: NOT_REMOVED },
    )
  }

  /** What is wrong with a name for a category of `kind`, or null. */
  function categoryNameProblem(kind: BudgetType, name: string, exceptId?: string): string | null {
    const trimmedName = name.trim()
    if (!trimmedName) return MISSING_NAME
    const taken = categoriesOfKind(financialStateStore.state.categories, kind).some(
      (category) => category.id !== exceptId && category.name === trimmedName,
    )
    return taken ? TAKEN_NAME : null
  }

  /**
   * Adds a category of `kind`, minted with its own id at acceptance: the id
   * is the server row's primary key, so every later reference (a movement,
   * a budget cell) carries it from the start. Returns the category — the
   * existing one when the name is already taken in that kind — or null when
   * there is no name or it could not be saved.
   */
  async function addCategory(kind: BudgetType, name: string): Promise<Category | null> {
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
    if (!(await confirmCreatedCategory(category, 'Categoría agregada.'))) return null
    observeReportOutcome('settings', 'settings-saved', 'categories')
    return category
  }

  /**
   * Renames a category in place: same id, one `update` intention, so its
   * movements, budget cells and goals keep hanging off it (#607).
   */
  async function renameCategory(id: string, name: string): Promise<boolean> {
    const trimmedName = name.trim()
    const current = financialStateStore.state.categories.find((category) => category.id === id)
    if (!trimmedName || !current) {
      observeReportOutcome('settings', 'settings-rejected', 'categories')
      return false
    }
    const problem = categoryNameProblem(current.kind, name, id)
    if (problem) {
      showToast(problem)
      return false
    }
    const previousName = current.name
    if (previousName === trimmedName) return true

    financialStateStore.commitState((draft) => {
      const item = draft.categories.find((entry) => entry.id === id)
      if (item) item.name = trimmedName
    })
    const saved = await confirmSaved(
      publishShownCategories([id], publishCategoryRename(id)),
      (draft) => {
        const item = draft.categories.find((entry) => entry.id === id)
        if (item?.name === trimmedName) item.name = previousName
      },
      { saved: 'Categoría renombrada.', failed: CATEGORY_NOT_SAVED },
    )
    if (saved) observeReportOutcome('settings', 'settings-saved', 'categories')
    return saved
  }

  function removeCategory(id: string): Promise<boolean> {
    const current = financialStateStore.state.categories.find((category) => category.id === id)
    if (!current) return Promise.resolve(false)
    if (categoryBlock(id)) {
      showToast('No se puede eliminar: está en uso.')
      return Promise.resolve(false)
    }
    financialStateStore.commitState((draft) => {
      draft.categories = draft.categories.filter((item) => item.id !== id)
    })
    return confirmSaved(
      publishShownCategories([id], publishCategoryRemove(id, current.version)),
      (draft) => {
        if (!draft.categories.some((item) => item.id === id)) draft.categories.push(current)
      },
      { saved: 'Categoría eliminada.', failed: NOT_REMOVED },
    )
  }

  function reorderCategory(
    kind: BudgetType,
    id: string,
    direction: ReorderDirection,
  ): Promise<boolean> {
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
    return confirmSaved(
      publishShownCategories(
        [...previousSortOrders.keys()],
        publishCategoryOrder(previousSortOrders),
      ),
      (draft) => {
        for (const category of draft.categories) {
          category.sortOrder = previousSortOrders.get(category.id) ?? category.sortOrder
        }
      },
      { failed: 'No se pudo guardar el orden.' },
    )
  }

  /** Shows and publishes the emoji of a category; `null` goes back to the one of its name. */
  function saveEmoji(id: string, emoji: string | null, saved: string): Promise<boolean> {
    const previous =
      financialStateStore.state.categories.find((entry) => entry.id === id)?.emoji ?? null
    const put = (draft: State, value: string | null) => {
      const item = draft.categories.find((entry) => entry.id === id)
      if (!item) return
      if (value) item.emoji = value
      else delete item.emoji
    }
    financialStateStore.commitState((draft) => put(draft, emoji))
    return confirmSaved(
      publishShownCategories([id], publishCategoryEmoji(id, emoji)),
      (draft) => put(draft, previous),
      { saved, failed: CATEGORY_NOT_SAVED },
    )
  }

  async function setCategoryEmoji(id: string, emoji: string): Promise<boolean> {
    const trimmedEmoji = emoji.trim()
    if (!trimmedEmoji) {
      observeReportOutcome('settings', 'settings-rejected', 'categories')
      return false
    }
    const saved = await saveEmoji(id, trimmedEmoji, 'Emoji actualizado.')
    if (saved) observeReportOutcome('settings', 'settings-saved', 'categories')
    return saved
  }

  function resetCategoryEmoji(id: string): Promise<boolean> {
    return saveEmoji(id, null, 'Emoji restablecido.')
  }

  return {
    viewModel,
    applySettingsPatch,
    fetchSecurityAvailability,
    saveYear,
    addEntity,
    updateEntityField,
    saveCurrency,
    setLiquidity,
    saveEntity,
    entityBlock,
    entityNameProblem,
    removeEntity,
    changeEntityKind,
    setManualClose,
    addCategory,
    renameCategory,
    categoryBlock,
    categoryNameProblem,
    removeCategory,
    reorderCategory,
    setCategoryEmoji,
    resetCategoryEmoji,
  }
})
