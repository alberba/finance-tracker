import { describe, expect, it } from 'vitest'
import {
  deriveContributionFlow,
  sanitizeFlowAllocations,
} from '../../src/domain/investment/contribution-flow'

describe('contribution-flow helpers', () => {
  it('deriva flow desde allocations y redondea', () => {
    const allocations = sanitizeFlowAllocations([
      { accountId: 'myinvestor', amount: 10.105 },
      { accountId: 'trading-212', amount: '5,239' },
      { accountId: '', amount: 9 },
      { accountId: 'trade-republic', amount: -1 },
    ])

    expect(allocations).toEqual([
      { accountId: 'myinvestor', amount: 10.11 },
      { accountId: 'trading-212', amount: 5.24 },
    ])

    const derived = deriveContributionFlow({
      flow: 999,
      flowAllocations: allocations,
    })
    expect(derived.flowSource).toBe('allocations')
    expect(derived.flow).toBe(15.35)
  })

  it('mantiene el flujo directo cuando no hay allocations', () => {
    const derived = deriveContributionFlow({
      flow: 123.45,
      amount: 120,
      flowAllocations: [],
    })

    expect(derived.flowSource).toBe('direct')
    expect(derived.flow).toBe(123.45)
  })
})
