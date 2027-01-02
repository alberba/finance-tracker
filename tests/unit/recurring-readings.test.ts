import { describe, expect, it } from 'vitest'

import { openPendingMovements } from '../../src/domain/recurring/rules-and-pendings'
import type { PendingMovement } from '../../src/domain/model'

function pending(overrides: Partial<PendingMovement> = {}): PendingMovement {
  return {
    id: 'pending-1',
    occurrenceKey: 'rule-1:2026-02-01',
    ruleId: 'rule-1',
    occurrenceDate: '2026-02-01',
    type: 'expense',
    accountId: 'account-1',
    categoryId: 'category-1',
    description: 'Alquiler',
    amount: 900,
    status: 'pending',
    createdAt: '2026-02-01T00:00:00.000Z',
    updatedAt: '2026-02-01T00:00:00.000Z',
    transactionId: null,
    ...overrides,
  }
}

describe('lecturas derivadas de recurrentes (#613)', () => {
  it('los pendientes abiertos son los que siguen en estado pending, sin lista paralela guardada', () => {
    const pendings = [
      pending({ id: 'open-1' }),
      pending({ id: 'confirmed-1', status: 'confirmed' }),
      pending({ id: 'open-2', occurrenceKey: 'rule-1:2026-03-01' }),
      pending({ id: 'skipped-1', status: 'skipped' }),
    ]

    expect(openPendingMovements(pendings).map((item) => item.id)).toEqual(['open-1', 'open-2'])
    expect(openPendingMovements(undefined)).toEqual([])
  })
})
