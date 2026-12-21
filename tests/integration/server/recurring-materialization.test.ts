import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as accountsRepo from '../../../src/db/repositories/accounts'
import * as pendingMovementsRepo from '../../../src/db/repositories/pending-movements'
import * as recurringRulesRepo from '../../../src/db/repositories/recurring-rules'
import * as syncRepo from '../../../src/db/repositories/sync'
import * as transactionsRepo from '../../../src/db/repositories/transactions'
import { runWithDb } from '../../../src/db/database'
import { buildBootstrapPayload } from '../../../src/lib/server/bootstrap-payload'
import {
  ensureOccurrenceForDate,
  materializeOccurrencesForRule,
} from '../../../src/lib/server/recurring/occurrences'
import { applySyncBatch } from '../../../src/lib/server/sync/apply-command'
import { parseSyncBootstrap } from '../../../src/lib/client/sync-read-model'
import { projectSyncState } from '../../../src/lib/client/state-projection'
import { createTestDb, type TestDatabase } from './setup'
import { seedUser } from './repositories/fixtures'

describe('materialización de ocurrencias en servidor (#656)', () => {
  let testDb: TestDatabase

  beforeEach(() => {
    testDb = createTestDb()
  })

  afterEach(() => {
    testDb.close()
  })

  it('materializa las ocurrencias debidas desde regla y fecha de forma idempotente y las expone por sync', async () => {
    const { db } = testDb
    const user = await seedUser(db)
    const account = await runWithDb(
      db,
      accountsRepo.create(user.id, {
        name: 'Corriente',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 0,
      }),
    )
    const category = await runWithDb(
      db,
      accountsRepo.createCategory(user.id, { name: 'Vivienda', kind: 'expense' }),
    )
    const rule = await runWithDb(
      db,
      recurringRulesRepo.create(user.id, {
        id: 'rule-materialize',
        name: 'Alquiler',
        type: 'expense',
        accountId: account.id,
        categoryId: category.id,
        amount: 900,
        currency: 'EUR',
        frequency: 'monthly',
        startDate: '2026-01-01',
        nextRunDate: '2026-01-01',
      }),
    )

    const first = await runWithDb(db, materializeOccurrencesForRule(user.id, rule.id, '2026-03-15'))
    expect(first?.occurrences.map((item) => item.dueDate).sort()).toEqual([
      '2026-01-01',
      '2026-02-01',
      '2026-03-01',
    ])
    expect(first?.created).toHaveLength(3)
    expect(first?.rule).toMatchObject({
      lastExecutionDate: '2026-03-01',
      nextRunDate: '2026-04-01',
    })
    expect(
      first?.occurrences.every((item) => item.ruleSnapshot?.includes('"id":"rule-materialize"')),
    ).toBe(true)

    const changesAfterFirst = await runWithDb(db, syncRepo.listChangesSince(user.id, 0))
    expect(changesAfterFirst.map((change) => `${change.entityType}:${change.changeType}`)).toEqual([
      'pendingMovement:create',
      'pendingMovement:create',
      'pendingMovement:create',
      'recurringRule:update',
    ])

    // Repetir no duplica ni emite cambios nuevos.
    const second = await runWithDb(
      db,
      materializeOccurrencesForRule(user.id, rule.id, '2026-03-15'),
    )
    expect(second?.created).toEqual([])
    expect(second?.occurrences).toHaveLength(3)
    expect(await runWithDb(db, pendingMovementsRepo.listByUser(user.id))).toHaveLength(3)
    expect(await runWithDb(db, syncRepo.listChangesSince(user.id, 0))).toHaveLength(4)

    // La ocurrencia también se puede asegurar desde regla+fecha exacta; si ya
    // existe devuelve la canónica sin crear otra ni emitir cambio.
    const canonicalBefore = await runWithDb(
      db,
      pendingMovementsRepo.findByNaturalKey(user.id, rule.id, '2026-01-01'),
    )
    const ensured = await runWithDb(db, ensureOccurrenceForDate(user.id, rule.id, '2026-01-01'))
    expect(ensured).toMatchObject({
      created: false,
      occurrence: { id: canonicalBefore?.id },
    })
    expect(await runWithDb(db, syncRepo.listChangesSince(user.id, 0))).toHaveLength(4)

    const ensuredNew = await runWithDb(db, ensureOccurrenceForDate(user.id, rule.id, '2026-04-01'))
    expect(ensuredNew).toMatchObject({ created: true, occurrence: { dueDate: '2026-04-01' } })
    expect(await runWithDb(db, syncRepo.listChangesSince(user.id, 0))).toHaveLength(5)

    // Bootstrap → decodificación → State: las ocurrencias del servidor llegan
    // al read model y a la proyección sin esperar al cliente.
    const payload = await runWithDb(db, buildBootstrapPayload(user.id))
    expect(payload.pendingMovements).toHaveLength(4)
    expect(payload.pendingMovements.map((item) => item.dueDate).sort()).toEqual([
      '2026-01-01',
      '2026-02-01',
      '2026-03-01',
      '2026-04-01',
    ])
    const state = projectSyncState(parseSyncBootstrap(payload), 2026)
    expect(state.pendingMovements).toHaveLength(4)
    expect(state.pendingMovements[0]).toMatchObject({
      ruleId: 'rule-materialize',
      status: 'pending',
    })
  })

  it('dos dispositivos que crean la misma ocurrencia convergen en una sola fila canónica', async () => {
    const { db } = testDb
    const user = await seedUser(db)
    const account = await runWithDb(
      db,
      accountsRepo.create(user.id, {
        name: 'Corriente',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 0,
      }),
    )
    const category = await runWithDb(
      db,
      accountsRepo.createCategory(user.id, { name: 'Vivienda', kind: 'expense' }),
    )
    const rule = await runWithDb(
      db,
      recurringRulesRepo.create(user.id, {
        name: 'Alquiler',
        type: 'expense',
        accountId: account.id,
        categoryId: category.id,
        amount: 900,
        currency: 'EUR',
        frequency: 'monthly',
        startDate: '2026-01-01',
        nextRunDate: '2026-04-01',
      }),
    )
    const commandData = (id: string) => ({
      id,
      recurringRuleId: rule.id,
      accountId: account.id,
      categoryId: category.id,
      amount: 900,
      currency: 'EUR',
      dueDate: '2026-04-01',
      type: 'expense',
      description: 'Alquiler',
      status: 'pending',
    })

    const deviceA = await runWithDb(
      db,
      applySyncBatch(user.id, [
        {
          commandId: 'device-a-create',
          action: 'create',
          entityType: 'pendingMovement',
          data: commandData('device-a-occurrence'),
        },
      ]),
    )
    const deviceB = await runWithDb(
      db,
      applySyncBatch(user.id, [
        {
          commandId: 'device-b-create',
          action: 'create',
          entityType: 'pendingMovement',
          data: commandData('device-b-occurrence'),
        },
      ]),
    )

    expect(deviceA.results[0]).toMatchObject({
      status: 'applied',
      entityId: 'device-a-occurrence',
    })
    expect(deviceB.results[0]).toMatchObject({
      status: 'noop',
      entityId: 'device-a-occurrence',
      occurrenceId: 'device-a-occurrence',
      resolution: { occurrenceId: 'device-a-occurrence', transactionId: null },
    })
    expect(await runWithDb(db, pendingMovementsRepo.listByUser(user.id))).toHaveLength(1)
    expect(
      await runWithDb(db, pendingMovementsRepo.get(user.id, 'device-b-occurrence')),
    ).toBeUndefined()
  })

  it('borrar una regla por sync elimina las abiertas, conserva la cumplida y publica ambos cambios', async () => {
    const { db } = testDb
    const user = await seedUser(db)
    const account = await runWithDb(
      db,
      accountsRepo.create(user.id, {
        name: 'Corriente',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 0,
      }),
    )
    const category = await runWithDb(
      db,
      accountsRepo.createCategory(user.id, { name: 'Vivienda', kind: 'expense' }),
    )
    const rule = await runWithDb(
      db,
      recurringRulesRepo.create(user.id, {
        id: 'rule-delete-sync',
        name: 'Alquiler',
        type: 'expense',
        accountId: account.id,
        categoryId: category.id,
        amount: 900,
        currency: 'EUR',
        frequency: 'monthly',
        startDate: '2026-01-01',
        nextRunDate: '2026-04-01',
      }),
    )
    const movement = await runWithDb(
      db,
      transactionsRepo.create(user.id, {
        accountId: account.id,
        categoryId: category.id,
        type: 'expense',
        date: '2026-04-01',
        amount: -900,
        currency: 'EUR',
        description: 'Alquiler',
      }),
    )
    await runWithDb(
      db,
      pendingMovementsRepo.create(user.id, {
        id: 'occ-open-delete',
        recurringRuleId: rule.id,
        accountId: account.id,
        categoryId: category.id,
        amount: 900,
        currency: 'EUR',
        dueDate: '2026-05-01',
        type: 'expense',
        description: 'Alquiler',
      }),
    )
    await runWithDb(
      db,
      pendingMovementsRepo.create(user.id, {
        id: 'occ-fulfilled-delete',
        recurringRuleId: rule.id,
        accountId: account.id,
        categoryId: category.id,
        amount: 900,
        currency: 'EUR',
        dueDate: '2026-04-01',
        type: 'expense',
        description: 'Alquiler',
        transactionId: movement.id,
        status: 'confirmed',
      }),
    )
    const before = await runWithDb(db, syncRepo.getRevision(user.id))
    const removed = await runWithDb(
      db,
      applySyncBatch(user.id, [
        {
          commandId: 'remove-rule-sync',
          action: 'remove',
          entityType: 'recurringRule',
          entityId: rule.id,
          baseVersion: rule.version,
        },
      ]),
    )
    expect(removed.results[0].status).toBe('applied')
    expect(
      await runWithDb(db, pendingMovementsRepo.get(user.id, 'occ-open-delete')),
    ).toBeUndefined()

    const changes = await runWithDb(db, syncRepo.listChangesSince(user.id, before?.revision ?? 0))
    expect(changes.map((change) => `${change.entityType}:${change.changeType}`).sort()).toEqual(
      ['pendingMovement:remove', 'pendingMovement:update', 'recurringRule:remove'].sort(),
    )
    const updatedChange = changes.find(
      (change) => change.entityType === 'pendingMovement' && change.changeType === 'update',
    )!
    const updatedOccurrencePayload = JSON.parse(updatedChange.payload ?? 'null') as Record<
      string,
      unknown
    >
    expect(updatedOccurrencePayload).toMatchObject({
      id: 'occ-fulfilled-delete',
      recurringRuleId: null,
      status: 'confirmed',
    })

    const payload = await runWithDb(db, buildBootstrapPayload(user.id))
    const state = projectSyncState(parseSyncBootstrap(payload), 2026)
    expect(state.recurringRules).toEqual([])
    expect(state.pendingMovements).toHaveLength(1)
    expect(state.pendingMovements[0]).toMatchObject({
      id: 'occ-fulfilled-delete',
      ruleId: 'rule-delete-sync',
      status: 'confirmed',
      transactionId: movement.id,
    })
    expect(state.transactions[0].occurrenceId).toBe('occ-fulfilled-delete')
  })
})
