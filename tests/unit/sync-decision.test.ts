import { describe, expect, it } from 'vitest'

import type { OutboxEntry } from '../../src/lib/client/outbox'
import {
  decideSyncResult,
  type DecisionContext,
  type SyncCommandResult,
} from '../../src/lib/client/sync-decision'

const CONTEXT: DecisionContext = { readModel: null, lastRefusal: undefined, pendingClosed: false }

const queued = (command: object, extra: Partial<OutboxEntry> = {}) =>
  ({
    seq: 7,
    command: { commandId: 'command-1', ...command },
    enqueuedAt: '2026-01-15T10:00:00.000Z',
    attempts: 0,
    ...extra,
  }) as OutboxEntry

const answer = (result: Partial<SyncCommandResult>) =>
  ({ commandId: 'command-1', ...result }) as SyncCommandResult

const edit = (entityType: string) => ({
  action: 'update',
  entityType,
  entityId: 'row-1',
  baseVersion: 3,
  patch: {},
})
const create = (entityType: string) => ({ action: 'create', entityType, data: { id: 'mine' } })

describe('decideSyncResult', () => {
  it.each([
    {
      when: 'una edición en conflicto se repite sobre la versión del servidor',
      entry: queued(edit('account')),
      result: { status: 'conflict', currentVersion: 9 },
      decision: { kind: 'rebase', target: { seq: 7, baseVersion: 9 } },
    },
    {
      when: 'un alta en conflicto se queda en la cola',
      entry: queued(create('account')),
      result: { status: 'conflict' },
      decision: { kind: 'keep' },
    },
    {
      when: 'lo que otra petición tiene reservado se reenvía más tarde',
      entry: queued(edit('account')),
      result: { status: 'in_progress' },
      decision: { kind: 'resendLater' },
    },
    {
      when: 'una edición rechazada sale de la cola y se avisa',
      entry: queued(edit('account')),
      result: { status: 'rejected' },
      decision: { kind: 'refused', lost: true },
    },
    {
      when: 'editar un pendiente que ya no existe y nadie cerró aquí se avisa',
      entry: queued(edit('pendingMovement')),
      result: { status: 'not_found' },
      decision: { kind: 'refused', lost: true },
    },
  ] as const)(
    'no pierde en silencio un cambio sin aplicar: $when',
    ({ entry, result, decision }) => {
      expect(decideSyncResult(entry, answer(result), CONTEXT)).toMatchObject(decision)
    },
  )

  it('si el servidor ya tenía la fila con otro id, dice a cuál va lo que siga en la cola', () => {
    expect(
      decideSyncResult(
        queued(create('budgetEntry')),
        answer({ status: 'applied', entityId: 'theirs', entity: { id: 'theirs', version: 5 } }),
        CONTEXT,
      ),
    ).toMatchObject({
      kind: 'confirmed',
      replaced: {
        createdId: 'mine',
        row: { entityType: 'budgetEntry', entityId: 'theirs', version: 5 },
      },
    })
  })

  it('un paso rechazado cinco veces sobre la misma versión falla en vez de reenviarse sin fin', () => {
    const step = queued(edit('pendingMovement'), {
      intent: { intentId: 'intent-1', step: 'movement' },
    } as Partial<OutboxEntry>)
    const refusedOver = (baseVersion: number) =>
      decideSyncResult(step, answer({ status: 'conflict' }), {
        ...CONTEXT,
        lastRefusal: { baseVersion, times: 4 },
      })

    expect(refusedOver(3)).toMatchObject({ kind: 'rebuildStep', stalled: true })
    expect(refusedOver(2)).toMatchObject({
      kind: 'rebuildStep',
      stalled: false,
      refusal: { baseVersion: 3, times: 1 },
    })
  })

  it('el vínculo que dejó en la cola una versión antigua se recupera, no se repite', () => {
    const link = queued(edit('transaction'), {
      publication: {
        origin: 'instrumentLink',
        movementId: 'movement-1',
        instrumentId: 'instrument-1',
        generation: 1,
      },
    })

    expect(
      decideSyncResult(link, answer({ status: 'conflict', currentVersion: 9 }), CONTEXT),
    ).toEqual({ kind: 'recoverLink', movementId: 'movement-1', instrumentId: 'instrument-1' })
  })
})
