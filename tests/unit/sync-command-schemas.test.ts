import { describe, expect, it } from 'vitest'
import {
  entityCreateSchemas,
  entityUpdateSchemas,
  syncBatchSchema,
  syncCommandSchema,
} from '../../src/lib/server/sync/command-schemas'

describe('lo que tenía la cuenta al cerrar un mes', () => {
  const accepts = (parts: unknown) =>
    entityUpdateSchemas.wealthSnapshot.safeParse({
      balanceChanges: [{ accountId: 'broker', balance: 3000, currency: 'EUR', parts }],
    }).success
  const holding = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, index) => [`inst-${index}`, null]))

  it.each([
    ['un instrumento con valor negativo', { holdings: { etf: -1 } }],
    ['dinero sin instrumento negativo', { holdings: {}, other: -1 }],
    ['más de 1.000 instrumentos', { holdings: holding(1001) }],
    ['títulos negativos', { holdings: {}, before: { etf: { units: -1, cost: 0 } } }],
    ['un coste negativo', { holdings: {}, before: { etf: { units: 1, cost: -1 } } }],
    ['títulos sin su coste', { holdings: {}, before: { etf: 10 } }],
    [
      'títulos de más de 1.000 instrumentos',
      {
        holdings: {},
        before: Object.fromEntries(
          Object.keys(holding(1001)).map((id) => [id, { units: 1, cost: 1 }]),
        ),
      },
    ],
  ])('rechaza %s', (_, parts) => {
    expect(accepts(parts)).toBe(false)
  })

  it('acepta valores en 0 o desconocidos y hasta 1.000 instrumentos', () => {
    expect(accepts({ holdings: { ...holding(999), etf: 0 }, other: null })).toBe(true)
  })
})

describe('syncCommandSchema', () => {
  it('accepts a valid update command with baseVersion', () => {
    const result = syncCommandSchema.safeParse({
      commandId: 'cmd-2',
      action: 'update',
      entityType: 'goal',
      entityId: 'goal-1',
      baseVersion: 3,
      patch: { name: 'Nuevo nombre' },
    })
    expect(result.success).toBe(true)
  })

  it('accepts a valid remove command', () => {
    const result = syncCommandSchema.safeParse({
      commandId: 'cmd-3',
      action: 'remove',
      entityType: 'transaction',
      entityId: 'tx-1',
      baseVersion: 1,
    })
    expect(result.success).toBe(true)
  })

  it('accepts settingsUpdate and noop commands', () => {
    expect(
      syncCommandSchema.safeParse({
        commandId: 'cmd-4',
        action: 'settingsUpdate',
        patch: { currency: 'USD' },
      }).success,
    ).toBe(true)
    expect(syncCommandSchema.safeParse({ commandId: 'cmd-5', action: 'noop' }).success).toBe(true)
  })

  it('rejects an unknown entityType', () => {
    const result = syncCommandSchema.safeParse({
      commandId: 'cmd-6',
      action: 'create',
      entityType: 'notARealEntity',
      data: {},
    })
    expect(result.success).toBe(false)
  })

  it('rejects an update command missing baseVersion', () => {
    const result = syncCommandSchema.safeParse({
      commandId: 'cmd-7',
      action: 'update',
      entityType: 'account',
      entityId: 'acc-1',
      patch: {},
    })
    expect(result.success).toBe(false)
  })
})

describe('syncBatchSchema', () => {
  it('accepts a batch of up to 5 commands', () => {
    const commands = Array.from({ length: 5 }, (_, i) => ({
      commandId: `cmd-${i}`,
      action: 'noop' as const,
    }))
    expect(syncBatchSchema.safeParse({ commands }).success).toBe(true)
  })

  it('rejects a batch of 6 commands', () => {
    const commands = Array.from({ length: 6 }, (_, i) => ({
      commandId: `cmd-${i}`,
      action: 'noop' as const,
    }))
    expect(syncBatchSchema.safeParse({ commands }).success).toBe(false)
  })

  it('rejects an empty batch', () => {
    expect(syncBatchSchema.safeParse({ commands: [] }).success).toBe(false)
  })
})

describe('entityCreateSchemas / entityUpdateSchemas are strict (issue #138)', () => {
  it("rejects a create payload carrying a field the entity doesn't declare", () => {
    const result = entityCreateSchemas.account.safeParse({
      name: 'Cuenta',
      kind: 'cash',
      currency: 'EUR',
      openingBalance: 0,
      bogusField: 'no destino',
    })
    expect(result.success).toBe(false)
  })

  it("rejects an update payload carrying a field the entity doesn't declare", () => {
    const result = entityUpdateSchemas.account.safeParse({
      name: 'Nueva',
      bogusField: 'no destino',
    })
    expect(result.success).toBe(false)
  })

  it('still accepts a payload using only declared fields', () => {
    const result = entityCreateSchemas.transaction.safeParse({
      accountId: 'acc-1',
      type: 'expense',
      date: '2026-01-01',
      amount: 10,
      currency: 'EUR',
    })
    expect(result.success).toBe(true)
  })

  it('keeps the narrower budgetEntry update schema strict too', () => {
    const result = entityUpdateSchemas.budgetEntry.safeParse({
      amount: 100,
      categoryId: 'not-allowed-here',
    })
    expect(result.success).toBe(false)
  })
})

describe('recurring templates carry a catalog instrument, not a loose symbol (#654)', () => {
  it('accepts instrumentId on recurringRule and pendingMovement and rejects the old symbol field', () => {
    const rule = {
      name: 'Compra mensual',
      type: 'investment',
      accountId: 'cash-1',
      destinationAccountId: 'broker-1',
      categoryId: 'cat-inv',
      amount: 100,
      currency: 'EUR',
      frequency: 'monthly',
      instrumentId: 'catalog-vwce',
      side: 'buy',
      units: 1,
      unitPrice: 100,
      fee: 0,
      time: '09:00',
    }
    expect(entityCreateSchemas.recurringRule.safeParse(rule).success).toBe(true)
    expect(entityCreateSchemas.recurringRule.safeParse({ ...rule, symbol: 'VWCE' }).success).toBe(
      false,
    )

    const pending = {
      recurringRuleId: 'rule-1',
      accountId: 'cash-1',
      destinationAccountId: 'broker-1',
      categoryId: 'cat-inv',
      amount: 100,
      currency: 'EUR',
      dueDate: '2026-03-01',
      type: 'investment',
      description: 'Compra mensual',
      instrumentId: 'catalog-vwce',
      side: 'buy',
      units: 1,
      unitPrice: 100,
      fee: 0,
    }
    expect(entityCreateSchemas.pendingMovement.safeParse(pending).success).toBe(true)
    expect(
      entityUpdateSchemas.pendingMovement.safeParse({ instrumentId: 'catalog-eth' }).success,
    ).toBe(true)
    expect(entityUpdateSchemas.pendingMovement.safeParse({ symbol: 'VWCE' }).success).toBe(false)
  })
})
