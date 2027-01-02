/**
 * Idempotent server-side resolution of a recurring occurrence with a
 * Movement (#657).
 *
 * One occurrence can be fulfilled at most once, with one Movement; the link
 * lives in `pending_movements.transaction_id` and, when the Movement came
 * from an integration, in `movement_links`. This operation owns the whole
 * transition in one database transaction: it resolves the canonical
 * occurrence (materializing it from its rule and due date when needed),
 * accepts an existing Movement or creates/updates one with its operation
 * data (or derives it from a generic external record), links the external
 * record atomically and publishes the resulting rows with their final real
 * versions as sync changes.
 *
 * Repeating the call returns the same canonical ids without new rows or
 * changes. A competing resolution that asks for another Movement leaves the
 * canonical one intact and returns it as a conflict result. Both the
 * provider/integration path and `apply-command` call the same core, so the
 * rows and changes they leave are identical.
 */

import { Effect } from 'effect'
import { transaction, DatabaseError, type Database } from '../../../db/database'
import * as pendingMovementsRepository from '../../../db/repositories/pending-movements'
import type {
  CreatePendingMovementInput,
  PendingMovementRow,
  UpdatePendingMovementInput,
} from '../../../db/repositories/pending-movements'
import * as transactionsRepository from '../../../db/repositories/transactions'
import type {
  CreateTransactionInput,
  InvestmentTradeDetailRow,
  TransactionRow,
  UpdateTransactionInput,
} from '../../../db/repositories/transactions'
import * as recurringRulesRepository from '../../../db/repositories/recurring-rules'
import * as integrationsRepository from '../../../db/repositories/integrations'
import type { MovementLinkRow, ProviderOperationRow } from '../../../db/repositories/integrations'
import { RejectedCommandError } from '../../../db/repositories/shared'
import type { MovementLinkRole } from '../../../domain/integrations/types'
import { isTrade } from '../../../domain/transactions/movement-types'
import { occurrenceTemplateFromRule } from '../../../domain/recurring/pending'
import { computeInvestmentMovement } from '../../../domain/investment/investment-movement'
import { recordSyncChange } from '../sync/record-change'
import { recordReadOnlyChanges } from '../sync/read-only-changes'
import { domainRuleOf } from './rule-template'

export type ResolveOccurrenceStatus = 'applied' | 'noop' | 'conflict' | 'not_found'

export type PublishedTransactionRow = TransactionRow & {
  tradeDetail?: InvestmentTradeDetailRow
}

export interface ResolveOccurrenceExternalRecord {
  providerOperationId: string
  /** Defaults to the external record's own provenance. */
  role?: MovementLinkRole
  reason?: string | null
  confidence?: string | null
  linkedAt?: string
}

export interface ResolveOccurrenceInput {
  /** The occurrence to fulfil, addressed by its identity or by its natural key. */
  occurrenceId?: string
  /** Natural key `(recurringRuleId, dueDate)`; materializes the occurrence if missing. */
  recurringRuleId?: string
  dueDate?: string
  /** Template overrides used only when the occurrence has to be materialized. */
  occurrence?: Partial<CreatePendingMovementInput>
  /** Fields applied to the occurrence while fulfilling it (command path edits). */
  occurrencePatch?: UpdatePendingMovementInput
  /** Optimistic guard; a mismatch returns a conflict without writing. */
  expectedOccurrenceVersion?: number
  /** An already existing Movement to fulfil with. */
  transactionId?: string
  /** Movement data used to create it when it does not exist yet. */
  transaction?: CreateTransactionInput
  /** Patch applied to an existing Movement before fulfilling it. */
  transactionPatch?: UpdateTransactionInput
  /** Generic external record (#659) linked atomically through `movement_links`. */
  externalRecord?: ResolveOccurrenceExternalRecord
}

export interface ResolveOccurrenceResult {
  status: ResolveOccurrenceStatus
  occurrence?: PendingMovementRow
  transaction?: PublishedTransactionRow
  link?: MovementLinkRow
  /** Canonical occurrence id (also present on a conflict result). */
  occurrenceId?: string
  /** Canonical Movement id (also present on a conflict result). */
  transactionId?: string
  createdOccurrence: boolean
  createdTransaction: boolean
  updatedTransaction: boolean
  createdLink: boolean
  /** Last revision published by this call, when it wrote changes. */
  revision?: number
  message?: string
}

/**
 * Wraps a terminal domain rejection the same way the repository layer does:
 * `runWithDb`/`runServer` unwrap the RejectedCommandError from the cause and
 * `apply-command` turns it into a finalized `rejected` outcome.
 */
function rejected(message: string): Effect.Effect<never, DatabaseError> {
  return Effect.fail(new DatabaseError({ cause: new RejectedCommandError(message) }))
}

function baseResult(
  status: ResolveOccurrenceStatus,
  fields: Partial<ResolveOccurrenceResult> = {},
): ResolveOccurrenceResult {
  return {
    status,
    createdOccurrence: false,
    createdTransaction: false,
    updatedTransaction: false,
    createdLink: false,
    ...fields,
  }
}

function canonicalFields(
  occurrence: PendingMovementRow | undefined,
  transactionRow: PublishedTransactionRow | undefined,
  link: MovementLinkRow | undefined,
  transactionId?: string,
): Pick<
  ResolveOccurrenceResult,
  'occurrence' | 'transaction' | 'link' | 'occurrenceId' | 'transactionId'
> {
  const resolvedTransactionId =
    transactionId ?? occurrence?.transactionId ?? transactionRow?.id ?? link?.transactionId
  return {
    ...(occurrence ? { occurrence, occurrenceId: occurrence.id } : {}),
    ...(transactionRow ? { transaction: transactionRow } : {}),
    ...(link ? { link } : {}),
    ...(resolvedTransactionId ? { transactionId: resolvedTransactionId } : {}),
  }
}

function withTradeDetail(
  userId: string,
  row: TransactionRow,
): Effect.Effect<PublishedTransactionRow, DatabaseError, Database> {
  return Effect.gen(function* () {
    const tradeDetail = yield* transactionsRepository.getTradeDetailByTransaction(userId, row.id)
    return { ...row, tradeDetail }
  })
}

function publishedTransaction(
  userId: string,
  id: string,
): Effect.Effect<PublishedTransactionRow | undefined, DatabaseError, Database> {
  return Effect.gen(function* () {
    const row = yield* transactionsRepository.get(userId, id)
    return row ? yield* withTradeDetail(userId, row) : undefined
  })
}

interface OccurrenceFields {
  accountId: string | null
  destinationAccountId: string | null
  categoryId: string | null
  amount: number
  currency: string
  dueDate: string
  accountingMonth: number | null
  type: string | null
  description: string | null
  instrumentId: string | null
  side: string | null
  units: number | null
  unitPrice: number | null
  fee: number | null
  time: string | null
}

function occurrenceFieldsFromRow(row: PendingMovementRow): OccurrenceFields {
  return {
    accountId: row.accountId,
    destinationAccountId: row.destinationAccountId,
    categoryId: row.categoryId,
    amount: row.amount,
    currency: row.currency,
    dueDate: row.dueDate,
    accountingMonth: row.accountingMonth,
    type: row.type,
    description: row.description,
    instrumentId: row.instrumentId,
    side: row.side,
    units: row.units,
    unitPrice: row.unitPrice,
    fee: row.fee,
    time: row.time,
  }
}

function occurrenceFieldsFromInput(input: Partial<CreatePendingMovementInput>): OccurrenceFields {
  return {
    accountId: input.accountId ?? null,
    destinationAccountId: input.destinationAccountId ?? null,
    categoryId: input.categoryId ?? null,
    amount: input.amount ?? 0,
    currency: input.currency ?? '',
    dueDate: input.dueDate ?? '',
    accountingMonth: input.accountingMonth ?? null,
    type: input.type ?? null,
    description: input.description ?? null,
    instrumentId: input.instrumentId ?? null,
    side: input.side ?? null,
    units: input.units ?? null,
    unitPrice: input.unitPrice ?? null,
    fee: input.fee ?? null,
    time: input.time ?? null,
  }
}

function localDateTimeFromInstant(
  instant: string | null | undefined,
  timeZone: string | null | undefined,
): { date?: string; time?: string } {
  if (!instant || !timeZone) return {}
  const millis = Date.parse(instant)
  if (!Number.isFinite(millis)) return {}
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(millis)
    const part = (type: string) => parts.find((entry) => entry.type === type)?.value
    const date = `${part('year')}-${part('month')}-${part('day')}`
    const time = `${part('hour')}:${part('minute')}:${part('second')}`
    return { date, time }
  } catch {
    return {}
  }
}

/**
 * Builds the Movement a compatible external record describes, keeping the
 * occurrence's locally chosen account, category and description.
 */
function movementDataFromExternalRecord(
  fields: OccurrenceFields,
  operation: ProviderOperationRow,
): Effect.Effect<CreateTransactionInput, DatabaseError> {
  return Effect.gen(function* () {
    if (operation.compatibility === 'incompatible') {
      return yield* rejected(
        operation.compatibilityReason || 'El registro externo no es compatible.',
      )
    }
    if (!operation.side) {
      return yield* rejected('El registro externo necesita su lado para crear el movimiento.')
    }
    if (operation.quantity === null || operation.unitPrice === null || operation.fee === null) {
      return yield* rejected(
        'El registro externo no tiene cantidad, precio y comisión para crear el movimiento.',
      )
    }
    const units = Number(operation.quantity)
    const unitPrice = Number(operation.unitPrice)
    const fee = Number(operation.fee)
    if (
      !Number.isFinite(units) ||
      !Number.isFinite(unitPrice) ||
      !Number.isFinite(fee) ||
      units <= 0 ||
      unitPrice <= 0 ||
      fee < 0
    ) {
      return yield* rejected('El registro externo contiene valores de operación no válidos.')
    }
    if (!isTrade(fields.type ?? '')) {
      return yield* rejected('La ocurrencia no es una inversión y no admite una operación.')
    }
    if (!fields.accountId) {
      return yield* rejected('La ocurrencia necesita su cuenta para crear el movimiento.')
    }
    if (!fields.destinationAccountId) {
      return yield* rejected('La ocurrencia necesita su cuenta de inversión destino.')
    }
    const instrumentId = operation.instrumentId ?? fields.instrumentId
    if (!instrumentId) {
      return yield* rejected('El registro externo necesita su instrumento.')
    }
    const currency = operation.currency || fields.currency
    if (!currency) {
      return yield* rejected('El registro externo necesita su divisa.')
    }
    const computed = computeInvestmentMovement({
      side: operation.side,
      symbol: operation.symbol ?? '',
      units,
      unitPrice,
      fee,
      currency,
    })
    const local = localDateTimeFromInstant(operation.executedAt, operation.timeZone)
    return {
      accountId: fields.accountId,
      categoryId: fields.categoryId,
      destinationAccountId: fields.destinationAccountId,
      type: 'investment',
      date: local.date ?? fields.dueDate,
      time: local.time ?? fields.time,
      description: fields.description?.trim() || computed.description,
      amount: computed.signedAmount,
      currency,
      declared: false,
      accountingMonth: fields.accountingMonth,
      operation: {
        instrumentId,
        side: operation.side,
        units: computed.normalizedUnits,
        unitPrice: computed.normalizedUnitPrice,
        fee: computed.normalizedFee,
      },
    }
  })
}

function movementLinkInput(
  operation: ProviderOperationRow,
  transactionId: string,
  external: ResolveOccurrenceExternalRecord,
) {
  return {
    provider: operation.provider,
    connectionId: operation.connectionId,
    providerOperationId: operation.id,
    transactionId,
    ...(external.role ? { role: external.role } : {}),
    reason: external.reason ?? null,
    confidence: external.confidence ?? null,
    ...(external.linkedAt ? { linkedAt: external.linkedAt } : {}),
  }
}

type OccurrenceTarget =
  | { kind: 'existing'; occurrence: PendingMovementRow }
  | {
      kind: 'missing'
      occurrenceId?: string
      recurringRuleId: string
      dueDate: string
      template: CreatePendingMovementInput
    }

function mergeDefined(
  base: Record<string, unknown>,
  patch: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const next = { ...base }
  if (!patch) return next
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) next[key] = value
  }
  return next
}

function loadOccurrenceTarget(
  userId: string,
  input: ResolveOccurrenceInput,
): Effect.Effect<OccurrenceTarget | undefined, DatabaseError, Database> {
  return Effect.gen(function* () {
    if (input.occurrenceId) {
      const existing = yield* pendingMovementsRepository.get(userId, input.occurrenceId)
      if (existing) return { kind: 'existing', occurrence: existing } as OccurrenceTarget
    }
    const ruleId = input.recurringRuleId ?? input.occurrence?.recurringRuleId ?? null
    const dueDate = input.dueDate ?? input.occurrence?.dueDate ?? null
    if (!ruleId || !dueDate) {
      if (input.occurrenceId) return undefined
      return yield* rejected('La ocurrencia necesita su regla y fecha.')
    }
    const canonical = yield* pendingMovementsRepository.findByNaturalKey(userId, ruleId, dueDate)
    if (canonical) return { kind: 'existing', occurrence: canonical } as OccurrenceTarget
    const rule = yield* recurringRulesRepository.get(userId, ruleId)
    if (!rule) {
      return yield* rejected('La regla recurrente indicada no existe o no pertenece al usuario.')
    }
    const base = {
      ...occurrenceTemplateFromRule(domainRuleOf(rule), dueDate),
      currency: rule.currency,
    }
    const merged = mergeDefined(
      base as Record<string, unknown>,
      input.occurrence as Record<string, unknown> | undefined,
    )
    const template = {
      ...merged,
      recurringRuleId: ruleId,
      dueDate,
      ...(input.occurrenceId ? { id: input.occurrenceId } : {}),
    } as unknown as CreatePendingMovementInput
    return {
      kind: 'missing',
      occurrenceId: input.occurrenceId,
      recurringRuleId: ruleId,
      dueDate,
      template,
    }
  })
}

function resolveConfirmedOccurrence(
  userId: string,
  occurrence: PendingMovementRow,
  input: ResolveOccurrenceInput,
): Effect.Effect<ResolveOccurrenceResult, DatabaseError, Database> {
  return Effect.gen(function* () {
    const canonicalId = occurrence.transactionId
    const requestedId = input.transactionId ?? input.transaction?.id
    if (!canonicalId) {
      if (requestedId || input.transaction) {
        return baseResult('conflict', {
          ...canonicalFields(occurrence, undefined, undefined),
          message: 'La ocurrencia ya está cumplida.',
        })
      }
      return baseResult('noop', canonicalFields(occurrence, undefined, undefined))
    }
    const canonicalTransaction = yield* publishedTransaction(userId, canonicalId)
    const canonicalLink = yield* integrationsRepository.getMovementLinkByTransactionId(
      userId,
      canonicalId,
    )
    if (requestedId && requestedId !== canonicalId) {
      return baseResult('conflict', {
        ...canonicalFields(occurrence, canonicalTransaction, canonicalLink, canonicalId),
        message: 'La ocurrencia ya está cumplida con otro movimiento.',
      })
    }
    if (!canonicalTransaction) {
      return baseResult('not_found', {
        ...canonicalFields(occurrence, undefined, canonicalLink, canonicalId),
        message: 'El movimiento de la ocurrencia no existe.',
      })
    }
    if (!input.externalRecord) {
      return baseResult(
        'noop',
        canonicalFields(occurrence, canonicalTransaction, canonicalLink, canonicalId),
      )
    }
    const operation = yield* integrationsRepository.getProviderOperation(
      userId,
      input.externalRecord.providerOperationId,
    )
    if (!operation) {
      return yield* rejected('El registro externo indicado no existe o no pertenece al usuario.')
    }
    const operationLink = yield* integrationsRepository.getMovementLinkByProviderOperationId(
      userId,
      operation.id,
    )
    if (operationLink) {
      if (operationLink.transactionId !== canonicalId) {
        return baseResult('conflict', {
          ...canonicalFields(occurrence, canonicalTransaction, canonicalLink, canonicalId),
          message: 'El registro externo ya está vinculado a otro movimiento.',
        })
      }
      return baseResult(
        'noop',
        canonicalFields(occurrence, canonicalTransaction, operationLink, canonicalId),
      )
    }
    if (canonicalLink) {
      return baseResult('conflict', {
        ...canonicalFields(occurrence, canonicalTransaction, canonicalLink, canonicalId),
        message: 'El movimiento ya tiene un registro externo vinculado.',
      })
    }
    const link = yield* integrationsRepository.createMovementLink(
      userId,
      movementLinkInput(operation, canonicalId, input.externalRecord),
    )
    const revision = yield* recordReadOnlyChanges(userId, [
      { entityType: 'movementLink', entityId: link.id, changeType: 'create', payload: link },
    ])
    return baseResult('applied', {
      ...canonicalFields(occurrence, canonicalTransaction, link, canonicalId),
      createdLink: true,
      revision,
    })
  })
}

/**
 * Core of `resolveOccurrence` for callers that already own a database
 * transaction (for example `apply-command`, whose command result and writes
 * commit together).
 */
export function resolveOccurrenceWithinTransaction(
  userId: string,
  input: ResolveOccurrenceInput,
): Effect.Effect<ResolveOccurrenceResult, DatabaseError, Database> {
  return Effect.gen(function* () {
    const target = yield* loadOccurrenceTarget(userId, input)
    if (!target) {
      return baseResult('not_found', {
        ...(input.occurrenceId ? { occurrenceId: input.occurrenceId } : {}),
        message: 'Entidad no encontrada.',
      })
    }
    if (target.kind === 'existing') {
      const occurrence = target.occurrence
      if (
        input.expectedOccurrenceVersion !== undefined &&
        occurrence.version !== input.expectedOccurrenceVersion
      ) {
        return baseResult('conflict', {
          ...canonicalFields(occurrence, undefined, undefined),
          message: 'La versión base no coincide con la versión actual del servidor.',
        })
      }
      if (occurrence.status === 'confirmed') {
        return yield* resolveConfirmedOccurrence(userId, occurrence, input)
      }
      if (occurrence.status !== 'pending') {
        return baseResult('conflict', {
          ...canonicalFields(occurrence, undefined, undefined),
          message: 'La ocurrencia no está pendiente.',
        })
      }
    }

    let providerOperation: ProviderOperationRow | undefined
    let providerLink: MovementLinkRow | undefined
    if (input.externalRecord) {
      const operation = yield* integrationsRepository.getProviderOperation(
        userId,
        input.externalRecord.providerOperationId,
      )
      if (!operation) {
        return yield* rejected('El registro externo indicado no existe o no pertenece al usuario.')
      }
      providerOperation = operation
      providerLink = yield* integrationsRepository.getMovementLinkByProviderOperationId(
        userId,
        operation.id,
      )
    }

    const existingOccurrence = target.kind === 'existing' ? target.occurrence : undefined
    const fields =
      target.kind === 'existing'
        ? occurrenceFieldsFromRow(target.occurrence)
        : occurrenceFieldsFromInput(target.template)
    const explicitTransactionId = input.transactionId ?? input.transaction?.id

    let existingTransaction: TransactionRow | undefined
    let transactionCreateData: CreateTransactionInput | undefined
    let transactionUpdate:
      { id: string; patch: UpdateTransactionInput; expectedVersion: number } | undefined
    let linkExisting: MovementLinkRow | undefined = providerLink
    let linkToCreate = false

    if (providerLink) {
      if (explicitTransactionId && explicitTransactionId !== providerLink.transactionId) {
        const canonicalTransaction = yield* publishedTransaction(userId, providerLink.transactionId)
        return baseResult('conflict', {
          ...canonicalFields(
            existingOccurrence,
            canonicalTransaction,
            providerLink,
            providerLink.transactionId,
          ),
          message: 'El registro externo ya está vinculado a otro movimiento.',
        })
      }
      const linked = yield* transactionsRepository.get(userId, providerLink.transactionId)
      if (!linked) {
        return yield* rejected('El movimiento vinculado al registro externo no existe.')
      }
      existingTransaction = linked
    } else if (explicitTransactionId) {
      const existing = yield* transactionsRepository.get(userId, explicitTransactionId)
      if (existing) {
        if (input.externalRecord) {
          const transactionLink = yield* integrationsRepository.getMovementLinkByTransactionId(
            userId,
            existing.id,
          )
          if (transactionLink && transactionLink.providerOperationId !== providerOperation?.id) {
            return yield* rejected('El movimiento ya tiene un registro externo vinculado.')
          }
        }
        existingTransaction = existing
        if (input.transactionPatch) {
          transactionUpdate = {
            id: existing.id,
            patch: input.transactionPatch,
            expectedVersion: existing.version,
          }
        }
      } else if (input.transaction) {
        if (
          input.transactionId &&
          input.transaction.id &&
          input.transactionId !== input.transaction.id
        ) {
          return yield* rejected('El movimiento indicado no existe o no pertenece al usuario.')
        }
        transactionCreateData = {
          ...input.transaction,
          id: input.transaction.id ?? explicitTransactionId,
        }
      } else {
        return yield* rejected('El movimiento indicado no existe o no pertenece al usuario.')
      }
    } else if (input.transaction) {
      transactionCreateData = input.transaction
    } else if (input.transactionPatch) {
      return yield* rejected('La resolución necesita el movimiento que actualizar.')
    } else if (existingOccurrence?.transactionId) {
      const existing = yield* transactionsRepository.get(userId, existingOccurrence.transactionId)
      if (!existing) {
        return yield* rejected('El movimiento indicado no existe o no pertenece al usuario.')
      }
      existingTransaction = existing
    } else if (providerOperation) {
      transactionCreateData = yield* movementDataFromExternalRecord(fields, providerOperation)
    } else {
      return yield* rejected('La ocurrencia necesita un movimiento para cumplirse.')
    }

    if (input.externalRecord && providerOperation && !providerLink) {
      if (existingTransaction) {
        const transactionLink = yield* integrationsRepository.getMovementLinkByTransactionId(
          userId,
          existingTransaction.id,
        )
        if (transactionLink && transactionLink.providerOperationId !== providerOperation.id) {
          return yield* rejected('El movimiento ya tiene un registro externo vinculado.')
        }
        if (transactionLink) {
          linkExisting = transactionLink
        } else {
          linkToCreate = true
        }
      } else if (transactionCreateData) {
        linkToCreate = true
      }
    }

    let transactionRow: TransactionRow | undefined = existingTransaction
    let createdTransaction = false
    let updatedTransaction = false
    if (transactionCreateData) {
      transactionRow = yield* transactionsRepository.create(userId, transactionCreateData)
      createdTransaction = true
    } else if (transactionUpdate && transactionRow) {
      const updated = yield* transactionsRepository.update(
        userId,
        transactionUpdate.id,
        transactionUpdate.patch,
        transactionUpdate.expectedVersion,
      )
      if (!updated) {
        return yield* rejected('El movimiento cambió mientras se aplicaba la resolución.')
      }
      transactionRow = updated
      updatedTransaction = true
    }
    if (!transactionRow) {
      return yield* rejected('La ocurrencia necesita un movimiento para cumplirse.')
    }

    let link: MovementLinkRow | undefined = linkExisting
    let createdLink = false
    if (linkToCreate && providerOperation && input.externalRecord) {
      link = yield* integrationsRepository.createMovementLink(
        userId,
        movementLinkInput(providerOperation, transactionRow.id, input.externalRecord),
      )
      createdLink = true
    }

    let occurrence: PendingMovementRow
    let createdOccurrence = false
    let updatedOccurrence = false
    if (target.kind === 'missing') {
      const ensured = yield* pendingMovementsRepository.ensure(userId, {
        ...target.template,
        status: 'confirmed',
        transactionId: transactionRow.id,
      })
      if (!ensured.created || ensured.occurrence.transactionId !== transactionRow.id) {
        return yield* rejected('No se pudo cumplir la ocurrencia.')
      }
      occurrence = ensured.occurrence
      createdOccurrence = true
    } else {
      const updated = yield* pendingMovementsRepository.update(
        userId,
        target.occurrence.id,
        {
          ...(input.occurrencePatch ?? {}),
          status: 'confirmed',
          transactionId: transactionRow.id,
        },
        input.expectedOccurrenceVersion ?? target.occurrence.version,
      )
      if (!updated) {
        return yield* rejected('La ocurrencia cambió mientras se aplicaba la resolución.')
      }
      occurrence = updated
      updatedOccurrence = true
    }

    const finalTransaction = yield* withTradeDetail(userId, transactionRow)
    let revision: number | undefined
    if (createdTransaction || updatedTransaction) {
      revision = yield* recordSyncChange(userId, {
        entityType: 'transaction',
        entityId: transactionRow.id,
        changeType: createdTransaction ? 'create' : 'update',
        payload: finalTransaction,
        audit: true,
      })
    }
    if (createdOccurrence || updatedOccurrence) {
      revision = yield* recordSyncChange(userId, {
        entityType: 'pendingMovement',
        entityId: occurrence.id,
        changeType: createdOccurrence ? 'create' : 'update',
        payload: occurrence,
        audit: true,
      })
    }
    if (createdLink && link) {
      revision = yield* recordReadOnlyChanges(userId, [
        { entityType: 'movementLink', entityId: link.id, changeType: 'create', payload: link },
      ])
    }

    return baseResult('applied', {
      ...canonicalFields(occurrence, finalTransaction, link, transactionRow.id),
      createdOccurrence,
      createdTransaction,
      updatedTransaction,
      createdLink,
      ...(revision !== undefined ? { revision } : {}),
    })
  })
}

/**
 * Fulfils an occurrence with one Movement in a single atomic transaction and
 * publishes the resulting rows as sync changes.
 */
export function resolveOccurrence(
  userId: string,
  input: ResolveOccurrenceInput,
): Effect.Effect<ResolveOccurrenceResult, DatabaseError, Database> {
  return transaction(resolveOccurrenceWithinTransaction(userId, input))
}
