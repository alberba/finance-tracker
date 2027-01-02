import { Effect } from 'effect'
import { defineStore } from 'pinia'

import { computed } from 'vue'

import { useToast } from '../composables/useToast'
import {
  applyPendingEdit,
  buildPendingTransaction,
  confirmFieldsFromPending,
  generatePendingMovements,
  isValidSaving,
  recurringRuleChanges,
  withRuleChanges,
  resolvePendingEdit,
  resumeRecurringRule,
  type PendingMovementEdit,
  type RecurringRuleChanges,
  type RecurringRuleEdit,
} from '../domain/recurring/pending'
import { carriesDestination, isTrade } from '../domain/transactions/movement-types'
import { importedPurchase } from '../domain/reconciliation/imported-purchase'
import { fulfilOccurrence } from '../lib/client/reconciliation-api'
import { runClientHttp } from '../lib/client/runtime'
import { Unattended } from '../lib/client/unattended'
import { publishCategoryCreate, reuseOrCreateCategory } from '../lib/client/category-write'
import {
  openPendingMovements as openPendingMovementsOf,
  pendingMovementsOfRule,
} from '../domain/recurring/rules-and-pendings'
import {
  confirmPendingMovement as confirmPendingMovementWrite,
  discardPendingConfirmation,
  pendingConfirmationStatus as readPendingConfirmationStatus,
  retryPendingConfirmation,
  type PendingConfirmationOutcome,
  type PendingConfirmationStatus,
} from '../lib/client/recurring-write'
import {
  calendarChanged,
  discardRecurringRuleWrites,
  recurringRuleWriteStatuses,
  removeRecurringRule,
  retryRecurringRuleWrites,
  savePendingMovement as savePendingMovementWrite,
  saveRecurringRule,
  type RecurringRuleWriteDiscard,
  type RecurringRuleWriteOutcome,
  type RecurringRuleWriteStatus,
} from '../lib/client/recurring-rule-write'
import type {
  PendingMovement,
  RecurringFrequency,
  RecurringRule,
  Transaction,
  TransactionType,
} from '../domain/model'
import { monthFromISO, todayISO } from '../lib/dates'
import { uid } from '../lib/ids'
import { useFinancialStateStore } from './financial-state'
import { useSyncStore } from './sync'
import { useStockEventsStore } from './stockevents'

export interface NewRecurringRuleInput {
  type: TransactionType
  accountId: string
  destinationAccountId?: string
  categoryId: string | null
  /** Without `categoryId`: the category of `type` to create along with the rule. */
  newCategoryName?: string
  description: string
  amount: number
  instrumentId?: string
  side?: 'buy' | 'sell'
  units?: number
  unitPrice?: number
  fee?: number
  time?: string
  frequency: RecurringFrequency
  interval: number
  startDate: string
  endDate?: string
}

export const useRecurringStore = defineStore('recurring', () => {
  const syncStore = useSyncStore()
  const financialStateStore = useFinancialStateStore()
  const stockEventsStore = useStockEventsStore()
  const { showToast } = useToast()
  const rules = computed(() => financialStateStore.state.recurringRules)
  const pendingMovements = computed(() => financialStateStore.state.pendingMovements)
  const openPendingMovements = computed(() => openPendingMovementsOf(pendingMovements.value))
  const pendingCount = computed(() => openPendingMovements.value.length)

  function generateFor(rule: RecurringRule, pending: readonly PendingMovement[], today: string) {
    const result = generatePendingMovements(
      { recurringRules: [rule], pendingMovements: [...pending] },
      today,
    )
    return { calendar: result.recurringRules[0] ?? rule, generated: result }
  }

  /** What a rule just written has already due, and its calendar after that if it moves. */
  function generateNew(rule: RecurringRule): [PendingMovement[], RecurringRule | null] {
    const { calendar, generated } = generateFor(rule, pendingMovements.value, resolveToday())
    const before = new Set(pendingMovements.value.map((item) => item.id))
    return [
      generated.pendingMovements.filter((item) => !before.has(item.id)),
      calendarChanged(rule, calendar) ? calendar : null,
    ]
  }

  /**
   * Acceptance reports "guardada" only once the rule, its occurrences and the
   * calendar advance are reconstructible from local storage; the module owns
   * that order and the retries. No remote acknowledgement is awaited.
   */
  async function persistRuleWrite(
    action: 'create' | 'edit',
    rule: RecurringRule,
    pendings: readonly PendingMovement[],
    calendar: RecurringRule | null,
    message: string,
    changes?: RecurringRuleChanges,
  ): Promise<boolean> {
    const outcome = await syncStore.runIntention(
      saveRecurringRule({ action, rule, pendings, calendar, changes }),
      {
        accepted: false,
        ruleId: rule.id,
        intentId: null,
        reason: 'storage',
      },
    )
    if (!outcome.accepted) {
      showToast(outcome.message ?? 'No se pudo guardar el cambio; vuelve a intentarlo.')
      return false
    }
    showToast(message)
    return true
  }

  /**
   * Applies the calendar to every rule and persists one rule write per rule
   * that changed. The pure generator stays in the domain; the module only
   * decides the durable order.
   */
  async function refreshPending(today = resolveToday()): Promise<number> {
    const result = generatePendingMovements(financialStateStore.state, today)
    const beforePendingIds = new Set(pendingMovements.value.map((item) => item.id))
    const newPendings = result.pendingMovements.filter((item) => !beforePendingIds.has(item.id))
    const changedRules = result.recurringRules.filter((rule) => {
      const current = rules.value.find((item) => item.id === rule.id)
      return (
        !current ||
        current.lastExecutionDate !== rule.lastExecutionDate ||
        current.nextOccurrenceDate !== rule.nextOccurrenceDate ||
        newPendings.some((pending) => pending.ruleId === rule.id)
      )
    })
    for (const calendar of changedRules) {
      const current = rules.value.find((item) => item.id === calendar.id)
      if (!current) continue
      const { accepted } = await syncStore.runIntention(
        saveRecurringRule({
          action: 'refresh',
          rule: current,
          pendings: pendingMovementsOfRule(newPendings, calendar.id),
          calendar:
            current.lastExecutionDate !== calendar.lastExecutionDate ||
            current.nextOccurrenceDate !== calendar.nextOccurrenceDate
              ? calendar
              : null,
        }).pipe(Effect.provideService(Unattended, true)),
        { accepted: false, ruleId: calendar.id, intentId: null, reason: 'storage' },
      )
      if (!accepted) syncStore.refreshRulesAgain()
    }
    return result.createdCount
  }

  /**
   * The id of the category a new rule goes to, created if there is none with that name.
   * It is queued before it is shown: a rule cannot hang off a category that the server will
   * never receive.
   */
  async function createCategory(kind: TransactionType, name: string): Promise<string | null> {
    const { category, isNew } = reuseOrCreateCategory(
      financialStateStore.state.categories,
      kind,
      name,
    )
    if (!isNew) return category.id
    const queued = await syncStore.runIntention(
      publishCategoryCreate(category).pipe(Effect.as(true)),
      false,
    )
    if (!queued) return null
    financialStateStore.commitState((draft) => {
      // A render since the queueing may have shown it already.
      if (!draft.categories.some((item) => item.id === category.id)) draft.categories.push(category)
    })
    return category.id
  }

  async function addRule(input: NewRecurringRuleInput): Promise<boolean> {
    const amount = financialStateStore.roundAmount(input.amount)
    if (
      !input.accountId ||
      !(input.categoryId || input.newCategoryName?.trim()) ||
      !input.description.trim() ||
      amount <= 0 ||
      !input.startDate ||
      !isValidSaving(input)
    )
      return false
    const investment = isTrade(input.type)
    if (investment) {
      if (!input.destinationAccountId || !input.instrumentId?.trim()) return false
      if (!financialStateStore.state.instruments.some((item) => item.id === input.instrumentId)) {
        return false
      }
    }
    const categoryId =
      input.categoryId || (await createCategory(input.type, input.newCategoryName ?? ''))
    if (!categoryId) return false
    const rule: RecurringRule = {
      id: uid('rule'),
      type: input.type,
      accountId: input.accountId,
      ...(carriesDestination(input.type) && input.destinationAccountId
        ? { destinationAccountId: input.destinationAccountId }
        : {}),
      categoryId,
      description: input.description.trim(),
      amount,
      ...(investment && input.instrumentId ? { instrumentId: input.instrumentId.trim() } : {}),
      ...(input.side ? { side: input.side } : {}),
      ...(input.units !== undefined ? { units: input.units } : {}),
      ...(input.unitPrice !== undefined ? { unitPrice: input.unitPrice } : {}),
      ...(input.fee !== undefined ? { fee: financialStateStore.roundAmount(input.fee) } : {}),
      ...(input.time ? { time: input.time } : {}),
      frequency: input.frequency,
      interval: Math.max(1, Math.floor(input.interval || 1)),
      startDate: input.startDate,
      endDate: input.endDate || null,
      active: true,
      lastExecutionDate: null,
      nextOccurrenceDate: input.startDate,
    }
    return persistRuleWrite('create', rule, ...generateNew(rule), 'Regla recurrente guardada.')
  }

  /** Changes a rule from its next date on: what it has already generated stays as it is. */
  async function editRule(id: string, edit: RecurringRuleEdit): Promise<boolean> {
    const current = rules.value.find((rule) => rule.id === id)
    const changes =
      current &&
      recurringRuleChanges(current, {
        ...edit,
        amount: financialStateStore.roundAmount(edit.amount),
      })
    if (!changes) return false
    if (Object.keys(changes).length === 0) return true
    const rule = withRuleChanges(current, changes)
    return persistRuleWrite('edit', rule, ...generateNew(rule), 'Cambios guardados.', changes)
  }

  /** Pausing or resuming only changes the rule; what fell due in the pause is not generated. */
  async function toggleRule(id: string, active: boolean): Promise<void> {
    const current = rules.value.find((rule) => rule.id === id)
    if (!current || current.active === active) return
    const outcome = await syncStore.runIntention(
      saveRecurringRule({
        action: 'update',
        rule: active ? resumeRecurringRule(current, resolveToday()) : { ...current, active },
        pendings: [],
        calendar: null,
      }),
      { accepted: false, ruleId: id, intentId: null, reason: 'storage' },
    )
    if (!outcome.accepted) {
      showToast(outcome.message ?? 'El cambio aún no está guardado.')
    }
  }

  /** The server removes a deleted rule's open unfulfilled occurrences; the module owns that order. */
  async function removeRule(id: string): Promise<void> {
    const rule = rules.value.find((item) => item.id === id)
    if (!rule) return
    const outcome = await syncStore.runIntention(removeRecurringRule(rule), {
      accepted: false,
      ruleId: rule.id,
      intentId: null,
      reason: 'storage',
    })
    if (!outcome.accepted) {
      showToast(outcome.message ?? 'La regla aún no se ha podido eliminar.')
    }
  }

  /** What a provider already brought for a pending, as it is about to be confirmed, or null. */
  function importedPurchaseOf(
    pending: PendingMovement,
    edit: Partial<PendingMovementEdit> = {},
  ): Transaction[] | null {
    if (!isTrade(pending.type)) return null
    // Of another account, asset or side, it is not what the rule planned.
    const same = (['type', 'accountId', 'instrumentId', 'side'] as const).every(
      (field) => edit[field] === undefined || edit[field] === pending[field],
    )
    if (!same) return null
    return importedPurchase(
      financialStateStore.transactions,
      pendingMovements.value,
      pending,
      {
        units: edit.units ?? pending.units ?? 0,
        unitPrice: edit.unitPrice ?? pending.unitPrice ?? 0,
        fee: edit.fee ?? pending.fee ?? 0,
      },
      financialStateStore.currency,
    )
  }

  /**
   * «Es la misma»: the server fulfils the pending with what was imported, so nothing is written
   * here nor sent to Stock Events. Fails with what to tell the person.
   */
  async function confirmWithImported(
    pending: PendingMovement,
    imported: readonly Transaction[],
    edit: Partial<PendingMovementEdit> = {},
  ): Promise<void> {
    // The server may not have the pending yet, or may know it by another id.
    await syncStore.flush()
    const current = openPendingMovements.value.find(
      ({ id, ruleId, occurrenceDate }) =>
        id === pending.id ||
        (ruleId === pending.ruleId && occurrenceDate === pending.occurrenceDate),
    )
    const description = edit.description?.trim()
    const month = pending.accountingMonth ?? monthFromISO(pending.occurrenceDate)
    await runClientHttp(
      fulfilOccurrence(
        current?.id ?? pending.id,
        imported.map(({ id }) => id),
        {
          ...(description && description !== pending.description ? { description } : {}),
          ...(edit.categoryId && edit.categoryId !== pending.categoryId
            ? { categoryId: edit.categoryId }
            : {}),
          ...(edit.accountingMonth && edit.accountingMonth !== month
            ? { accountingMonth: edit.accountingMonth }
            : {}),
        },
      ),
    )
    await syncStore.refreshFromServer().catch(() => undefined)
  }

  /**
   * Confirms (optionally after editing) one pending. Resolves once the
   * reservation, the accepted edit and the single movement id are durable in
   * this browser and the optimistic confirmation is shown; the server
   * confirmation may still be in flight and is reported by the intent status.
   * A repeat or a reload reuses the reservation instead of deciding again. A
   * purchase a provider already brought is not written again unless the person
   * says it is another one (`apart`).
   */
  async function confirmPending(
    id: string,
    edit?: Partial<PendingMovementEdit>,
    { apart = false }: { apart?: boolean } = {},
  ): Promise<PendingConfirmationOutcome | { accepted: false; reason: 'imported' }> {
    const pending = openPendingMovements.value.find((item) => item.id === id)
    if (!pending) {
      // Not open: either an accepted reservation is already projected, or the
      // pending was confirmed elsewhere. Reuse the reserved identity if any.
      return syncStore.runIntention(retryPendingConfirmation(id), {
        accepted: false,
        reason: 'storage',
      })
    }
    const imported = importedPurchaseOf(pending, edit)
    if (imported && !apart) return { accepted: false, reason: 'imported' }
    const fields = edit
      ? resolvePendingEdit(pending, edit, financialStateStore.currency)
      : confirmFieldsFromPending(pending)
    if (!fields) return { accepted: false, reason: 'invalid' }
    // #622/#654: una inversión confirmada lleva su cuenta destino y su
    // instrumento del catálogo, obligatorios.
    if (isTrade(fields.type) && (!fields.destinationAccountId || !fields.instrumentId)) {
      return { accepted: false, reason: 'invalid' }
    }
    // A purchase by amount has no units until the person types them.
    if (isTrade(fields.type) && !(fields.units && fields.unitPrice)) {
      return { accepted: false, reason: 'invalid' }
    }
    const now = new Date().toISOString()
    const transaction = {
      ...buildPendingTransaction(fields, uid('tx'), now),
      ...(imported ? { notImported: true } : {}),
    }
    if (transaction.instrumentId && !transaction.symbol) {
      const instrument = financialStateStore.state.instruments.find(
        (item) => item.id === transaction.instrumentId,
      )
      if (instrument?.symbol) transaction.symbol = instrument.symbol
    }
    const outcome = await syncStore.runIntention(
      confirmPendingMovementWrite({
        pendingId: id,
        ruleId: pending.ruleId,
        resolved: fields,
        transaction,
        edited: Boolean(edit),
        pendingUpdatedAt: now,
        pendingVersion: pending.version,
        originalOccurrenceDate: pending.occurrenceDate,
      }),
      { accepted: false, reason: 'storage' },
    )
    // Only the movement that was actually accepted is reported to Stock
    // Events; a repeat reuses the stored one and never re-fires the side effect.
    if (outcome.accepted && outcome.transactionId === transaction.id) {
      void stockEventsStore.syncMovement(transaction, { occurrenceId: id })
    }
    return outcome
  }

  async function editPending(id: string, edit: PendingMovementEdit): Promise<boolean> {
    const pending = openPendingMovements.value.find((item) => item.id === id)
    if (!pending) return false
    const fields = resolvePendingEdit(pending, edit, financialStateStore.currency)
    if (!fields) return false
    const draft = { ...pending, occurrenceDate: fields.occurrenceDate }
    applyPendingEdit(draft, fields, new Date().toISOString())
    const saved = await syncStore.runIntention(savePendingMovementWrite(draft), { accepted: false })
    if (!saved.accepted) {
      showToast('El pendiente aún no está guardado.')
      return false
    }
    showToast('Pendiente actualizado.')
    return true
  }

  /** Skips an open pending, or opens again one just skipped. Returns whether it was saved. */
  async function changePendingStatus(
    id: string,
    from: 'pending' | 'skipped',
    status: 'pending' | 'skipped',
  ): Promise<boolean> {
    const pending = pendingMovements.value.find((item) => item.id === id && item.status === from)
    if (!pending) return false
    const draft = { ...pending, status, updatedAt: new Date().toISOString() }
    const saved = await syncStore.runIntention(savePendingMovementWrite(draft), { accepted: false })
    if (!saved.accepted) showToast('El cambio aún no está guardado.')
    return saved.accepted
  }

  /** Retries the failed/discarded durable writes of one rule. */
  function retryRuleWrite(id: string): Promise<RecurringRuleWriteOutcome> {
    return syncStore.runIntention(retryRecurringRuleWrites(id), {
      accepted: false,
      ruleId: id,
      intentId: null,
      reason: 'invalid',
    })
  }

  /** Discards what is still cancellable without reverting confirmed effects. */
  function discardRuleWrite(id: string): Promise<RecurringRuleWriteDiscard> {
    return syncStore.runIntention(discardRecurringRuleWrites(id), { discarded: false, kept: 0 })
  }

  function ruleWriteStatus(id?: string): Promise<RecurringRuleWriteStatus[]> {
    return syncStore.runIntention(recurringRuleWriteStatuses(id), [])
  }

  return {
    rules,
    /** The engine's today: due dates and labels are measured from it. */
    resolveToday,
    pendingMovements,
    openPendingMovements,
    pendingCount,
    refreshPending,
    addRule,
    editRule,
    toggleRule,
    removeRule,
    importedPurchaseOf,
    confirmWithImported,
    confirmPending,
    retryConfirmation: (id: string) =>
      syncStore.runIntention(retryPendingConfirmation(id), { accepted: false, reason: 'storage' }),
    discardConfirmation: (id: string) =>
      syncStore.runIntention(discardPendingConfirmation(id), {
        discarded: false,
        keptMovement: false,
      }),
    pendingConfirmationStatus: (id: string): Promise<PendingConfirmationStatus | null> =>
      syncStore.runIntention(readPendingConfirmationStatus(id), null),
    editPending,
    skipPending: (id: string) => changePendingStatus(id, 'pending', 'skipped'),
    /** The undo of a skip. */
    reopenPending: (id: string) => changePendingStatus(id, 'skipped', 'pending'),
    retryRuleWrite,
    discardRuleWrite,
    ruleWriteStatus,
  }
})

function resolveToday(): string {
  const candidate =
    typeof window !== 'undefined'
      ? (window as Window & { __FINANCE_TODAY__?: string }).__FINANCE_TODAY__
      : undefined
  return candidate || todayISO()
}
