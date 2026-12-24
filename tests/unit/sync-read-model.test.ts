import { describe, expect, it } from 'vitest'
import {
  applyPendingCommands,
  applyRemoteChanges,
  emptyReadModel,
  parseSyncBootstrap,
  type RemoteChange,
} from '../../src/lib/client/sync-read-model'
import type { SyncCommandInput } from '../../src/lib/server/sync/command-schemas'

describe('settings responses arriving out of order', () => {
  it('keeps newer welcome progress when an older acknowledgement arrives', () => {
    const model = { ...emptyReadModel(), settings: { version: 3, onboardingCompleted: true } }
    const next = applyRemoteChanges(
      model,
      [
        {
          entityType: 'userSettings',
          entityId: 'user',
          changeType: 'update',
          payload: JSON.stringify({ version: 2, onboardingCompleted: 0 }),
        },
      ],
      4,
    )
    expect(next.settings).toEqual(model.settings)
    expect(next.revision).toBe(4)
  })

  it('applies newer settings received from another device', () => {
    const model = { ...emptyReadModel(), settings: { version: 2, onboardingCompleted: false } }
    const next = applyRemoteChanges(
      model,
      [
        {
          entityType: 'userSettings',
          entityId: 'user',
          changeType: 'update',
          payload: JSON.stringify({ version: 3, onboardingCompleted: 1 }),
        },
      ],
      4,
    )
    expect(next.settings).toEqual({ version: 3, onboardingCompleted: true })
  })
})

describe('pending commands over the read model (#605)', () => {
  it('una celda en cola se ve en lugar de la misma celda llegada de otro dispositivo', () => {
    const cell = { categoryId: 'comida', year: 2026, month: 3 as const }
    const model = {
      ...emptyReadModel(),
      budgetEntries: [
        { ...cell, id: 'otro', amount: 200, version: 1 },
        { ...cell, id: 'abril', month: 4 as const, amount: 90, version: 1 },
      ],
    }
    const next = applyPendingCommands(model, [
      {
        commandId: 'pending-cell',
        action: 'create',
        entityType: 'budgetEntry',
        data: { ...cell, id: 'propia', amount: 350, currency: 'EUR' },
      },
    ])

    expect(next.budgetEntries.map(({ id, amount }) => [id, amount])).toEqual([
      ['abril', 90],
      ['propia', 350],
    ])
  })

  it('shows a queued investment purchase with its operation after a reload', () => {
    const command: SyncCommandInput = {
      commandId: 'pending-buy',
      action: 'create',
      entityType: 'transaction',
      data: {
        id: 'pending-transaction',
        type: 'investment',
        currency: 'EUR',
        amount: -1206.2,
        operation: {
          instrumentId: 'instrument-1',
          side: 'buy',
          units: 10,
          unitPrice: 120.5,
          fee: 1.2,
        },
      },
    }

    const next = applyPendingCommands(emptyReadModel(), [command])

    expect(next.transactions).toEqual([
      expect.objectContaining({
        id: 'pending-transaction',
        instrumentId: 'instrument-1',
        side: 'buy',
        units: 10,
        unitPrice: 120.5,
        fee: 1.2,
      }),
    ])
  })

  const decodedInvestment = {
    id: 'tx-1',
    date: '2026-01-10',
    accountingMonth: null,
    type: 'investment' as const,
    accountId: 'account-1',
    destinationAccountId: 'investment-1',
    categoryId: null,
    description: 'Compra',
    amount: -1206.2,
    currency: 'EUR',
    time: null,
    declared: false,
    instrumentId: 'instrument-1',
    symbol: 'VWCE',
    side: 'buy' as const,
    units: 10,
    unitPrice: 120.5,
    fee: 1.2,
  }

  it('un cargo de suscripción en cola no se enseña junto al mismo cargo ya guardado', () => {
    const charge = (id: string, subscriptionChargeDate: string): SyncCommandInput => ({
      commandId: `create-${id}`,
      action: 'create',
      entityType: 'transaction',
      data: { id, type: 'expense', subscriptionId: 'netflix', subscriptionChargeDate },
    })
    const stored = applyPendingCommands(emptyReadModel(), [charge('guardado', '2026-09-14')])

    const next = applyPendingCommands(stored, [
      charge('en-cola', '2026-09-14'),
      charge('siguiente', '2026-10-14'),
    ])

    expect(next.transactions.map(({ id }) => id)).toEqual(['guardado', 'siguiente'])
  })

  it('a queued recurring template carries instrumentId and null clears it (#654)', () => {
    const model = applyPendingCommands(emptyReadModel(), [
      {
        commandId: 'create-pending-template',
        action: 'create',
        entityType: 'pendingMovement',
        data: {
          id: 'pending-template',
          recurringRuleId: 'rule-1',
          type: 'investment',
          accountId: 'cash-1',
          destinationAccountId: 'broker-1',
          categoryId: 'cat-1',
          amount: 100,
          currency: 'EUR',
          dueDate: '2026-03-01',
          description: 'Compra',
          instrumentId: 'instrument-1',
          side: 'buy',
          units: 1,
          unitPrice: 100,
          fee: 0,
          time: '09:00',
        },
      },
    ])
    expect(model.pendingMovements[0]).toMatchObject({
      id: 'pending-template',
      instrumentId: 'instrument-1',
      side: 'buy',
      units: 1,
      unitPrice: 100,
    })

    const cleared = applyPendingCommands(model, [
      {
        commandId: 'clear-pending-instrument',
        action: 'update',
        entityType: 'pendingMovement',
        entityId: 'pending-template',
        baseVersion: 1,
        patch: { instrumentId: null, side: null, units: null, unitPrice: null, fee: null },
      },
    ])
    expect(cleared.pendingMovements[0]).not.toHaveProperty('instrumentId')
    expect(cleared.pendingMovements[0]).not.toHaveProperty('side')
    expect(cleared.pendingMovements[0]).not.toHaveProperty('units')
  })

  it('a queued update that leaves investment (operation: null) clears the flattened operation', () => {
    const model = { ...emptyReadModel(), transactions: [decodedInvestment] }
    const next = applyPendingCommands(model, [
      {
        commandId: 'leave-investment',
        action: 'update',
        entityType: 'transaction',
        entityId: 'tx-1',
        baseVersion: 1,
        patch: { type: 'expense', operation: null },
      },
    ])
    expect(next.transactions[0]).toMatchObject({ id: 'tx-1', type: 'expense' })
    for (const field of ['instrumentId', 'symbol', 'side', 'units', 'unitPrice', 'fee']) {
      expect(next.transactions[0]).not.toHaveProperty(field)
    }
  })

  it('a queued update with a new operation replaces the flattened fields, stale symbol included', () => {
    const model = { ...emptyReadModel(), transactions: [decodedInvestment] }
    const next = applyPendingCommands(model, [
      {
        commandId: 'sell-instead',
        action: 'update',
        entityType: 'transaction',
        entityId: 'tx-1',
        baseVersion: 1,
        patch: {
          operation: {
            instrumentId: 'instrument-2',
            side: 'sell',
            units: 2,
            unitPrice: 50,
            fee: 0,
          },
        },
      },
    ])
    expect(next.transactions[0]).toEqual(
      expect.objectContaining({
        instrumentId: 'instrument-2',
        side: 'sell',
        units: 2,
        unitPrice: 50,
        fee: 0,
      }),
    )
    expect(next.transactions[0]).not.toHaveProperty('symbol')
  })

  it('a queued update without an operation keeps the flattened operation', () => {
    const model = { ...emptyReadModel(), transactions: [decodedInvestment] }
    const next = applyPendingCommands(model, [
      {
        commandId: 'rename',
        action: 'update',
        entityType: 'transaction',
        entityId: 'tx-1',
        baseVersion: 1,
        patch: { description: 'Renombrada' },
      },
    ])
    expect(next.transactions[0]).toEqual(
      expect.objectContaining({ description: 'Renombrada', side: 'buy', units: 10 }),
    )
  })

  it('applies a queued update addressed by the server id and then its remove', () => {
    const model = {
      ...emptyReadModel(),
      accounts: [{ id: 'server-account', name: 'Vieja', kind: 'cash' as const, openingBalance: 0 }],
    }
    const commands: SyncCommandInput[] = [
      {
        commandId: 'pending-rename',
        action: 'update',
        entityType: 'account',
        entityId: 'server-account',
        baseVersion: 1,
        patch: { name: 'Nueva' },
      },
      {
        commandId: 'pending-remove',
        action: 'remove',
        entityType: 'account',
        entityId: 'server-account',
        baseVersion: 2,
      },
    ]

    const renamed = applyPendingCommands(model, [commands[0]])
    expect(renamed.accounts).toEqual([
      expect.objectContaining({ id: 'server-account', name: 'Nueva' }),
    ])
    expect(applyPendingCommands(renamed, [commands[1]]).accounts).toEqual([])
  })
})

describe('remote data is validated on entry (#605)', () => {
  it('rejects a settings change whose payload is not an object', () => {
    expect(() =>
      applyRemoteChanges(
        emptyReadModel(),
        [
          {
            entityType: 'userSettings',
            entityId: 'user',
            changeType: 'update',
            payload: '[1, 2]',
          },
        ],
        1,
      ),
    ).toThrow('Ajustes remotos inválidos.')
  })

  it('rejects a change whose shape does not match the wire format', () => {
    const malformed = {
      entityType: 'account',
      entityId: 7,
      changeType: 'update',
      payload: '{"id":"7"}',
    } as unknown as RemoteChange

    expect(() => applyRemoteChanges(emptyReadModel(), [malformed], 1)).toThrow(
      'Cambio remoto inválido.',
    )
  })

  it('rejects an entity-change payload that is not a row with its own id', () => {
    expect(() =>
      applyRemoteChanges(
        emptyReadModel(),
        [
          {
            entityType: 'account',
            entityId: 'account-1',
            changeType: 'update',
            payload: '{"name":"Sin id"}',
          },
        ],
        1,
      ),
    ).toThrow('Entidad remota inválida.')
  })

  it('accepts a server change row carrying its storage columns', () => {
    const change = {
      id: 'change-1',
      userId: 'user-1',
      revision: 3,
      entityType: 'account',
      entityId: 'account-1',
      changeType: 'create',
      payload: JSON.stringify({
        id: 'account-1',
        name: 'Cuenta',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 10,
        version: 1,
      }),
      createdAt: '2026-01-01T00:00:00.000Z',
    } as unknown as RemoteChange

    const next = applyRemoteChanges(emptyReadModel(), [change], 3)

    expect(next.accounts).toEqual([
      { id: 'account-1', name: 'Cuenta', kind: 'cash', openingBalance: 10, version: 1 },
    ])
    expect(next.revision).toBe(3)
  })

  it('parses a bootstrap payload keeping every field of its rows', () => {
    const payload = {
      ...emptyReadModel(),
      revision: 4,
      year: 2026,
      accounts: [
        { id: 'account-1', name: 'Cuenta', kind: 'cash', currency: 'EUR', openingBalance: 5 },
      ],
      instruments: [
        {
          id: 'catalog-1',
          symbol: 'VWCE',
          currency: 'EUR',
          provider: 'yahoo',
          userInstrument: { id: 'tracking-1' },
          quotes: [{ price: 120, currency: 'EUR', quotedAt: '2026-01-01T00:00:00.000Z' }],
        },
      ],
    }

    const parsed = parseSyncBootstrap(payload)

    expect(parsed.accounts).toEqual([
      { id: 'account-1', name: 'Cuenta', kind: 'cash', openingBalance: 5 },
    ])
    // El catálogo entra decodificado (#620): `type`/`market` con nombre y
    // valor del State, no la fila del servidor tal cual.
    expect(parsed.instruments).toEqual([
      {
        id: 'catalog-1',
        symbol: 'VWCE',
        type: 'stock',
        market: '',
        currency: 'EUR',
        provider: 'yahoo',
        userInstrument: { id: 'tracking-1' },
        quotes: [{ price: 120, currency: 'EUR', quotedAt: '2026-01-01T00:00:00.000Z' }],
      },
    ])
    expect(parsed.revision).toBe(4)
  })

  it('rejects a bootstrap payload missing a collection or with a row without id', () => {
    const missing = {
      ...emptyReadModel(),
      accounts: undefined,
    }
    expect(() => parseSyncBootstrap(missing)).toThrow('El bootstrap recibido no es válido.')

    const rowWithoutId = { ...emptyReadModel(), accounts: [{ name: 'Sin id' }] }
    expect(() => parseSyncBootstrap(rowWithoutId)).toThrow('El bootstrap recibido no es válido.')

    expect(() => parseSyncBootstrap({ ...emptyReadModel(), revision: '4' })).toThrow(
      'El bootstrap recibido no es válido.',
    )
  })
})
