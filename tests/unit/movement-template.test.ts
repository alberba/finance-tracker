import { describe, expect, it } from 'vitest'

import type { ResolvedPendingEdit } from '../../src/domain/recurring/pending'
import {
  buildMovementCommandData,
  buildPendingConfirmationCommand,
  buildPendingMovementCommandData,
  buildRecurringRuleCommandData,
  movementFingerprint,
  type MovementTemplateResolver,
} from '../../src/lib/client/movement-template'
import type {
  PendingMovement,
  RecurringRule,
  Transaction,
} from '../../src/scripts/types'

/**
 * The conversion matrix of `movement-template`, through its injected
 * resolver seam: type × destination × Operación for every template form.
 * The resolver fake mirrors production semantics (account: known or null;
 * category: server id or raw fallback; entity refs by map).
 */
function fakeResolver(options: {
  accounts?: ReadonlySet<string>
  instruments?: ReadonlyMap<string, string>
  entities?: ReadonlyMap<string, string>
  refs?: ReadonlyMap<string, { entityId: string; version: number }>
} = {}): MovementTemplateResolver {
  const accounts = options.accounts ?? new Set(['cash', 'broker', 'hucha'])
  return {
    resolveAccountId: async (id) => (id && accounts.has(id) ? `srv-${id}` : null),
    resolveCategoryId: async (id) => (id ? `srv-${id}` : null),
    resolveEntityId: async (entityType, localId) =>
      options.entities?.get(`${entityType}:${localId}`) ?? null,
    confirmedRef: async (entityType, localId) =>
      options.refs?.get(`${entityType}:${localId}`) ?? null,
    instrumentId: async (localId) => options.instruments?.get(localId) ?? null,
  }
}

function movement(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 'tx-1',
    date: '2026-09-12',
    month: 9,
    type: 'expense',
    accountId: 'cash',
    categoryId: 'cat-ocio',
    description: 'Compra',
    amount: 50,
    ...overrides,
  }
}

function rule(overrides: Partial<RecurringRule> = {}): RecurringRule {
  return {
    id: 'rule-1',
    type: 'expense',
    accountId: 'cash',
    categoryId: 'cat-ocio',
    description: 'Cuota',
    amount: 50,
    frequency: 'monthly',
    interval: 1,
    startDate: '2026-09-01',
    endDate: null,
    active: true,
    lastExecutionDate: null,
    nextOccurrenceDate: '2026-09-01',
    ...overrides,
  }
}

function pending(overrides: Partial<PendingMovement> = {}): PendingMovement {
  return {
    id: 'pending-1',
    occurrenceKey: 'rule-1:2026-09-01',
    ruleId: 'rule-1',
    occurrenceDate: '2026-09-01',
    type: 'expense',
    accountId: 'cash',
    categoryId: 'cat-ocio',
    description: 'Cuota',
    amount: 50,
    status: 'pending',
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    transactionId: null,
    ...overrides,
  }
}

function resolvedEdit(overrides: Partial<ResolvedPendingEdit> = {}): ResolvedPendingEdit {
  return {
    type: 'expense',
    occurrenceDate: '2026-09-01',
    accountId: 'cash',
    categoryId: 'cat-ocio',
    description: 'Cuota',
    amount: 50,
    signedAmount: 50,
    ...overrides,
  }
}

describe('movement form', () => {
  it('a saving sends its resolved cash destination', async () => {
    const data = await buildMovementCommandData(
      movement({ type: 'saving', destinationAccountId: 'hucha' }),
      'EUR',
      fakeResolver(),
    )
    expect(data).toMatchObject({ destinationAccountId: 'srv-hucha', operation: null })
  })

  it('a saving without a destination waits (no command)', async () => {
    await expect(
      buildMovementCommandData(movement({ type: 'saving' }), 'EUR', fakeResolver()),
    ).resolves.toBeNull()
  })

  it('a saving whose destination does not resolve waits', async () => {
    await expect(
      buildMovementCommandData(
        movement({ type: 'saving', destinationAccountId: 'unknown' }),
        'EUR',
        fakeResolver(),
      ),
    ).resolves.toBeNull()
  })

  it('an investment sends its resolved investment destination', async () => {
    const data = await buildMovementCommandData(
      movement({ type: 'investment', destinationAccountId: 'broker' }),
      'EUR',
      fakeResolver(),
    )
    expect(data).toMatchObject({ destinationAccountId: 'srv-broker' })
  })

  it('an investment whose present destination does not resolve waits', async () => {
    await expect(
      buildMovementCommandData(
        movement({ type: 'investment', destinationAccountId: 'unknown' }),
        'EUR',
        fakeResolver(),
      ),
    ).resolves.toBeNull()
  })

  it('an investment without a destination sends null and proceeds', async () => {
    const data = await buildMovementCommandData(
      movement({ type: 'investment' }),
      'EUR',
      fakeResolver(),
    )
    expect(data).toMatchObject({ destinationAccountId: null })
  })

  it('a complete investment operation travels nested, with its instrument when resolved', async () => {
    const data = await buildMovementCommandData(
      movement({
        type: 'investment',
        symbol: 'VWCE',
        side: 'buy',
        units: 2,
        unitPrice: 100,
        fee: 1,
        instrumentId: 'user-inst-1',
      }),
      'EUR',
      fakeResolver({ instruments: new Map([['user-inst-1', 'inst-catalog']]) }),
    )
    expect(data).toMatchObject({
      operation: {
        symbol: 'VWCE',
        instrumentId: 'inst-catalog',
        side: 'buy',
        units: 2,
        unitPrice: 100,
        fee: 1,
      },
    })
  })

  it('an incomplete investment operation is omitted so the stored one survives', async () => {
    const data = await buildMovementCommandData(
      movement({ type: 'investment', symbol: 'VWCE', side: 'buy', units: 2 }),
      'EUR',
      fakeResolver(),
    )
    expect(data).not.toHaveProperty('operation')
  })

  it('leaving investment sends operation null and destination null', async () => {
    const data = await buildMovementCommandData(
      movement({ type: 'expense', destinationAccountId: 'broker', side: 'buy' }),
      'EUR',
      fakeResolver(),
    )
    expect(data).toMatchObject({ operation: null, destinationAccountId: null })
  })

  it('a remote operation converts to declared and description only', async () => {
    const data = await buildMovementCommandData(
      movement({
        type: 'investment',
        declared: true,
        remoteOperation: { source: 'bitvavo' } as unknown as Transaction['remoteOperation'],
      }),
      'EUR',
      fakeResolver(),
    )
    expect(data).toEqual({ declared: true, description: 'Compra' })
  })

  it('mes contable: null when it matches the date, the month when it differs', async () => {
    const same = await buildMovementCommandData(movement({ month: 9 }), 'EUR', fakeResolver())
    const other = await buildMovementCommandData(movement({ month: 10 }), 'EUR', fakeResolver())
    expect(same).toMatchObject({ accountingMonth: null })
    expect(other).toMatchObject({ accountingMonth: 10 })
  })

  it('an unresolved account waits in every form (movement shown)', async () => {
    await expect(
      buildMovementCommandData(
        movement({ accountId: 'unknown' }),
        'EUR',
        fakeResolver(),
      ),
    ).resolves.toBeNull()
  })
})

describe('recurring rule form', () => {
  it('an investment rule carries its investment destination (ADR-0012)', async () => {
    const data = await buildRecurringRuleCommandData(
      rule({
        type: 'investment',
        destinationAccountId: 'broker',
        symbol: 'VWCE',
        side: 'buy',
        units: 1,
        unitPrice: 100,
      }),
      'EUR',
      fakeResolver(),
    )
    expect(data).toMatchObject({ destinationAccountId: 'srv-broker', type: 'investment' })
  })

  it('an investment rule whose present destination does not resolve waits', async () => {
    await expect(
      buildRecurringRuleCommandData(
        rule({ type: 'investment', destinationAccountId: 'unknown' }),
        'EUR',
        fakeResolver(),
      ),
    ).resolves.toBeNull()
  })

  it('a saving rule without a destination waits', async () => {
    await expect(
      buildRecurringRuleCommandData(rule({ type: 'saving' }), 'EUR', fakeResolver()),
    ).resolves.toBeNull()
  })

  it('an expense rule sends destination null even when the template carries one', async () => {
    const data = await buildRecurringRuleCommandData(
      rule({ destinationAccountId: 'hucha' }),
      'EUR',
      fakeResolver(),
    )
    expect(data).toMatchObject({ destinationAccountId: null })
  })

  it('the rule operation travels flat, nulls included', async () => {
    const data = await buildRecurringRuleCommandData(rule(), 'EUR', fakeResolver())
    expect(data).toMatchObject({
      symbol: null,
      side: null,
      units: null,
      unitPrice: null,
      fee: null,
      time: null,
    })
  })
})

describe('pending movement form', () => {
  it('an investment pending carries its investment destination', async () => {
    const data = await buildPendingMovementCommandData(
      pending({ type: 'investment', destinationAccountId: 'broker' }),
      'EUR',
      'srv-rule-1',
      fakeResolver(),
    )
    expect(data).toMatchObject({ destinationAccountId: 'srv-broker' })
  })

  it('a pending linked to an unresolved transaction waits; unlinked sends null', async () => {
    await expect(
      buildPendingMovementCommandData(
        pending({ transactionId: 'tx-9' }),
        'EUR',
        'srv-rule-1',
        fakeResolver(),
      ),
    ).resolves.toBeNull()

    const data = await buildPendingMovementCommandData(
      pending({ transactionId: 'tx-9' }),
      'EUR',
      'srv-rule-1',
      fakeResolver({ entities: new Map([['transaction:tx-9', 'srv-tx-9']]) }),
    )
    expect(data).toMatchObject({ transactionId: 'srv-tx-9' })
  })

  it('mes contable: only a month differing from the due date is sent', async () => {
    const distinct = await buildPendingMovementCommandData(
      pending({ accountingMonth: 10 }),
      'EUR',
      'srv-rule-1',
      fakeResolver(),
    )
    const same = await buildPendingMovementCommandData(
      pending({ accountingMonth: 9 }),
      'EUR',
      'srv-rule-1',
      fakeResolver(),
    )
    expect(distinct).toMatchObject({ accountingMonth: 10 })
    expect(same).toMatchObject({ accountingMonth: null })
  })
})

describe('pending confirmation', () => {
  const refs = new Map([['pendingMovement:pending-1', { entityId: 'srv-p1', version: 3 }]])
  const entities = new Map([
    ['recurringRule:rule-1', 'srv-rule-1'],
    ['transaction:tx-1', 'srv-tx-1'],
  ])

  it('an investment confirmation patch carries the investment destination', async () => {
    const command = await buildPendingConfirmationCommand(
      {
        pendingId: 'pending-1',
        ruleId: 'rule-1',
        transactionId: 'tx-1',
        resolved: resolvedEdit({ type: 'investment', destinationAccountId: 'broker' }),
      },
      'EUR',
      fakeResolver({ refs, entities }),
    )
    expect(command).toMatchObject({
      action: 'update',
      entityType: 'pendingMovement',
      entityId: 'srv-p1',
      baseVersion: 3,
      patch: { destinationAccountId: 'srv-broker', status: 'confirmed' },
    })
  })

  it('without a confirmed pending row the confirmation waits', async () => {
    await expect(
      buildPendingConfirmationCommand(
        {
          pendingId: 'pending-1',
          ruleId: 'rule-1',
          transactionId: 'tx-1',
          resolved: resolvedEdit(),
        },
        'EUR',
        fakeResolver({ entities }),
      ),
    ).resolves.toBeNull()
  })

  it('a saving confirmation without a destination waits', async () => {
    await expect(
      buildPendingConfirmationCommand(
        {
          pendingId: 'pending-1',
          ruleId: 'rule-1',
          transactionId: 'tx-1',
          resolved: resolvedEdit({ type: 'saving' }),
        },
        'EUR',
        fakeResolver({ refs, entities }),
      ),
    ).resolves.toBeNull()
  })
})

describe('fingerprint', () => {
  it('changes when the destination changes', () => {
    const base = movement({ type: 'investment' })
    expect(movementFingerprint(base)).not.toBe(
      movementFingerprint({ ...base, destinationAccountId: 'broker' }),
    )
    expect(movementFingerprint(base)).toBe(movementFingerprint(movement({ type: 'investment' })))
  })
})
