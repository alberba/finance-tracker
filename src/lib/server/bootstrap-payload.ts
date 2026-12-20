/**
 * Assembles the full private dataset a client needs to initialize its local
 * cache. Extracted from `GET /api/bootstrap` so the round-trip test harness
 * (`tests/integration/server/round-trip/`) can exercise the *same* assembly the
 * route serves without going through HTTP — the read half of
 * store → command → repository → bootstrap → projection.
 *
 * The collections come from the shared private read (`private-read.ts`),
 * which walks the entity registry; only bootstrap-specific data lives here:
 * the sync revision cursor, the year marker and the catalog/quotes-derived
 * `instruments` array.
 *
 * Pure read: it never writes, mirroring the route's contract.
 */

import { Effect } from 'effect'
import type { Database, DatabaseError } from '../../db/database'
import * as marketRepository from '../../db/repositories/market'
import type { MarketInstrumentRow, UserInstrumentRow } from '../../db/repositories/market'
import * as syncRepository from '../../db/repositories/sync'
import { readPrivateDataset, type PrivateDataset } from './private-read'
import { READ_ONLY_ENTITY_TYPES, SYNC_ENTITY_TYPES } from './sync/command-schemas'
import { READ_ONLY_ENTITY_REGISTRY, SYNC_ENTITY_REGISTRY } from './sync/entity-registry'

/** The wire payload: every private collection plus the bootstrap-only metadata. */
export type BootstrapPayload = PrivateDataset & {
  year: number | null
  revision: number
  instruments: Array<MarketInstrumentRow & { userInstrument: UserInstrumentRow }>
}

export function buildBootstrapPayload(
  userId: string,
  year?: number,
): Effect.Effect<BootstrapPayload, DatabaseError, Database> {
  return Effect.gen(function* () {
    const [privateData, revisionRow] = yield* Effect.all(
      [readPrivateDataset(userId, { year }), syncRepository.getRevision(userId)] as const,
      { concurrency: 'unbounded' },
    )

    const instrumentIds = privateData.userInstruments.map(
      (userInstrument) => userInstrument.instrumentId,
    )
    const instrumentRows = yield* marketRepository.listInstrumentsByIds(instrumentIds)
    const instrumentsById = new Map(instrumentRows.map((instrument) => [instrument.id, instrument]))
    const instruments = privateData.userInstruments
      .map((userInstrument) => {
        const instrument = instrumentsById.get(userInstrument.instrumentId)
        if (!instrument) return null
        return { ...instrument, userInstrument }
      })
      .filter((instrument) => instrument !== null)

    // The entity collections travel under their registry names; `settings`,
    // `twrLiquidityAccounts` and `stockeventsCashMappings` are not sync
    // entities and ride along as bootstrap extras. Server-owned integration
    // collections are read-only and travel the same way (#659).
    const entityCollections = Object.fromEntries([
      ...SYNC_ENTITY_TYPES.map((entityType) => {
        const collection = SYNC_ENTITY_REGISTRY[entityType].collection
        return [collection, (privateData as unknown as Record<string, unknown>)[collection]]
      }),
      ...READ_ONLY_ENTITY_TYPES.map((entityType) => {
        const collection = READ_ONLY_ENTITY_REGISTRY[entityType].collection
        return [collection, (privateData as unknown as Record<string, unknown>)[collection]]
      }),
    ])

    return {
      year: year ?? null,
      revision: revisionRow?.revision ?? 0,
      settings: privateData.settings,
      ...entityCollections,
      instruments,
      twrLiquidityAccounts: privateData.twrLiquidityAccounts,
      stockeventsCashMappings: privateData.stockeventsCashMappings,
    } as BootstrapPayload
  })
}
