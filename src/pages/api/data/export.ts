/**
 * `GET /api/data/export` (WP4) — pure read, never writes. Dumps the
 * authenticated user's full private dataset as JSON, for backup or the
 * WP11 rollback path. `integration_credentials` is unconditionally
 * excluded — per the plan, credentials are never exported, encrypted or
 * not (WP12 owns that table; another agent owns its files this wave).
 *
 * The rows come from the shared private read (`private-read.ts`); this route
 * only adds the backup metadata and walks the entity registry (#619) for the
 * collections, applying each entry's `projectExportRow` hook where the
 * backup shape differs (a movement's `tradeDetail` travels as `operation`).
 * `twrLiquidityAccounts` and `stockeventsCashMappings` are not sync entities
 * and ride along as extras, like `settings`.
 */

import type { APIRoute } from 'astro'
import { getDb } from '../../../db/client'
import * as marketRepository from '../../../db/repositories/market'
import { DATA_EXPORT_FORMAT } from '../../../lib/data-export-format'
import { jsonResponse, requirePrincipal, withApiErrorHandling } from '../../../lib/server/api-auth'
import { readPrivateDataset } from '../../../lib/server/private-read'
import { runServer } from '../../../lib/server/runtime'
import { SYNC_ENTITY_TYPES } from '../../../lib/server/sync/command-schemas'
import { SYNC_ENTITY_REGISTRY } from '../../../lib/server/sync/entity-registry'

export const GET: APIRoute = async ({ locals }) =>
  withApiErrorHandling('/api/data/export', async () => {
    const principal = requirePrincipal(locals)
    const db = getDb(locals)
    const userId = principal.userId

    const privateData = await runServer(db, readPrivateDataset(userId))
    // The catalog rows the user's links point at travel as an extra
    // collection (#622): the links alone do not say what an instrument is.
    const instruments = await runServer(
      db,
      marketRepository.listInstrumentsByIds(
        privateData.userInstruments.map((link) => link.instrumentId),
      ),
    )

    const entityCollections = Object.fromEntries(
      SYNC_ENTITY_TYPES.map((entityType) => {
        const entry = SYNC_ENTITY_REGISTRY[entityType]
        const rows = (privateData as unknown as Record<string, unknown>)[entry.collection] as Array<
          Record<string, unknown>
        >
        return [
          entry.collection,
          entry.projectExportRow ? rows.map((row) => entry.projectExportRow!(row)) : rows,
        ]
      }),
    )

    return jsonResponse(
      {
        format: DATA_EXPORT_FORMAT,
        exportedAt: new Date().toISOString(),
        userId,
        settings: privateData.settings,
        ...entityCollections,
        instruments,
        twrLiquidityAccounts: privateData.twrLiquidityAccounts,
        stockeventsCashMappings: privateData.stockeventsCashMappings,
      },
      200,
    )
  })
