import { describe, expect, it } from 'vitest'

import {
  absorbConfirmedChanges,
  applyPullPage,
  renderProjectedState,
} from '../../src/lib/client/read-path'
import { emptyReadModel, type RemoteChange } from '../../src/lib/client/sync-read-model'
import type { SyncCommandInput } from '../../src/lib/server/sync/command-schemas'
import type { Instrument, Quote } from '../../src/scripts/types'

function accountChange(entityId = 'acc-1'): RemoteChange {
  return {
    entityType: 'account',
    entityId,
    changeType: 'update',
    payload: JSON.stringify({ id: entityId, name: 'Nueva', kind: 'cash', version: 2 }),
  }
}

describe('applyPullPage — the pull decision', () => {
  it('a userInstrument or reset change cannot be applied incrementally: bootstrap', () => {
    const model = { ...emptyReadModel(), revision: 3 }
    for (const entityType of ['userInstrument', 'reset']) {
      const decision = applyPullPage(
        model,
        { revision: 4, changes: [{ entityType, entityId: 'x', changeType: 'update', payload: null }] },
        3,
      )
      expect(decision.kind).toBe('bootstrap-required')
    }
    expect(
      applyPullPage(model, { revision: 4, changes: [], requiresBootstrap: true }, 3).kind,
    ).toBe('bootstrap-required')
  })

  it('a revision behind the cursor (or not an integer) is invalid', () => {
    const model = { ...emptyReadModel(), revision: 5 }
    expect(applyPullPage(model, { revision: 4, changes: [] }, 5).kind).toBe('invalid-revision')
    expect(applyPullPage(model, { revision: 5.5, changes: [] }, 5).kind).toBe('invalid-revision')
  })

  it('applied changes advance the cursor to the page revision', () => {
    const model = { ...emptyReadModel(), revision: 3 }
    const decision = applyPullPage(model, { revision: 7, changes: [accountChange()] }, 3)
    expect(decision.kind).toBe('applied')
    if (decision.kind !== 'applied') throw new Error(decision.kind)
    expect(decision.changed).toBe(true)
    expect(decision.model.revision).toBe(7)
    expect(decision.model.accounts).toHaveLength(1)
  })

  it('an empty page at the current revision changes nothing', () => {
    const model = { ...emptyReadModel(), revision: 3 }
    const decision = applyPullPage(model, { revision: 3, changes: [] }, 3)
    expect(decision).toEqual({ kind: 'applied', model, changed: false })
  })
})

describe('absorbConfirmedChanges — the cursor does not move', () => {
  it('folds confirmed rows in at the model revision, whatever the batch said', () => {
    const model = { ...emptyReadModel(), revision: 3 }
    const next = absorbConfirmedChanges(model, [accountChange()])
    expect(next.revision).toBe(3)
    expect(next.accounts).toHaveLength(1)
  })
})

describe('renderProjectedState — overlay, projection, live quotes', () => {
  it('a pending settings flag renders true through overlay and projection', () => {
    const pending: SyncCommandInput[] = [
      {
        commandId: 'c1',
        action: 'settingsUpdate',
        patch: { onboardingPresented: true, tourDesktopSeen: false },
      } as SyncCommandInput,
    ]

    const state = renderProjectedState(emptyReadModel(), pending, 2026, {
      instruments: [],
      quotes: {},
    })

    expect(state.onboardingPresented).toBe(true)
    expect(state.tourDesktopSeen).toBe(false)
  })

  it('carries a live quote over only while its source still identifies the same quote', () => {
    const model = emptyReadModel()
    model.userInstruments = [
      {
        id: 'ui-1',
        instrumentId: 'inst-1',
        quoteConfig: {
          type: 'etf',
          symbol: 'VWCE',
          market: '',
          currency: 'EUR',
          provider: 'yahoo',
          active: true,
        },
      },
    ]
    const instrument: Instrument = {
      id: 'ui-1',
      type: 'etf',
      symbol: 'VWCE',
      market: '',
      currency: 'EUR',
      provider: 'yahoo',
      active: true,
    }
    const quote: Quote = {
      instrumentId: 'ui-1',
      price: 42,
      currency: 'EUR',
      timestamp: '2026-03-10T10:00:00.000Z',
      fetchedAt: '2026-03-10T10:00:00.000Z',
      dataType: 'live',
      source: 'test',
      status: 'fresh',
      isStale: false,
      previousClose: null,
      changePercent: null,
    }

    const carried = renderProjectedState(model, [], 2026, {
      instruments: [instrument],
      quotes: { 'ui-1': quote },
    })
    expect(carried.quotes['ui-1']).toEqual(quote)

    const changedSource = renderProjectedState(model, [], 2026, {
      instruments: [{ ...instrument, quoteSymbol: 'VWCE.DE' }],
      quotes: { 'ui-1': quote },
    })
    expect(changedSource.quotes['ui-1']).toBeUndefined()
  })
})
