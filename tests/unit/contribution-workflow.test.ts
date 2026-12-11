import { describe, expect, it } from 'vitest'
import {
  deriveContributionFlow,
  findLiquidityTargets,
  sanitizeFlowAllocations,
} from '../../src/scripts/contribution-workflow'

describe('contribution-workflow helpers', () => {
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

  it('encuentra cuentas objetivo con tolerancia de nombre', () => {
    const result = findLiquidityTargets([
      { id: 'acc-1', kind: 'cash', name: 'MyInvestor', openingBalance: 0 },
      { id: 'acc-2', kind: 'cash', name: 'Trading212', openingBalance: 0 },
      { id: 'acc-3', kind: 'cash', name: 'Trade Republic', openingBalance: 0 },
    ])

    expect(result.missing).toEqual([])
    expect(result.matched.map((account) => account.id)).toEqual(['acc-1', 'acc-2', 'acc-3'])
  })

  it('respeta la configuración explícita de cuentas de liquidez', () => {
    const result = findLiquidityTargets(
      [
        { id: 'acc-1', kind: 'cash', name: 'MyInvestor', openingBalance: 0 },
        { id: 'acc-2', kind: 'cash', name: 'Trading212', openingBalance: 0 },
        { id: 'acc-3', kind: 'cash', name: 'Trade Republic', openingBalance: 0 },
      ],
      ['acc-2', 'acc-1'],
    )

    expect(result.missing).toEqual([])
    expect(result.matched.map((account) => account.id)).toEqual(['acc-2', 'acc-1'])
  })

  it('deriva el flujo directo cuando no hay allocations y el de allocations cuando las hay', () => {
    const direct = deriveContributionFlow({ flow: 50, amount: 50, flowAllocations: [] })
    expect(direct.flowSource).toBe('direct')
    expect(direct.flow).toBe(50)

    const allocation = deriveContributionFlow({
      flow: 0,
      amount: 0,
      flowAllocations: [{ accountId: 'myinvestor', amount: 80 }],
    })
    expect(allocation.flowSource).toBe('allocations')
    expect(allocation.flow).toBe(80)
    expect(allocation.allocations).toEqual([{ accountId: 'myinvestor', amount: 80 }])
  })
})
