import { describe, expect, it } from 'vitest'

import {
  DEFAULT_RECONCILIATION_POLICY,
  RECONCILIATION_POLICY_VERSION,
  importedForOccurrences,
  matchProviderOperation,
  type ManualMovementCandidate,
  type MatchProviderOperation,
  type RecurringOccurrenceCandidate,
} from '../../src/domain/reconciliation'

function operation(overrides: Partial<MatchProviderOperation> = {}): MatchProviderOperation {
  return {
    accountId: 'account-broker',
    executedAt: '2026-03-12T10:00:00.000Z',
    timeZone: 'UTC',
    side: 'buy',
    instrumentId: 'instrument-btc',
    symbol: 'BTC',
    quantity: '2',
    unitPrice: '50',
    fee: '1',
    amount: '101',
    currency: 'EUR',
    ...overrides,
  }
}

function occurrence(
  overrides: Partial<RecurringOccurrenceCandidate> = {},
): RecurringOccurrenceCandidate {
  return {
    id: 'occ-1',
    ruleId: 'rule-1',
    dueDate: '2026-03-10',
    accountId: 'account-broker',
    type: 'investment',
    instrumentId: 'instrument-btc',
    symbol: 'BTC',
    side: 'buy',
    status: 'pending',
    transactionId: null,
    description: 'Compra mensual BTC',
    amount: 50,
    ...overrides,
  }
}

function manual(overrides: Partial<ManualMovementCandidate> = {}): ManualMovementCandidate {
  return {
    id: 'tx-manual',
    type: 'investment',
    accountId: 'account-broker',
    date: '2026-03-12',
    instrumentId: 'instrument-btc',
    symbol: 'BTC',
    side: 'buy',
    amount: 101,
    currency: 'EUR',
    description: 'Compra manual',
    externallyLinked: false,
    occurrenceLinked: false,
    ...overrides,
  }
}

describe('reconciliation matcher (#662)', () => {
  it('links a unique occurrence inside the ±3 day policy window and exports no candidate outside it', () => {
    const due = occurrence({ dueDate: '2026-03-10' })
    expect(RECONCILIATION_POLICY_VERSION).toBe(1)
    expect(DEFAULT_RECONCILIATION_POLICY).toMatchObject({
      version: 1,
      occurrenceWindowDays: 3,
      manualAmountTolerance: 0.02,
    })

    const inside = matchProviderOperation({
      operation: operation({
        executedAt: '2026-03-13T09:00:00.000Z',
        timeZone: 'Europe/Madrid',
      }),
      occurrences: [due],
      manualMovements: [],
    })
    expect(inside.kind).toBe('link_occurrence')
    if (inside.kind === 'link_occurrence') {
      expect(inside.proposal.occurrenceId).toBe('occ-1')
      expect(inside.proposal.distanceDays).toBe(3)
    }

    // 23:30 UTC is already the next local day in Madrid: +4 days is outside.
    const outside = matchProviderOperation({
      operation: operation({
        executedAt: '2026-03-13T23:30:00.000Z',
        timeZone: 'Europe/Madrid',
      }),
      occurrences: [due],
      manualMovements: [],
    })
    expect(outside).toEqual({ kind: 'create' })

    // The window comes from the versioned policy, not from a fixed constant.
    const narrow = matchProviderOperation(
      {
        operation: operation({ executedAt: '2026-03-12T10:00:00.000Z', timeZone: 'UTC' }),
        occurrences: [due],
        manualMovements: [],
      },
      { ...DEFAULT_RECONCILIATION_POLICY, version: 2, occurrenceWindowDays: 1 },
    )
    expect(narrow).toEqual({ kind: 'create' })
  })

  it('clamps each occurrence window at the midpoint with adjacent occurrences of the same rule', () => {
    const earlier = occurrence({ id: 'occ-10', dueDate: '2026-03-10' })
    const later = occurrence({ id: 'occ-12', dueDate: '2026-03-12' })
    const occurrences = [earlier, later]

    // 11 is equidistant from both dues; the boundary belongs to the earlier one.
    const first = matchProviderOperation({
      operation: operation({ executedAt: '2026-03-11T10:00:00.000Z', timeZone: 'UTC' }),
      occurrences,
      manualMovements: [],
    })
    expect(first.kind).toBe('link_occurrence')
    if (first.kind === 'link_occurrence') {
      expect(first.proposal.occurrenceId).toBe('occ-10')
    }

    const second = matchProviderOperation({
      operation: operation({ executedAt: '2026-03-12T10:00:00.000Z', timeZone: 'UTC' }),
      occurrences,
      manualMovements: [],
    })
    expect(second.kind).toBe('link_occurrence')
    if (second.kind === 'link_occurrence') {
      expect(second.proposal.occurrenceId).toBe('occ-12')
    }

    // Two adjacent daily occurrences never both claim the same date.
    const daily = [
      occurrence({ id: 'day-1', dueDate: '2026-03-10' }),
      occurrence({ id: 'day-2', dueDate: '2026-03-11' }),
    ]
    const dailyMatch = matchProviderOperation({
      operation: operation({ executedAt: '2026-03-11T10:00:00.000Z', timeZone: 'UTC' }),
      occurrences: daily,
      manualMovements: [],
    })
    expect(dailyMatch.kind).toBe('link_occurrence')
    if (dailyMatch.kind === 'link_occurrence') {
      expect(dailyMatch.proposal.occurrenceId).toBe('day-2')
    }
  })

  it('requires the same account, canonical instrument or symbol, and side', () => {
    const due = occurrence()
    expect(
      matchProviderOperation({
        operation: operation({ accountId: 'other-account', instrumentId: null, symbol: 'BTC' }),
        occurrences: [due],
        manualMovements: [],
      }),
    ).toEqual({ kind: 'create' })

    // Both have a canonical instrument id: different ids never match by symbol alone.
    expect(
      matchProviderOperation({
        operation: operation({ instrumentId: 'instrument-eth', symbol: 'BTC' }),
        occurrences: [due],
        manualMovements: [],
      }),
    ).toEqual({ kind: 'create' })

    // A symbol-only record matches the candidate's canonical symbol.
    const symbolOnly = matchProviderOperation({
      operation: operation({ instrumentId: null, symbol: ' btc ' }),
      occurrences: [due],
      manualMovements: [],
    })
    expect(symbolOnly.kind).toBe('link_occurrence')

    expect(
      matchProviderOperation({
        operation: operation({ side: 'sell' }),
        occurrences: [due],
        manualMovements: [],
      }),
    ).toEqual({ kind: 'create' })

    expect(
      matchProviderOperation({
        operation: operation({ side: null }),
        occurrences: [due],
        manualMovements: [],
      }),
    ).toMatchObject({ kind: 'incompatible' })
  })

  it('matches a manual movement with the policy tolerance and never auto-links it', () => {
    const candidate = manual()
    const within = matchProviderOperation({
      operation: operation({ amount: '101.02' }),
      occurrences: [],
      manualMovements: [candidate],
    })
    expect(within).toMatchObject({
      kind: 'review',
      proposals: [{ kind: 'manualMovement', transactionId: 'tx-manual' }],
    })
    if (within.kind === 'review') {
      expect(within.reason).toMatch(/movimiento manual/i)
    }

    expect(
      matchProviderOperation({
        operation: operation({ amount: '101.03' }),
        occurrences: [],
        manualMovements: [candidate],
      }),
    ).toEqual({ kind: 'create' })

    expect(
      matchProviderOperation({
        operation: operation({ executedAt: '2026-03-11T10:00:00.000Z', timeZone: 'UTC' }),
        occurrences: [],
        manualMovements: [candidate],
      }),
    ).toEqual({ kind: 'create' })

    expect(
      matchProviderOperation({
        operation: operation(),
        occurrences: [],
        manualMovements: [
          manual({ externallyLinked: true }),
          manual({ id: 'tx-occurrence', occurrenceLinked: true }),
        ],
      }),
    ).toEqual({ kind: 'create' })

    // A recurring occurrence ignores the planned amount.
    const planned = occurrence({ amount: 50 })
    expect(
      matchProviderOperation({
        operation: operation({ amount: '999.99' }),
        occurrences: [planned],
        manualMovements: [],
      }).kind,
    ).toBe('link_occurrence')
  })

  it('sends multiple candidates or a mixed occurrence/manual match to review without choosing', () => {
    const ruleA = occurrence({ id: 'occ-a', ruleId: 'rule-a' })
    const ruleB = occurrence({ id: 'occ-b', ruleId: 'rule-b' })
    const impossible = matchProviderOperation({
      operation: operation(),
      occurrences: [ruleA, ruleB],
      manualMovements: [],
    })
    expect(impossible.kind).toBe('review')
    if (impossible.kind === 'review') {
      expect(impossible.proposals.map((proposal) => proposal.id)).toEqual(['occ-a', 'occ-b'])
    }

    const mixed = matchProviderOperation({
      operation: operation(),
      occurrences: [ruleA],
      manualMovements: [manual()],
    })
    expect(mixed.kind).toBe('review')
    if (mixed.kind === 'review') {
      expect(mixed.proposals.map((proposal) => proposal.kind)).toEqual([
        'recurringOccurrence',
        'manualMovement',
      ])
    }
  })
})

describe('an open occurrence whose purchase had already been imported', () => {
  const bought = (transactionId: string, date: string) => ({
    transactionId,
    operation: operation({ executedAt: `${date}T10:00:00.000Z` }),
  })
  const due = [occurrence({ dueDate: '2026-03-13' })]

  it('takes the one of its due date at once, whatever else was bought that week', () => {
    const imports = [bought('extra', '2026-03-11'), bought('planned', '2026-03-13')]
    expect(importedForOccurrences(imports, due, '2026-03-13')).toEqual([
      { occurrenceId: 'occ-1', transactionId: 'planned' },
    ])
  })

  it('waits for its window to end before taking one of another day: the planned one may come', () => {
    const imports = [bought('extra', '2026-03-11')]
    expect(importedForOccurrences(imports, due, '2026-03-16')).toEqual([])
    expect(importedForOccurrences(imports, due, '2026-03-17')).toEqual([
      { occurrenceId: 'occ-1', transactionId: 'extra' },
    ])
  })

  it('is left to the person when two of them could be it', () => {
    const imports = [bought('one', '2026-03-11'), bought('other', '2026-03-12')]
    expect(importedForOccurrences(imports, due, '2026-04-01')).toEqual([])
  })
})
