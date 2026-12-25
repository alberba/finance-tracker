/**
 * Pure reconciliation contract (#662).
 *
 * Provider-agnostic: an external record has already been translated into
 * these canonical fields by its adapter. Nothing here knows a provider name,
 * a transport or the current clock; the matcher only compares the record with
 * the user's open occurrences and unlinked manual movements.
 */

export type ReconciliationSide = 'buy' | 'sell'

/** Canonical external operation as the matcher sees it (decimals as strings). */
export interface MatchProviderOperation {
  /** Local account of the connection the record belongs to. */
  accountId: string | null
  executedAt: string | null
  timeZone: string | null
  side: string | null
  instrumentId: string | null
  symbol: string | null
  quantity: string | null
  unitPrice: string | null
  fee: string | null
  amount: string | null
  currency: string | null
}

/** A materialized recurring occurrence (`pending_movements`), whatever its status. */
export interface RecurringOccurrenceCandidate {
  id: string
  ruleId: string | null
  dueDate: string
  accountId: string | null
  type: string | null
  instrumentId: string | null
  symbol: string | null
  side: string | null
  status: string
  transactionId: string | null
  description: string | null
  amount: number
}

/** An investment Movement, flagged with its provenance links so only manual ones match. */
export interface ManualMovementCandidate {
  id: string
  type: string
  accountId: string | null
  date: string
  instrumentId: string | null
  symbol: string | null
  side: string | null
  amount: number
  currency: string | null
  description: string | null
  externallyLinked: boolean
  occurrenceLinked: boolean
}

export interface RecurringOccurrenceProposal {
  kind: 'recurringOccurrence'
  id: string
  occurrenceId: string
  ruleId: string | null
  dueDate: string
  /** Natural days between the occurrence due date and the operation execution date. */
  distanceDays: number
  transactionId: string | null
  accountId: string | null
  instrumentId: string | null
  symbol: string | null
  side: ReconciliationSide
  plannedAmount: number
  description: string | null
}

export interface ManualMovementProposal {
  kind: 'manualMovement'
  id: string
  transactionId: string
  date: string
  accountId: string | null
  instrumentId: string | null
  symbol: string | null
  side: ReconciliationSide
  amount: number
  currency: string | null
  description: string | null
}

export type ReconciliationProposal = RecurringOccurrenceProposal | ManualMovementProposal

export interface ReconciliationMatchInput {
  operation: MatchProviderOperation
  occurrences: readonly RecurringOccurrenceCandidate[]
  manualMovements: readonly ManualMovementCandidate[]
}

export type ReconciliationMatchResult =
  | { kind: 'incompatible'; reason: string }
  | {
      kind: 'link_occurrence'
      proposal: RecurringOccurrenceProposal
      proposals: readonly ReconciliationProposal[]
    }
  | { kind: 'create' }
  | {
      kind: 'review'
      reason: string
      proposals: readonly ReconciliationProposal[]
    }

export const RECONCILIATION_REASONS = {
  manualMovement: 'Coincide con un movimiento manual sin vínculo externo.',
  ambiguous: 'Coincide con varios candidatos.',
} as const

/** Why a movement link exists, as stored in its `reason`. */
export const LINK_REASON = {
  recurringOccurrence: 'Ocurrencia recurrente',
  manualMovement: 'Movimiento manual',
  imported: 'Importación',
  explicitOccurrence: 'Ocurrencia recurrente (resolución explícita)',
  explicitMovement: 'Movimiento manual (resolución explícita)',
} as const
