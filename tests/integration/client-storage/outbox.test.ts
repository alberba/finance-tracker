import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  InvalidCommandError,
  acknowledge,
  clear,
  count,
  enqueue,
  listAll,
  openStorage,
  recordFailure,
  wipeOutbox,
} from '../../helpers/client-storage'
import { OUTBOX_DB_VERSION } from '../../../src/lib/client/outbox'

const USER_ID = 'user-outbox-test'

describe('outbox', () => {
  let db: Awaited<ReturnType<typeof openStorage>>

  beforeEach(async () => {
    await wipeOutbox(USER_ID)
    db = await openStorage(USER_ID)
  })

  afterEach(async () => {
    db.close()
    await wipeOutbox(USER_ID)
  })

  it('conserva los comandos y las generaciones al subir de la versión 2 a la actual', async () => {
    const upgradeUser = 'user-outbox-upgrade-b'
    const name = `finance-tracker-outbox:${upgradeUser}`
    await wipeOutbox(upgradeUser)
    // The #489 build: version 2 with commands and movementPublications.
    const previous = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 2)
      request.onupgradeneeded = () => {
        request.result.createObjectStore('commands', { keyPath: 'seq', autoIncrement: true })
        request.result.createObjectStore('movementPublications', { keyPath: 'id' })
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise<void>((resolve, reject) => {
      const tx = previous.transaction(['commands', 'movementPublications'], 'readwrite')
      tx.objectStore('commands').add({
        command: { commandId: 'queued-command', action: 'noop' },
        enqueuedAt: '2026-11-01T10:00:00.000Z',
        attempts: 0,
      })
      tx.objectStore('movementPublications').put({
        id: 'movement-queued',
        generation: 3,
        status: 'active',
        type: 'expense',
        instrumentId: null,
        unlinked: false,
        writerId: 'tab',
        origin: 'movement',
        fingerprint: 'f',
        updatedAt: '2026-11-01T10:00:00.000Z',
      })
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    previous.close()

    const upgraded = await openStorage(upgradeUser)
    try {
      const entries = await listAll(upgraded)
      expect(entries.map((entry) => entry.command.commandId)).toEqual(['queued-command'])
      const tx = upgraded.outbox.transaction('movementPublications', 'readonly')
      const record = await new Promise<{ generation: number }>((resolve, reject) => {
        const request = tx.objectStore('movementPublications').get('movement-queued')
        request.onsuccess = () => resolve(request.result as { generation: number })
        request.onerror = () => reject(request.error)
      })
      expect(record.generation).toBe(3)
      expect(upgraded.outbox.version).toBe(OUTBOX_DB_VERSION)
    } finally {
      upgraded.close()
      await wipeOutbox(upgradeUser)
    }
  })

  it("rejects a create whose per-entity data carries a field the schema doesn't declare (issue #138)", async () => {
    await expect(
      enqueue(db, {
        action: 'create',
        entityType: 'account',
        data: {
          name: 'Cuenta',
          kind: 'cash',
          currency: 'EUR',
          openingBalance: 0,
          bogusField: 'no destino',
        },
      }),
    ).rejects.toBeInstanceOf(InvalidCommandError)
    expect(await count(db)).toBe(0)
  })

  it("rejects an update whose per-entity patch carries a field the schema doesn't declare (issue #138)", async () => {
    await expect(
      enqueue(db, {
        action: 'update',
        entityType: 'account',
        entityId: 'acc-1',
        baseVersion: 0,
        patch: { name: 'Nueva', bogusField: 'no destino' },
      }),
    ).rejects.toBeInstanceOf(InvalidCommandError)
    expect(await count(db)).toBe(0)
  })

  it('rechaza una confirmación con un campo que el servidor no conoce', async () => {
    const movement = {
      id: 'tx-1',
      accountId: 'acc-1',
      categoryId: 'cat-1',
      type: 'expense',
      date: '2026-02-01',
      description: 'Alquiler',
      amount: 900,
      currency: 'EUR',
    }
    const confirmation = (transaction: Record<string, unknown>) =>
      enqueue(db, {
        action: 'confirmOccurrence',
        occurrenceId: 'occ-1',
        recurringRuleId: 'rule-1',
        dueDate: '2026-02-01',
        occurrence: {},
        transaction,
      })

    await expect(confirmation({ ...movement, bogusField: 'x' })).rejects.toBeInstanceOf(
      InvalidCommandError,
    )
    expect(await count(db)).toBe(0)
    await confirmation(movement)
    expect(await count(db)).toBe(1)
  })

  it('pliega el contenido nuevo en un create que aún no se ha enviado', async () => {
    const first = await enqueue(db, {
      action: 'create',
      entityType: 'account',
      data: { id: 'acc-fold', name: 'Cuenta', kind: 'cash', currency: 'EUR', openingBalance: 0 },
    })
    const folded = await enqueue(db, {
      action: 'create',
      entityType: 'account',
      data: {
        id: 'acc-fold',
        name: 'Cuenta renombrada',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 0,
      },
    })

    expect(folded.seq).toBe(first.seq)
    expect(folded.command.commandId).toBe(first.command.commandId)
    const [entry] = await listAll(db)
    expect(entry.command).toMatchObject({
      action: 'create',
      data: { id: 'acc-fold', name: 'Cuenta renombrada' },
    })
    expect(await count(db)).toBe(1)
  })

  it('no reescribe el contenido de un create ya enviado: publica otro comando con identidad nueva', async () => {
    const first = await enqueue(db, {
      action: 'create',
      entityType: 'account',
      data: { id: 'acc-sent', name: 'Cuenta', kind: 'cash', currency: 'EUR', openingBalance: 0 },
    })
    // The command may already be on the wire with its uncertain outcome.
    await recordFailure(db, first.seq, 'timeout')

    const changed = await enqueue(db, {
      action: 'create',
      entityType: 'account',
      data: {
        id: 'acc-sent',
        name: 'Cuenta corregida',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 0,
      },
    })

    expect(changed.seq).not.toBe(first.seq)
    expect(changed.command.commandId).not.toBe(first.command.commandId)
    expect(changed.command).toMatchObject({
      action: 'update',
      entityType: 'account',
      entityId: 'acc-sent',
      baseVersion: 0,
      patch: { name: 'Cuenta corregida' },
    })
    expect((changed.command as { patch: Record<string, unknown> }).patch).not.toHaveProperty('id')
    expect(await count(db)).toBe(2)
    // The already-sent create keeps its exact content for an idempotent resend.
    const queued = await listAll(db)
    expect(queued[0].command).toMatchObject({ data: { name: 'Cuenta' } })
  })

  it('acknowledge removes entries from the queue', async () => {
    const entry = await enqueue(db, { action: 'noop' })
    await acknowledge(db, [entry.seq])
    expect(await count(db)).toBe(0)
  })

  it('recordFailure increments attempts without dequeuing', async () => {
    const entry = await enqueue(db, { action: 'noop' })
    await recordFailure(db, entry.seq, 'network error')
    const [reloaded] = await listAll(db)
    expect(reloaded?.attempts).toBe(1)
    expect(reloaded?.lastError).toBe('network error')
    expect(await count(db)).toBe(1)
  })

  it('clear empties the whole outbox', async () => {
    await enqueue(db, { action: 'noop' })
    await enqueue(db, { action: 'noop' })
    await clear(db)
    expect(await count(db)).toBe(0)
  })
})
