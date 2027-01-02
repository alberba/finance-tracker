import {
  formatDecimal,
  formatMoney,
  formatShortDate,
  formatTime,
  formatUnitPrice,
} from '../../../lib/format'
import type {
  ReconciliationLinkedMovement,
  ReconciliationReview,
  ReconciliationReviewDecision,
  ProviderOperation,
} from '../../../domain/integrations/types'
import { mergedDescription, RECONCILIATION_REASONS } from '../../../domain/reconciliation'
import type { ReconciliationProposal } from '../../../domain/reconciliation/types'
import type { State } from '../../../domain/model'
import { providerDisplayName } from '../../providers'

// Presentation of the reconciliation inbox (#664): each pending external
// record with its operation facts and its candidate occurrences/movements.
// Pure; the store and the component only paint these values.

export interface ReconciliationCandidateView {
  id: string
  kind: 'recurringOccurrence' | 'manualMovement'
  title: string
  detail: string
  actionLabel: string
  decision: ReconciliationReviewDecision
}

export interface ReconciliationFieldView {
  label: string
  value: string
}

export interface ReconciliationReviewView {
  id: string
  providerId: string
  providerName: string
  title: string
  dateLabel: string
  /** Why it waits, by the candidates left; null when it was a match and none is. */
  reason: string | null
  /** «0,01 BTC por 501,25 €». */
  figures: string
  /** What waits behind «Detalle». */
  fields: ReconciliationFieldView[]
  candidates: ReconciliationCandidateView[]
  createDecision: ReconciliationReviewDecision
  /** Set when the operation already has its Movement: it can only be kept. */
  linked: ReconciliationLinkedView | null
}

export interface ReconciliationLinkedView {
  title: string
  detail: string
  actionLabel: string
  decision: ReconciliationReviewDecision
}

/** A movement written by hand that may be the one a provider brought. */
export interface PossibleTwinView {
  movementId: string
  operationId: string
  providerName: string
  title: string
  dateLabel: string
  /** What tells one from the other: the name it was given and, if they differ, both figures. */
  detail: string
  /** What «Es la misma» leaves, said before pressing it: there is no undo. */
  outcome: string
}

export function possibleTwinViews(
  state: Pick<State, 'connectionAttention' | 'transactions' | 'currency'>,
): PossibleTwinView[] {
  const byId = new Map(state.transactions.map((movement) => [movement.id, movement]))
  return state.connectionAttention.flatMap(({ provider, twins }) =>
    twins.flatMap(({ movementId, importedId }) => {
      const movement = byId.get(movementId)
      const imported = byId.get(importedId)
      const operationId = imported?.provenance?.providerOperationId
      if (!movement || movement.notImported || !imported || !operationId) return []
      const name = providerDisplayName(provider)
      const figures = (of: typeof movement) =>
        [
          `${formatDecimal(of.units ?? 0)} ${of.symbol ?? ''}`.trim(),
          formatMoney(Math.abs(of.amount), of.movementCurrency || state.currency),
        ].join(' por ')
      const { kept, lost } = mergedDescription(movement, imported, imported.symbol ?? '')
      const [written, brought] = [figures(movement), figures(imported)]
      return [
        {
          movementId,
          operationId,
          providerName: name,
          title: `${movement.side === 'sell' ? 'Venta' : 'Compra'} ${movement.symbol ?? ''}`.trim(),
          dateLabel: formatShortDate(movement.date),
          detail: [
            movement.description,
            written === brought ? written : `${written} a mano, ${brought} en ${name}`,
          ]
            .filter(Boolean)
            .join(' · '),
          outcome: `Si es la misma, queda «${kept}» con las cifras de ${name}${lost ? ` y se pierde «${lost}»` : ''}.`,
        },
      ]
    }),
  )
}

function ruleNameFor(
  proposal: Extract<ReconciliationProposal, { kind: 'recurringOccurrence' }>,
  state: Pick<State, 'recurringRules' | 'pendingMovements'>,
): string {
  const rule = proposal.ruleId
    ? state.recurringRules.find((item) => item.id === proposal.ruleId)
    : undefined
  if (rule?.description) return rule.description
  const occurrence = state.pendingMovements.find((item) => item.id === proposal.occurrenceId)
  if (occurrence?.ruleSnapshot) {
    try {
      const parsed = JSON.parse(occurrence.ruleSnapshot) as { name?: unknown; id?: unknown }
      if (typeof parsed.name === 'string' && parsed.name.trim()) return parsed.name.trim()
      if (typeof parsed.id === 'string' && parsed.id) return parsed.id
    } catch {
      // Fall through to the generic label.
    }
  }
  return proposal.description?.trim() || 'Regla recurrente'
}

function operationDateLabel(operation: ProviderOperation): string {
  if (!operation.executedAt) return 'Fecha desconocida'
  if (!operation.timeZone) return formatShortDate(operation.executedAt.slice(0, 10))
  try {
    const time = formatTime(operation.executedAt, operation.timeZone)
    // The local execution date is derived from the instant and its zone.
    const date = new Intl.DateTimeFormat('sv-SE', { timeZone: operation.timeZone }).format(
      Date.parse(operation.executedAt),
    )
    return `${formatShortDate(date)}, ${time}`
  } catch {
    return formatShortDate(operation.executedAt.slice(0, 10))
  }
}

function operationFields(
  operation: ProviderOperation,
  currency: string,
): ReconciliationFieldView[] {
  const fields: ReconciliationFieldView[] = []
  if (operation.unitPrice != null) {
    fields.push({ label: 'Precio unitario', value: formatUnitPrice(operation.unitPrice, currency) })
  }
  if (operation.fee != null) {
    fields.push({ label: 'Comisión', value: formatMoney(operation.fee, currency) })
  }
  if (operation.externalId) fields.push({ label: 'Identificador', value: operation.externalId })
  return fields
}

function operationFigures(operation: ProviderOperation, symbol: string, currency: string): string {
  return [
    operation.quantity == null ? '' : `${formatDecimal(operation.quantity)} ${symbol}`.trim(),
    operation.amount == null ? '' : formatMoney(operation.amount, currency),
  ]
    .filter(Boolean)
    .join(' por ')
}

const MATCH_REASONS: readonly string[] = Object.values(RECONCILIATION_REASONS)

/** The reason is stored when the operation arrives; the candidates are the ones left now. */
function reviewReason({ reason, proposals }: ReconciliationReview): string | null {
  if (!reason) return 'Operación pendiente de revisión.'
  if (!MATCH_REASONS.includes(reason)) return reason
  if (proposals.length > 1) return RECONCILIATION_REASONS.ambiguous
  if (proposals.length === 0) return null
  return proposals[0].kind === 'manualMovement'
    ? RECONCILIATION_REASONS.manualMovement
    : 'Coincide con una ocurrencia recurrente.'
}

function candidateView(
  proposal: ReconciliationProposal,
  operation: ProviderOperation,
  state: Pick<State, 'instruments' | 'currency' | 'recurringRules' | 'pendingMovements'>,
): ReconciliationCandidateView {
  const currency = operation.currency || state.currency || 'EUR'
  const operationAmount = operation.amount == null ? null : formatMoney(operation.amount, currency)
  if (proposal.kind === 'recurringOccurrence') {
    const ruleName = ruleNameFor(proposal, state)
    const planned = formatMoney(proposal.plannedAmount, currency)
    const date = formatShortDate(proposal.dueDate)
    const description = proposal.description?.trim()
    return {
      id: proposal.occurrenceId,
      kind: 'recurringOccurrence',
      title: `Ocurrencia recurrente · ${ruleName}`,
      // The card already shows the operation's amount, and the title the rule.
      detail: [
        ...(description && description !== ruleName ? [description] : []),
        `vence ${date}`,
        ...(planned === operationAmount ? [] : [`planificado ${planned}`]),
      ].join(' · '),
      actionLabel: `Vincular a la ocurrencia de ${ruleName} del ${date}`,
      decision: { kind: 'linkOccurrence', occurrenceId: proposal.occurrenceId },
    }
  }
  const description = proposal.description?.trim() || 'Movimiento manual'
  const date = formatShortDate(proposal.date)
  const amount = formatMoney(proposal.amount, proposal.currency || currency)
  return {
    id: proposal.transactionId,
    kind: 'manualMovement',
    title: `Movimiento manual · ${description}`,
    detail: amount === operationAmount ? date : `${date} · ${amount}`,
    actionLabel: `Vincular al movimiento ${description} del ${date}`,
    decision: { kind: 'linkMovement', transactionId: proposal.transactionId },
  }
}

function linkedView(movement: ReconciliationLinkedMovement): ReconciliationLinkedView {
  const title = movement.description?.trim() || 'Movimiento'
  const date = formatShortDate(movement.date)
  return {
    title,
    detail: `${date} · ${formatMoney(movement.amount, movement.currency)}`,
    actionLabel: `Mantener el movimiento ${title} del ${date}`,
    decision: { kind: 'linkMovement', transactionId: movement.transactionId },
  }
}

/** Pending reviews as the inbox lists them, newest operation first. */
export function reconciliationReviewViews(
  reviews: readonly ReconciliationReview[],
  state: Pick<State, 'instruments' | 'currency' | 'recurringRules' | 'pendingMovements'>,
): ReconciliationReviewView[] {
  return reviews.map((review) => {
    const operation = review.operation
    const instrument = operation.instrumentId
      ? state.instruments.find((item) => item.id === operation.instrumentId)
      : undefined
    const symbol = operation.symbol || instrument?.symbol || ''
    const currency = operation.currency || state.currency || 'EUR'
    const side =
      operation.side === 'buy' ? 'Compra' : operation.side === 'sell' ? 'Venta' : 'Operación'
    return {
      id: operation.id,
      providerId: operation.provider,
      providerName: providerDisplayName(operation.provider),
      title: `${side} ${symbol}`.trim(),
      dateLabel: operationDateLabel(operation),
      reason: reviewReason(review),
      figures: operationFigures(operation, symbol, currency),
      fields: operationFields(operation, currency),
      candidates: review.proposals.map((proposal) => candidateView(proposal, operation, state)),
      createDecision: { kind: 'create' },
      linked: review.linkedMovement ? linkedView(review.linkedMovement) : null,
    }
  })
}
