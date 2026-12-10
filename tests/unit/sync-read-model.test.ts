import { describe, expect, it } from 'vitest'
import {
  applyPendingCommands,
  applyRemoteChanges,
  emptyReadModel,
} from '../../src/lib/client/sync-read-model'
import type { SyncCommandInput } from '../../src/lib/server/sync/command-schemas'

describe('settings responses arriving out of order', () => {
  it('keeps newer welcome progress when an older acknowledgement arrives', () => {
    const model = { ...emptyReadModel(), settings: { version: 3, onboardingCompleted: 1 } }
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
    const model = { ...emptyReadModel(), settings: { version: 2, onboardingCompleted: 0 } }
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
    expect(next.settings).toEqual({ version: 3, onboardingCompleted: 1 })
  })
})

describe('pending commands over the read model (#605)', () => {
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
          symbol: 'VWCE',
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
        tradeDetail: {
          symbol: 'VWCE',
          instrumentId: 'instrument-1',
          side: 'buy',
          quantity: '10',
          price: 120.5,
          fee: 1.2,
          currency: 'EUR',
        },
      }),
    ])
  })

  it('applies a queued update addressed by the local id and then its remove', () => {
    const model = {
      ...emptyReadModel(),
      accounts: [{ id: 'server-account', legacyId: 'local-account', name: 'Vieja' }],
    }
    const commands: SyncCommandInput[] = [
      {
        commandId: 'pending-rename',
        action: 'update',
        entityType: 'account',
        entityId: 'local-account',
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
