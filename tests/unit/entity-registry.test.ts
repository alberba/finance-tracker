import { describe, expect, it } from 'vitest'
import { SYNC_ENTITY_REGISTRY } from '../../src/lib/server/sync/entity-registry'
import { emptyReadModel, parseSyncBootstrap } from '../../src/lib/client/sync-read-model'
import { SYNC_ENTITY_TYPES } from '../../src/lib/server/sync/command-schemas'
import { getTableConfig } from 'drizzle-orm/sqlite-core'

/** The collection and table each entity owns, as migrations and the bootstrap declare them. */
const EXPECTED = {
  account: { collection: 'accounts', table: 'accounts' },
  category: { collection: 'categories', table: 'categories' },
  transaction: { collection: 'transactions', table: 'transactions' },
  subscription: { collection: 'subscriptions', table: 'subscriptions' },
  recurringRule: { collection: 'recurringRules', table: 'recurring_rules' },
  pendingMovement: { collection: 'pendingMovements', table: 'pending_movements' },
  budgetEntry: { collection: 'budgetEntries', table: 'budget_entries' },
  goal: { collection: 'goals', table: 'goals' },
  contribution: { collection: 'contributions', table: 'contributions' },
  userInstrument: { collection: 'userInstruments', table: 'user_instruments' },
  wealthSnapshot: { collection: 'wealthSnapshots', table: 'wealth_snapshots' },
  stockeventsMapping: {
    collection: 'stockeventsSymbolMappings',
    table: 'stockevents_symbol_mappings',
  },
  stockeventsCashEntry: {
    collection: 'stockeventsCashSyncEntries',
    table: 'stockevents_cash_sync_entries',
  },
} as const

describe('el registro por entidad ata colección, tabla y repositorio a cada SyncEntityType', () => {
  it('cubre exactamente los SYNC_ENTITY_TYPES, sin listas paralelas', () => {
    expect(Object.keys(SYNC_ENTITY_REGISTRY).sort()).toEqual([...SYNC_ENTITY_TYPES].sort())
  })

  it('declara la colección y la tabla de cada entidad', () => {
    for (const entityType of SYNC_ENTITY_TYPES) {
      const entry = SYNC_ENTITY_REGISTRY[entityType]
      expect(entry.collection, entityType).toBe(EXPECTED[entityType].collection)
      expect(getTableConfig(entry.table).name, entityType).toBe(EXPECTED[entityType].table)
    }
  })

  it('ofrece carga, listado, alta, edición y borrado de cada entidad', () => {
    for (const entityType of SYNC_ENTITY_TYPES) {
      const entry = SYNC_ENTITY_REGISTRY[entityType]
      for (const op of ['get', 'list', 'create', 'update', 'remove'] as const) {
        expect(
          typeof (entry.repository as Record<string, unknown>)[op],
          `${entityType}.${op}`,
        ).toBe('function')
      }
    }
  })

  it('el modelo de lectura vacío y el bootstrap cubren las colecciones del registro', () => {
    const model = emptyReadModel()
    for (const entityType of SYNC_ENTITY_TYPES) {
      const collection = SYNC_ENTITY_REGISTRY[entityType].collection
      expect(model[collection as keyof typeof model], collection).toEqual([])
      const broken = { ...model, [collection]: undefined }
      expect(() => parseSyncBootstrap(broken), collection).toThrow(
        'El bootstrap recibido no es válido.',
      )
    }
  })
})
