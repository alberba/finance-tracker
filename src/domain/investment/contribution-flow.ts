import type { Month } from '../../lib/month'
import type { Contribution } from '../model'
import { parseFloatSafe, round2 } from '../../lib/number'

export interface ContributionFlowAllocation {
  accountId: string
  amount: number
}

type UnknownRecord = Record<string, unknown>

export function sanitizeFlowAllocations(list: unknown): ContributionFlowAllocation[] {
  const items = Array.isArray(list) ? list : []
  return items
    .map((item): ContributionFlowAllocation => {
      const candidate: UnknownRecord =
        item && typeof item === 'object' ? (item as UnknownRecord) : {}
      return {
        accountId: String(candidate.accountId || '').trim(),
        amount: round2(parseFloatSafe(candidate.amount, 0)),
      }
    })
    .filter((item) => item.accountId && Number.isFinite(item.amount) && item.amount > 0)
}

export function getFlowFromAllocations(list: unknown): number {
  return round2(sanitizeFlowAllocations(list).reduce((sum, item) => sum + item.amount, 0))
}

export function deriveContributionFlow(contribution: Partial<Contribution>): {
  flow: number
  flowSource: 'allocations' | 'direct'
  allocations: ContributionFlowAllocation[]
} {
  const allocations = sanitizeFlowAllocations(contribution.flowAllocations || [])
  const allocatedFlow = getFlowFromAllocations(allocations)

  if (allocatedFlow > 0) {
    return {
      flow: allocatedFlow,
      flowSource: 'allocations',
      allocations,
    }
  }

  // Sin reparto por cuenta, el flujo es el guardado en la propia aportación:
  // es un flujo directo, no una forma antigua (#612).
  return {
    flow: round2(parseFloatSafe(contribution.flow, parseFloatSafe(contribution.amount, 0))),
    flowSource: 'direct',
    allocations,
  }
}

export function toSnapshotDate(year: number, month: Month): string {
  const day = new Date(year, month, 0).getDate()
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}
