import { Effect } from 'effect'

import type { StockEventsSymbolMapping } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import { changedFields } from '../changed-fields'
import {
  awaitQueuedCreate,
  syncChanges,
  syncCreate,
  syncRemove,
  type IntentionError,
} from './command-mapping'
import type { ClientRuntimeServices } from './runtime'

/**
 * Stock Events mapping writes as domain intentions, like the savings goals': addressed by the
 * mapping's own id and rebuilt from the live State. They succeed with false when not queued.
 */

function mappingFields(mapping: StockEventsSymbolMapping): Record<string, unknown> {
  return {
    instrumentId: mapping.instrumentId,
    stockeventsSymbol: mapping.targetSymbol,
    sync: mapping.sync,
    watchlistId: mapping.watchlistId || null,
  }
}

function liveMapping(id: string): StockEventsSymbolMapping | undefined {
  return useFinancialStateStore().state.stockEvents.symbolMappings.find((item) => item.id === id)
}

/** The instrument may have just been added in this tab: its create goes first. */
function awaitInstrument(instrumentId: string | null): Effect.Effect<void> {
  const trackingId = useFinancialStateStore().state.instruments.find(
    (item) => item.id === instrumentId,
  )?.trackingId
  return trackingId ? awaitQueuedCreate('userInstrument', trackingId) : Effect.void
}

/** Publishes the creation of the mapping with this id, already in the live State. */
export function publishMappingCreate(
  id: string,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    yield* awaitInstrument(liveMapping(id)?.instrumentId ?? null)
    const mapping = liveMapping(id)
    return mapping ? yield* syncCreate('stockeventsMapping', id, mappingFields(mapping)) : true
  })
}

/** Publishes what changed in the mapping since `known`. */
export function publishMappingUpdate(
  known: StockEventsSymbolMapping,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    yield* awaitInstrument(liveMapping(known.id)?.instrumentId ?? null)
    const mapping = liveMapping(known.id)
    if (!mapping) return true
    const changes = changedFields(mappingFields(mapping), mappingFields(known), [
      ['sync', 'watchlistId'],
    ])
    return yield* syncChanges('stockeventsMapping', known.id, changes, mapping.version)
  })
}

/** Publishes the removal of a mapping, with the version the caller saw. */
export function publishMappingRemove({
  id,
  version,
}: StockEventsSymbolMapping): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return syncRemove('stockeventsMapping', id, version)
}
