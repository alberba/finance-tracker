import type {
  IntegrationPreview,
  IntegrationPreviewCandidate,
  IntegrationPreviewOperation,
} from '../../lib/integration-types'
import { dateInZone, formatMoney, formatShortDate } from '../../lib/format'

/** Local execution date of a preview operation, when its zone is known. */
export function previewOperationDate(operation: IntegrationPreviewOperation): string {
  return operation.executedAt && operation.timeZone
    ? dateInZone(operation.executedAt, operation.timeZone)
    : operation.executedAt
      ? operation.executedAt.slice(0, 10)
      : ''
}

function recurringProposalText(
  operation: IntegrationPreviewOperation,
  currency: string,
): string | null {
  const proposal = operation.proposals?.find((item) => item.kind === 'recurringOccurrence')
  if (!proposal || proposal.kind !== 'recurringOccurrence') return null
  return `Se vinculará a la ocurrencia recurrente: ${proposal.description?.trim() || 'Ocurrencia recurrente'} (${formatShortDate(proposal.dueDate)}) · ${formatMoney(proposal.plannedAmount, currency)}`
}

/** Human line for one preview operation's automatic/linked/review state (#664). */
export function previewSuggestionText(
  operation: IntegrationPreviewOperation,
  currency = 'EUR',
): string {
  if (operation.alreadyImported || operation.suggestion === 'linked') return 'Ya importado'
  if (operation.suggestion === 'link_occurrence') {
    return recurringProposalText(operation, currency) ?? 'Se vinculará a una ocurrencia recurrente'
  }
  if (operation.compatibility === 'incompatible') {
    return operation.compatibilityReason ?? 'Operación incompatible'
  }
  if (operation.suggestion === 'review' || operation.candidates.length > 0) {
    return operation.reviewReason ?? 'Necesita revisión'
  }
  return 'Nuevo movimiento'
}

/** New to the app but alike a movement of yours: the person chooses create or link. */
export function needsResolution(operation: IntegrationPreviewOperation): boolean {
  return (
    operation.compatibility !== 'incompatible' &&
    !operation.alreadyImported &&
    operation.candidates.length > 0
  )
}

/** Label of one candidate in a resolution select (#664). */
export function previewCandidateText(
  candidate: IntegrationPreviewCandidate,
  currency = 'EUR',
): string {
  const kind =
    candidate.kind === 'recurringOccurrence'
      ? ' · ocurrencia recurrente'
      : candidate.kind === 'manualMovement'
        ? ' · movimiento manual'
        : ''
  const amount = candidate.amount != null ? ` · ${formatMoney(candidate.amount, currency)}` : ''
  return `Vincular: ${candidate.description} (${formatShortDate(candidate.date)})${kind}${amount}`
}

export interface AutomaticPreviewProposal {
  externalId: string
  symbol: string
  date: string
  text: string
}

/** Automatic occurrence proposals the preview will apply without asking (#664). */
export function automaticPreviewProposals(preview: IntegrationPreview): AutomaticPreviewProposal[] {
  return preview.operations.flatMap((operation) => {
    if (operation.suggestion !== 'link_occurrence') return []
    const text = recurringProposalText(operation, operation.currency ?? 'EUR')
    if (!text) return []
    return [
      {
        externalId: operation.externalId,
        symbol: operation.symbol ?? '',
        date: previewOperationDate(operation),
        text,
      },
    ]
  })
}
