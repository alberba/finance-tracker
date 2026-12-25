import { describe, expect, it } from 'vitest'

import {
  applyRemoteChanges,
  emptyReadModel,
  parseSyncBootstrap,
} from '../../src/lib/client/sync-read-model'

const ACCOUNT_ROW = {
  id: 'account-1',
  name: 'Cuenta',
  kind: 'cash',
  currency: 'EUR',
  openingBalance: 250,
  isArchived: 1,
  version: 2,
}

function bootstrapWith(accounts: unknown[]): unknown {
  return { ...emptyReadModel(), revision: 3, accounts }
}

describe('decoding de filas del servidor (#620)', () => {
  it('decodifica los flags 0/1 y el nombre del State al entrar, no en la proyección', () => {
    const parsed = parseSyncBootstrap({
      ...emptyReadModel(),
      revision: 3,
      accounts: [ACCOUNT_ROW],
      subscriptions: [
        {
          id: 'sub-1',
          name: 'Streaming',
          amount: 10,
          accountId: 'account-1',
          categoryId: null,
          currency: 'EUR',
          frequency: 'monthly',
          startDate: '2026-01-01',
          nextChargeDate: '2026-02-01',
          isActive: 0,
          version: 1,
        },
      ],
    })

    expect(parsed.accounts[0]).toEqual(
      expect.objectContaining({ id: 'account-1', openingBalance: 250, archived: true }),
    )
    expect(parsed.accounts[0]).not.toHaveProperty('isArchived')
    expect(parsed.subscriptions[0]).toEqual(expect.objectContaining({ id: 'sub-1', active: false }))
    expect(parsed.subscriptions[0]).not.toHaveProperty('isActive')
  })

  it('decodifica una ocurrencia histórica sin regla usando su instantánea (#656)', () => {
    const parsed = parseSyncBootstrap({
      ...emptyReadModel(),
      revision: 3,
      pendingMovements: [
        {
          id: 'occ-history',
          recurringRuleId: null,
          accountId: 'account-1',
          destinationAccountId: null,
          categoryId: null,
          amount: 100,
          currency: 'EUR',
          dueDate: '2026-01-10',
          accountingMonth: null,
          type: 'expense',
          description: 'Alquiler histórico',
          transactionId: 'tx-1',
          status: 'confirmed',
          ruleSnapshot: JSON.stringify({ id: 'deleted-rule', name: 'Alquiler' }),
          createdAt: '2026-01-10T00:00:00.000Z',
          updatedAt: '2026-01-10T00:00:00.000Z',
          version: 1,
        },
      ],
    })

    expect(parsed.pendingMovements[0]).toEqual(
      expect.objectContaining({
        id: 'occ-history',
        ruleId: 'deleted-rule',
        occurrenceKey: 'deleted-rule:2026-01-10',
        occurrenceDate: '2026-01-10',
        status: 'confirmed',
        transactionId: 'tx-1',
        ruleSnapshot: JSON.stringify({ id: 'deleted-rule', name: 'Alquiler' }),
      }),
    )
  })

  it('rechaza un bootstrap de red con un campo del tipo equivocado en vez de proyectarlo como 0', () => {
    expect(() =>
      parseSyncBootstrap(bootstrapWith([{ ...ACCOUNT_ROW, openingBalance: '250' }])),
    ).toThrow('El bootstrap recibido no es válido.')
  })

  it('rechaza un cambio remoto cuyo payload no decodifica a la forma de su entidad', () => {
    expect(() =>
      applyRemoteChanges(
        emptyReadModel(),
        [
          {
            entityType: 'account',
            entityId: 'account-1',
            changeType: 'update',
            payload: JSON.stringify({ ...ACCOUNT_ROW, openingBalance: 'mil' }),
          },
        ],
        1,
      ),
    ).toThrow('Entidad remota inválida.')
  })
})
