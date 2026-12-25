import { describe, expect, it } from 'vitest'
import {
  READ_ONLY_ENTITY_REGISTRY,
  SYNC_ENTITY_REGISTRY,
} from '../../src/lib/server/sync/entity-registry'
import { emptyReadModel, parseSyncBootstrap } from '../../src/lib/client/sync-read-model'
import {
  READ_ONLY_ENTITY_TYPES,
  SYNC_ENTITY_TYPES,
  syncBatchSchema,
} from '../../src/lib/server/sync/command-schemas'

describe('el registro por entidad ata colección, tabla y repositorio a cada SyncEntityType', () => {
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

describe('el registro de entidades de solo lectura de integraciones (#659)', () => {
  it('el bootstrap vacío y los cambios rechazan escribir entidades de solo lectura por comando', () => {
    const model = emptyReadModel()
    for (const entityType of READ_ONLY_ENTITY_TYPES) {
      const collection = READ_ONLY_ENTITY_REGISTRY[entityType].collection
      expect(model[collection as keyof typeof model], collection).toEqual([])
      const broken = { ...model, [collection]: undefined }
      expect(() => parseSyncBootstrap(broken), collection).toThrow(
        'El bootstrap recibido no es válido.',
      )
      expect(
        syncBatchSchema.safeParse({
          commands: [
            {
              commandId: `forbidden-${entityType}`,
              action: 'create',
              entityType,
              data: {},
            },
          ],
        }).success,
      ).toBe(false)
    }
  })
})
