import { describe, expect, it } from 'vitest'

import {
  openPendingMovements,
  pendingMovementsOfRule,
  rulesThatGeneratePendings,
} from '../../src/lib/recurring'
import type { PendingMovement, RecurringRule } from '../../src/scripts/types'

function rule(overrides: Partial<RecurringRule> = {}): RecurringRule {
  return {
    id: 'rule-1',
    type: 'expense',
    accountId: 'account-1',
    categoryId: 'category-1',
    description: 'Alquiler',
    amount: 900,
    frequency: 'monthly',
    interval: 1,
    startDate: '2026-01-01',
    endDate: null,
    active: true,
    lastExecutionDate: null,
    nextOccurrenceDate: '2026-02-01',
    ...overrides,
  }
}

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

  it('los pendientes de una regla se leen por su id del servidor', () => {
    const pendings = [
      pending({ id: 'p1', ruleId: 'rule-1' }),
      pending({ id: 'p2', ruleId: 'rule-2', occurrenceKey: 'rule-2:2026-02-01' }),
    ]

    expect(pendingMovementsOfRule(pendings, 'rule-1').map((item) => item.id)).toEqual(['p1'])
    expect(pendingMovementsOfRule(pendings, 'rule-inexistente')).toEqual([])
  })

  it('las reglas que generan pendientes son las que no son de inversión', () => {
    const rules = [
      rule({ id: 'expense-1' }),
      rule({ id: 'income-1', type: 'income' }),
      rule({ id: 'saving-1', type: 'saving', destinationAccountId: 'account-2' }),
      rule({ id: 'investment-1', type: 'investment' }),
    ]

    expect(rulesThatGeneratePendings(rules).map((item) => item.id)).toEqual([
      'expense-1',
      'income-1',
      'saving-1',
    ])
    expect(rulesThatGeneratePendings(undefined)).toEqual([])
  })
})
