import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import * as accounts from '../../../src/db/repositories/accounts'
import * as credentials from '../../../src/db/repositories/integration-credentials'
import * as integrations from '../../../src/db/repositories/integrations'
import * as market from '../../../src/db/repositories/market'
import * as pendingMovements from '../../../src/db/repositories/pending-movements'
import * as recurringRules from '../../../src/db/repositories/recurring-rules'
import * as symbolMappings from '../../../src/db/repositories/stockevents-symbol-mappings'
import * as transactions from '../../../src/db/repositories/transactions'
import * as userSettings from '../../../src/db/repositories/user-settings'
import * as users from '../../../src/db/repositories/users'
import { runInTransaction } from '../../../src/db/repositories/shared'
import { runWithDb } from '../../../src/db/database'
import {
  buildStockEventsTransactionPayload,
  type StockEventsTransactionPayload,
} from '../../../src/domain/stockevents/transaction-payload'
import { restoreBackup, readBackup } from '../../../src/lib/server/data-backup'
import type { NormalizedExternalRecord } from '../../../src/lib/server/integrations/contract'
import {
  configureIntegration,
  confirmIntegrationPreview,
  previewIntegration,
  syncIntegration,
} from '../../../src/lib/server/integrations/engine'
import {
  AUTOMATIC_SYNC_FIRST_DELAY_MS,
  startAutomaticSync,
} from '../../../src/lib/server/integrations/automatic-sync'
import { registerProviderAdapter } from '../../../src/lib/server/integrations/registry'
import {
  fulfilOccurrenceWithParts,
  listPendingReconciliationReviews,
  mergeImportedTwin,
  resolveReconciliationReview,
} from '../../../src/lib/server/reconciliation/service'
import { POST as postTransaction } from '../../../src/pages/api/stockevents/transactions'
import { runServer } from '../../../src/lib/server/runtime'
import {
  RETRY_DELAYS_MS,
  countUndelivered,
  deliverPendingTrades,
  retryUndelivered,
  sendRecordedTrade,
} from '../../../src/lib/server/stockevents-deliveries'
import {
  createFakeProviderAdapter,
  FAKE_PROVIDER_ID,
  FAKE_PROVIDER_TOKEN,
  type FakeProviderController,
} from '../../fixtures/fake-provider-adapter'
import { createTestDb, type TestDatabase } from './setup'

vi.mock('../../../src/db/client', () => ({ getDb: () => testDb.db }))

const env = { DATA_ENCRYPTION_KEY: btoa('a'.repeat(32)) }
const TURNED_ON = '2026-06-01T10:00:00.000Z'
const BEFORE = '2026-06-01T09:59:00.000Z'
const AFTER = '2026-06-01T10:05:00.000Z'
const MINUTE = 60_000

/** Stock Events: keeps what is created, once per `Idempotency-Key`, which it never forgets. */
class FakeStockEvents {
  created = new Map<string, Record<string, unknown>>()
  posts: string[] = []
  bodies: string[] = []
  errorCode: string | undefined
  status = 201
  revokedKeys = new Set<string>()
  /** The transaction is created but its answer never arrives. */
  losesAnswer = false
  onPost: () => Promise<void> = async () => {}

  request = (async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>
    if (!url.endsWith('/transactions')) return Response.json({ data: [] })
    const key = headers['Idempotency-Key']
    this.posts.push(key)
    this.bodies.push(String(init.body))
    await this.onPost()
    if (this.revokedKeys.has(headers.Authorization)) return Response.json({}, { status: 401 })
    if (this.status >= 400) {
      return Response.json({ error: { code: this.errorCode } }, { status: this.status })
    }
    const body = JSON.parse(String(init.body))
    const earlier = this.created.get(key)
    if (earlier && JSON.stringify(earlier) !== JSON.stringify(body)) {
      return Response.json({ error: { code: 'idempotency_key_conflict' } }, { status: 409 })
    }
    this.created.set(key, body)
    if (this.losesAnswer) throw new Error('socket hang up')
    return Response.json({ data: { id: key } }, { status: 201 })
  }) as typeof fetch
}

let testDb: TestDatabase
let broker: FakeProviderController
let stockEvents: FakeStockEvents

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(TURNED_ON) })
  testDb = createTestDb()
  broker = createFakeProviderAdapter()
  registerProviderAdapter(broker.adapter)
  stockEvents = new FakeStockEvents()
})
afterEach(() => {
  testDb.close()
  vi.useRealTimers()
})

const db = <A, E>(effect: Parameters<typeof runWithDb<A, E>>[1]) => runWithDb(testDb.db, effect)
const run = <A, E>(effect: Parameters<typeof runServer<A, E>>[1]) =>
  runServer(testDb.db, effect, stockEvents.request)
const deliver = () => run(deliverPendingTrades(env))
const wait = (ms: number) => vi.setSystemTime(Date.now() + ms)

function trade(externalId: string, executedAt = AFTER) {
  return {
    externalId,
    executedAt,
    timeZone: 'Europe/Madrid',
    side: 'buy' as const,
    symbol: 'ACME',
    quantity: '2',
    unitPrice: '50',
    fee: '0.25',
    amount: '100.25',
    currency: 'EUR',
    compatibility: 'compatible' as const,
  }
}

/** Someone with the provider imported and Stock Events connected, its switch on. */
async function person(email = 'owner@example.com', { list = true, importedTrades = true } = {}) {
  const { id: userId } = await db(users.create({ email }))
  const [cash, investment] = await Promise.all(
    (['cash', 'investment'] as const).map((kind) =>
      db(accounts.create(userId, { name: kind, kind, currency: 'EUR', openingBalance: 0 })),
    ),
  )
  const { instrumentId } = await db(
    market.createUserInstrument(userId, {
      symbol: 'ACME',
      market: 'XETRA',
      type: 'etf',
      currency: 'EUR',
    }),
  )
  broker.state.resolvedInstrumentId = instrumentId
  await db(
    symbolMappings.create(userId, {
      instrumentId,
      stockeventsSymbol: 'ACME.DE',
      sync: list,
      watchlistId: list ? `lista-${email}` : null,
    }),
  )
  await db(credentials.create(userId, { provider: 'stockevents', secret: `key-${email}` }, env))
  await db(
    userSettings.create(userId, {
      stockeventsEnabled: true,
      stockeventsImportedTrades: importedTrades,
    }),
  )
  const connection = await run(
    configureIntegration(
      userId,
      {
        provider: FAKE_PROVIDER_ID,
        accountId: cash.id,
        settings: { startAt: Date.parse('2026-01-01T00:00:00.000Z'), timeZone: 'Europe/Madrid' },
        credentialSecret: JSON.stringify({ token: FAKE_PROVIDER_TOKEN }),
      },
      env,
    ),
  )
  return { userId, cash, investment, instrumentId, connectionId: connection.id }
}
type Person = Awaited<ReturnType<typeof person>>

async function firstImport({ userId, connectionId }: Person, records: NormalizedExternalRecord[]) {
  broker.state.records = records
  const preview = await run(previewIntegration(userId, connectionId, env))
  await run(confirmIntegrationPreview(userId, preview.id, []))
}

async function sync({ userId, connectionId }: Person, records: NormalizedExternalRecord[]) {
  broker.state.records = records
  return run(syncIntegration(userId, connectionId, env))
}

/** A person whose first import is done, and a later trade imported but not sent yet. */
async function withImportedTrade() {
  const owner = await person()
  await firstImport(owner, [])
  wait(10 * MINUTE)
  await sync(owner, [trade('ext-1')])
  return owner
}

const sent = () => [...stockEvents.created.values()]
const movements = (userId: string) => db(transactions.listByUser(userId))
const left = (userId: string) => db(countUndelivered(userId))
const byHand = ({ cash, investment, instrumentId }: Person) => ({
  accountId: cash.id,
  destinationAccountId: investment.id,
  type: 'investment',
  date: '2026-06-01',
  description: 'Compra a mano',
  amount: 100.25,
  currency: 'EUR',
  operation: {
    instrumentId,
    side: 'buy' as const,
    units: 2,
    unitPrice: 50,
    fee: 0.25,
    exchange: null,
  },
})

describe('envío a Stock Events de lo que importa el servidor', () => {
  it('envía lo ejecutado desde que se encendió y nunca el historial, aunque se importe después', async () => {
    const owner = await person()
    wait(10 * MINUTE)
    await firstImport(owner, [trade('vieja', BEFORE), trade('nueva')])
    await deliver()

    expect(await movements(owner.userId)).toHaveLength(2)
    expect(sent()).toEqual([
      expect.objectContaining({
        watchlistId: 'lista-owner@example.com',
        symbol: 'ACME.DE',
        change: 2,
        price: 50,
        feesAmount: 0.25,
        type: 'buy',
      }),
    ])
  })

  it('reimportar la misma operación no la envía otra vez', async () => {
    const owner = await withImportedTrade()
    await deliver()
    await sync(owner, [trade('ext-1')])
    wait(60 * MINUTE)
    await deliver()

    expect(stockEvents.posts).toHaveLength(1)
  })

  it.each([
    { title: 'apagado', options: { importedTrades: false } },
    { title: 'con un activo sin lista', options: { list: false } },
  ])('$title no envía nada', async ({ options }) => {
    const owner = await person(undefined, options)
    wait(10 * MINUTE)
    await firstImport(owner, [trade('ext-1')])
    // Given a list, or turned on, before the next pass: what was already imported stays out.
    const [mapping] = await db(symbolMappings.listByUser(owner.userId))
    await db(
      symbolMappings.update(owner.userId, mapping.id, { sync: true, watchlistId: 'lista-nueva' }),
    )
    await deliver()

    expect(stockEvents.posts).toEqual([])
    expect(await left(owner.userId)).toBe(0)
  })

  it('apagarlo y volver a encenderlo no envía lo que había quedado de antes', async () => {
    const owner = await withImportedTrade()
    await db(userSettings.update(owner.userId, { stockeventsImportedTrades: false }))
    await db(userSettings.update(owner.userId, { stockeventsImportedTrades: true }))
    await deliver()

    expect(stockEvents.posts).toEqual([])
  })

  it('encenderlo otra vez desde otro dispositivo no cambia desde cuándo cuenta', async () => {
    const owner = await person()
    wait(10 * MINUTE)
    await db(userSettings.update(owner.userId, { stockeventsImportedTrades: true }))
    await firstImport(owner, [trade('ext-1')])
    await deliver()

    expect(sent()).toHaveLength(1)
  })

  it.each([
    { mode: 'reemplazando', replace: true },
    { mode: 'añadiendo', replace: false },
  ])(
    'restaurar una copia $mode no envía lo que trae ni lo que se reimporta',
    async ({ replace }) => {
      const owner = await person()
      await firstImport(owner, [])
      const copy = JSON.parse(JSON.stringify(await readBackup(testDb.db, owner.userId)))
      wait(10 * MINUTE)
      await sync(owner, [trade('ext-1')])
      // Two assets cannot share a ticker: when adding, the copy's mapping takes the place of this one.
      testDb.sqlite
        .prepare('DELETE FROM stockevents_symbol_mappings WHERE user_id = ?')
        .run(owner.userId)
      await runInTransaction(testDb.db, (tx) => restoreBackup(tx, owner.userId, copy, { replace }))
      const restored = (await db(integrations.listConnectionsByUser(owner.userId))).at(-1)!
      const before = (await movements(owner.userId)).length
      await sync({ ...owner, connectionId: restored.id }, [trade('ext-1')])
      await deliver()

      expect(await movements(owner.userId)).toHaveLength(before + 1)
      expect(stockEvents.posts).toEqual([])
    },
  )

  it('lo de una persona va con su clave y su lista, y el fallo de otra no lo detiene', async () => {
    const owner = await withImportedTrade()
    const other = await person('other@example.com')
    await firstImport(other, [])
    wait(20 * MINUTE)
    await sync(other, [trade('ext-2', '2026-06-01T10:20:00.000Z')])
    stockEvents.revokedKeys.add('Bearer key-owner@example.com')
    await deliver()

    expect(sent()).toEqual([expect.objectContaining({ watchlistId: 'lista-other@example.com' })])
    expect(await left(owner.userId)).toBe(1)
    expect(await left(other.userId)).toBe(0)
  })
})

describe('una sola vez por compra', () => {
  it('un corte después de crearla allí la repite con la misma clave y no la duplica', async () => {
    const owner = await withImportedTrade()
    stockEvents.losesAnswer = true
    await deliver()
    expect(await left(owner.userId)).toBe(1)

    stockEvents.losesAnswer = false
    wait(RETRY_DELAYS_MS[0])
    await deliver()

    expect(new Set(stockEvents.posts).size).toBe(1)
    expect(stockEvents.posts).toHaveLength(2)
    expect(sent()).toHaveLength(1)
    expect(await left(owner.userId)).toBe(0)
  })

  it('si el movimiento cambia tras un corte, Stock Events ya la tiene y cuenta como enviada', async () => {
    const owner = await withImportedTrade()
    stockEvents.losesAnswer = true
    await deliver()
    stockEvents.losesAnswer = false
    await sync(owner, [{ ...trade('ext-1'), quantity: '3', amount: '150.25' }])
    wait(RETRY_DELAYS_MS[0])
    await deliver()
    expect(await left(owner.userId)).toBe(0)

    wait(30 * 24 * 60 * MINUTE)
    await deliver()
    expect(stockEvents.posts).toHaveLength(2)
    expect(sent()).toEqual([expect.objectContaining({ change: 2 })])
  })

  it.each(['idempotency_key_in_progress', undefined])(
    'un 409 con código %s es temporal: se reintenta',
    async (code) => {
      const owner = await withImportedTrade()
      stockEvents.status = 409
      stockEvents.errorCode = code
      await deliver()
      expect(await left(owner.userId)).toBe(1)

      stockEvents.status = 201
      wait(RETRY_DELAYS_MS[0])
      await deliver()
      expect(sent()).toHaveLength(1)
      expect(await left(owner.userId)).toBe(0)
    },
  )

  it.each([
    { title: 'con hora y comisión', time: '18:42', fee: 0.25, toCash: undefined },
    { title: 'sin hora ni comisión', time: undefined, fee: 0, toCash: false },
    { title: 'moviendo el efectivo', time: '18:42', fee: 0.25, toCash: true },
  ])(
    'lo que reintenta el servidor es idéntico a lo que mandó el navegador: $title',
    async ({ time, fee, toCash }) => {
      const owner = await person()
      const manual = byHand(owner)
      const operation = { ...manual.operation, units: 0.00123457, unitPrice: 40512.123456789, fee }
      const movement = await db(
        transactions.create(owner.userId, { ...manual, time, amount: 50.02, operation }),
      )
      const transaction = buildStockEventsTransactionPayload(
        {
          ...operation,
          exchange: undefined,
          type: 'investment',
          date: manual.date,
          time,
          symbol: 'ACME',
          movementCurrency: 'EUR',
        },
        'lista-owner@example.com',
        'EUR',
        'ACME.DE',
        toCash,
      )
      vi.stubGlobal('fetch', stockEvents.request)
      onTestFinished(() => void vi.unstubAllGlobals())
      stockEvents.losesAnswer = true
      const answer = await postTransaction({
        request: new Request('https://app.example/api/stockevents/transactions', {
          method: 'POST',
          body: JSON.stringify({ transaction, movementId: movement.id }),
        }),
        locals: {
          principal: { userId: owner.userId, email: 'owner@example.com', provider: 'password' },
          runtimeEnv: env,
        },
      } as never)
      expect(answer.status).toBe(502)
      stockEvents.losesAnswer = false
      wait(RETRY_DELAYS_MS[0])
      await deliver()

      expect(stockEvents.bodies).toHaveLength(2)
      expect(stockEvents.bodies[1]).toBe(stockEvents.bodies[0])
    },
  )

  it('un proceso que muere a medias deja el envío para el siguiente', async () => {
    const owner = await withImportedTrade()
    // Reserved by a process that never came back.
    testDb.sqlite.exec(
      `UPDATE stockevents_deliveries SET status = 'sending', attempts = 1, next_attempt_at = ${Date.now() + MINUTE}`,
    )
    await deliver()
    expect(stockEvents.posts).toEqual([])
    wait(MINUTE)
    await deliver()
    expect(sent()).toHaveLength(1)
    expect(await left(owner.userId)).toBe(0)
  })

  it('dos procesos a la vez, o «Reintentar» mientras se envía, no la envían dos veces', async () => {
    const owner = await withImportedTrade()
    stockEvents.status = 503
    await deliver()
    wait(RETRY_DELAYS_MS[0])
    stockEvents.status = 201
    stockEvents.onPost = async () => {
      stockEvents.onPost = async () => {}
      await deliver()
      await run(retryUndelivered(owner.userId, env))
    }
    await deliver()

    expect(stockEvents.posts).toHaveLength(2)
  })

  describe('con una compra recurrente', () => {
    async function occurrenceOf(owner: Person) {
      const { cash, investment, instrumentId, userId } = owner
      const template = {
        accountId: cash.id,
        destinationAccountId: investment.id,
        type: 'investment',
        description: 'Compra mensual',
        amount: 100.25,
        currency: 'EUR',
        instrumentId,
        side: 'buy' as const,
        units: 2,
        unitPrice: 50,
        fee: 0.25,
      }
      const rule = await db(
        recurringRules.create(userId, {
          ...template,
          name: 'Compra mensual',
          frequency: 'monthly',
          startDate: '2026-06-01',
        }),
      )
      const occurrence = await db(
        pendingMovements.create(userId, {
          ...template,
          recurringRuleId: rule.id,
          dueDate: '2026-06-01',
          status: 'pending',
        }),
      )
      return occurrence.id
    }
    async function withOccurrence() {
      const owner = await person()
      await firstImport(owner, [])
      const occurrenceId = await occurrenceOf(owner)
      wait(10 * MINUTE)
      return { ...owner, occurrenceId }
    }
    const payload = {
      watchlistId: 'lista-owner@example.com',
      symbol: 'ACME.DE',
      date: '2026-06-01T12:05:00Z',
      change: 2,
      price: 50,
      priceCurrency: 'EUR',
      type: 'buy' as const,
    }

    it('la que ya se confirmó no se vuelve a enviar al importarla', async () => {
      const owner = await withOccurrence()
      const movement = await db(transactions.create(owner.userId, byHand(owner)))
      await db(
        pendingMovements.update(owner.userId, owner.occurrenceId, {
          status: 'confirmed',
          transactionId: movement.id,
        }),
      )
      await sync(owner, [trade('ext-1')])
      await deliver()

      expect(await movements(owner.userId)).toHaveLength(1)
      expect(stockEvents.posts).toEqual([])
    })

    it('la que cumple el servidor se envía una vez, aunque el navegador la confirme después', async () => {
      const owner = await withOccurrence()
      await sync(owner, [trade('ext-1')])
      await deliver()
      const again = await run(
        sendRecordedTrade(owner.userId, 'key', payload, {
          transactionId: 'del-navegador',
          occurrenceId: owner.occurrenceId,
        }),
      )

      expect(again).toBeNull()
      expect(stockEvents.posts).toHaveLength(1)
    })

    it('la importada antes de existir su vencimiento no se envía otra vez al confirmarlo en el navegador', async () => {
      const owner = await withImportedTrade()
      await deliver()
      const occurrenceId = await occurrenceOf(owner)
      await sync(owner, [trade('ext-1')])
      const again = await run(
        sendRecordedTrade(owner.userId, 'key', payload, {
          transactionId: 'del-navegador',
          occurrenceId,
        }),
      )

      expect(again).toBeNull()
      expect(stockEvents.posts).toHaveLength(1)
    })

    it('si el navegador falló al enviarla, el servidor la envía con la misma clave', async () => {
      const owner = await withOccurrence()
      stockEvents.losesAnswer = true
      await expect(
        run(
          sendRecordedTrade(owner.userId, 'key', payload, {
            transactionId: 'del-navegador',
            occurrenceId: owner.occurrenceId,
          }),
        ),
      ).rejects.toThrow('No se pudo conectar')
      stockEvents.losesAnswer = false
      await sync(owner, [trade('ext-1')])
      wait(RETRY_DELAYS_MS[0])
      await deliver()

      expect(stockEvents.posts).toEqual([
        'finance-tracker-del-navegador',
        'finance-tracker-del-navegador',
      ])
      expect(await left(owner.userId)).toBe(0)
    })

    describe('que el proveedor trae en partes', () => {
      const part = (id: string, units: number) => ({
        ...trade(id),
        quantity: String(units),
        amount: String(units * 50 + 0.25),
      })

      /** The person confirms the whole purchase, two units, in the browser. */
      async function confirmed(sentPayload: StockEventsTransactionPayload = payload) {
        const owner = await withOccurrence()
        const movement = await db(transactions.create(owner.userId, byHand(owner)))
        await db(
          pendingMovements.update(owner.userId, owner.occurrenceId, {
            status: 'confirmed',
            transactionId: movement.id,
          }),
        )
        await run(
          sendRecordedTrade(owner.userId, 'key', sentPayload, {
            transactionId: movement.id,
            occurrenceId: owner.occurrenceId,
          }),
        ).catch(() => {})
        return owner
      }

      /** Imports them: the first is linked, and the person creates the others one by one. */
      async function importParts(owner: Person, units: number[], { retried = true } = {}) {
        const records = units.map((value, index) => part(`parte-${index}`, value))
        await sync(owner, records.slice(0, 1))
        if (retried) {
          wait(RETRY_DELAYS_MS[0])
          await deliver()
        }
        await sync(owner, records)
        for (;;) {
          const review = (await db(listPendingReconciliationReviews(owner.userId))).at(-1)
          if (!review) break
          await db(
            resolveReconciliationReview(owner.userId, review.operation.id, { kind: 'create' }),
          )
        }
        wait(RETRY_DELAYS_MS[0])
        await deliver()
        expect(await movements(owner.userId)).toHaveLength(units.length)
      }

      const changes = () => sent().map(({ change }) => change)

      it('enviada entera desde el navegador, sus partes no se envían', async () => {
        await importParts(await confirmed(), [1, 0.6, 0.4])

        expect(changes()).toEqual([2])
      })

      it('lo que ya no cabe en lo enviado es otra compra y se envía', async () => {
        await importParts(await confirmed(), [1, 0.7, 0.7])

        expect(changes()).toEqual([2, 0.7])
      })

      it('enviada en otra moneda no se puede comparar, y la parte se envía', async () => {
        await importParts(await confirmed({ ...payload, priceCurrency: 'USD' }), [1, 1])

        expect(changes()).toEqual([2, 1])
      })

      it('si el servidor solo envió la primera parte, envía las demás', async () => {
        await importParts(await withOccurrence(), [1, 1])

        expect(changes()).toEqual([1, 1])
      })

      it.each([
        { when: 'después', retried: true },
        { when: 'antes', retried: false },
      ])(
        'si el navegador no llegó a enviarla, el servidor envía cada parte, decidida $when de reintentar',
        async ({ retried }) => {
          stockEvents.status = 503
          const owner = await confirmed()
          stockEvents.status = 201
          await importParts(owner, [1, 1], { retried })

          expect(changes()).toEqual([1, 1])
        },
      )

      describe.each([
        { when: 'ya enviadas', delivered: true },
        { when: 'aún por enviar', delivered: false },
      ])('importadas antes que su vencimiento, $when', ({ delivered }) => {
        /** Both parts imported, and the occurrence they would fulfil still open. */
        async function importedFirst() {
          const owner = await person()
          await firstImport(owner, [])
          wait(10 * MINUTE)
          await sync(owner, [part('parte-0', 1), part('parte-1', 1)])
          if (delivered) await deliver()
          const occurrenceId = await occurrenceOf(owner)
          return { ...owner, occurrenceId, parts: await movements(owner.userId) }
        }

        it('«Es la misma» no envía nada más que cada parte, una vez', async () => {
          const owner = await importedFirst()
          const ids = owner.parts.map(({ id }) => id)
          await db(fulfilOccurrenceWithParts(owner.userId, owner.occurrenceId, ids))
          // Another device confirmed it by hand before knowing.
          const again = await run(
            sendRecordedTrade(owner.userId, 'key', payload, {
              transactionId: 'de-otro-dispositivo',
              occurrenceId: owner.occurrenceId,
            }),
          )
          wait(60 * MINUTE)
          await deliver()

          expect(again).toBeNull()
          expect(stockEvents.posts.toSorted()).toEqual(
            ids.map((id) => `finance-tracker-${id}`).toSorted(),
          )
          expect(changes()).toEqual([1, 1])
        })

        it('«Apuntar igualmente» envía además solo lo apuntado aparte', async () => {
          const owner = await importedFirst()
          const movement = await db(
            transactions.create(owner.userId, { ...byHand(owner), notImported: true }),
          )
          await db(
            pendingMovements.update(owner.userId, owner.occurrenceId, {
              status: 'confirmed',
              transactionId: movement.id,
            }),
          )
          await run(
            sendRecordedTrade(owner.userId, 'key', payload, {
              transactionId: movement.id,
              occurrenceId: owner.occurrenceId,
            }),
          )
          wait(60 * MINUTE)
          await sync(owner, [part('parte-0', 1), part('parte-1', 1)])
          await deliver()

          expect(stockEvents.posts).toHaveLength(3)
          expect(changes().toSorted()).toEqual([1, 1, 2])
        })
      })

      it('si llegó entera pero se perdió la respuesta, tampoco se envían', async () => {
        stockEvents.losesAnswer = true
        const owner = await confirmed()
        stockEvents.losesAnswer = false
        await importParts(owner, [1, 1])

        expect(changes()).toEqual([2])
        expect(await left(owner.userId)).toBe(0)
      })
    })
  })

  it.each([
    { decision: 'linkMovement' as const, posts: 0 },
    { decision: 'create' as const, posts: 1 },
  ])(
    'parecida a una apuntada a mano espera a la decisión: $decision la envía $posts veces',
    async ({ decision, posts }) => {
      const owner = await person()
      await firstImport(owner, [])
      const manual = await db(transactions.create(owner.userId, byHand(owner)))
      wait(10 * MINUTE)
      await sync(owner, [trade('ext-1')])
      await deliver()
      expect(stockEvents.posts).toEqual([])

      const [review] = await db(listPendingReconciliationReviews(owner.userId))
      await db(
        resolveReconciliationReview(
          owner.userId,
          review.operation.id,
          decision === 'create'
            ? { kind: 'create' }
            : { kind: 'linkMovement', transactionId: manual.id },
        ),
      )
      await deliver()
      expect(stockEvents.posts).toHaveLength(posts)
    },
  )

  it.each([
    { manual: 'ya enviada', sentByHand: true, posts: 0 },
    { manual: 'sin enviar', sentByHand: false, posts: 1 },
  ])('«Es la misma» con una a mano $manual deja $posts envíos', async ({ sentByHand, posts }) => {
    const owner = await withImportedTrade()
    const manual = await db(transactions.create(owner.userId, byHand(owner)))
    if (sentByHand) {
      testDb.sqlite
        .prepare(
          `INSERT INTO stockevents_deliveries (id, user_id, transaction_id, idempotency_key, status, attempts, next_attempt_at, created_at, updated_at)
         VALUES ('manual', ?, ?, 'k', 'sent', 1, 0, '', '')`,
        )
        .run(owner.userId, manual.id)
    }
    const operationId = testDb.sqlite.prepare('SELECT id FROM provider_operations').pluck().get()
    await db(mergeImportedTwin(owner.userId, String(operationId), manual.id))
    await deliver()

    expect(stockEvents.posts).toHaveLength(posts)
    expect(await left(owner.userId)).toBe(0)
  })
})

describe('cuando Stock Events falla', () => {
  it('la pasada automática del servidor envía lo que quedó pendiente antes de reiniciarse', async () => {
    const owner = await withImportedTrade()
    vi.useFakeTimers({ now: Date.now() })
    vi.stubGlobal('fetch', stockEvents.request)
    const stop = startAutomaticSync({ env, dev: false, db: () => testDb.db })
    onTestFinished(() => {
      stop()
      vi.unstubAllGlobals()
    })
    vi.advanceTimersByTime(AUTOMATIC_SYNC_FIRST_DELAY_MS)
    vi.useRealTimers()

    await vi.waitFor(() => expect(sent()).toHaveLength(1))
    expect(await left(owner.userId)).toBe(0)
  })

  it('espera cada vez más, acaba en fallido y «Reintentar» lo envía', async () => {
    const owner = await withImportedTrade()
    stockEvents.status = 503
    await deliver()
    for (const [index, delay] of RETRY_DELAYS_MS.entries()) {
      wait(delay - 1)
      await deliver()
      expect(stockEvents.posts).toHaveLength(index + 1)
      wait(1)
      await deliver()
      expect(stockEvents.posts).toHaveLength(index + 2)
    }
    wait(30 * 24 * 60 * MINUTE)
    await deliver()
    expect(stockEvents.posts).toHaveLength(RETRY_DELAYS_MS.length + 1)
    expect(await left(owner.userId)).toBe(1)

    stockEvents.status = 201
    expect(await run(retryUndelivered(owner.userId, env))).toBe(0)
    expect(sent()).toHaveLength(1)
  })

  it('un servicio caído se pregunta una vez, y cuentan todas las que esperan', async () => {
    const owner = await withImportedTrade()
    await sync(owner, [trade('ext-1'), trade('ext-2')])
    stockEvents.status = 503
    await deliver()

    expect(stockEvents.posts).toHaveLength(1)
    expect(await left(owner.userId)).toBe(2)
  })

  it('un contenido rechazado queda como fallido y no detiene a las demás', async () => {
    const owner = await withImportedTrade()
    await sync(owner, [trade('ext-1'), trade('ext-2')])
    stockEvents.status = 422
    stockEvents.onPost = async () => {
      if (stockEvents.posts.length === 2) stockEvents.status = 201
    }
    await deliver()
    wait(30 * 24 * 60 * MINUTE)
    await deliver()

    expect(stockEvents.posts).toHaveLength(2)
    expect(await left(owner.userId)).toBe(1)
  })

  it('con la clave rechazada no insiste, ni con lo que se importa después, hasta que cambia', async () => {
    const owner = await withImportedTrade()
    stockEvents.status = 401
    await deliver()
    await sync(owner, [trade('ext-1'), trade('ext-2')])
    wait(24 * 60 * MINUTE)
    await deliver()
    expect(stockEvents.posts).toHaveLength(1)
    expect(await left(owner.userId)).toBe(2)

    stockEvents.status = 201
    expect(await run(retryUndelivered(owner.userId, env))).toBe(0)
    expect(sent()).toHaveLength(2)
  })

  it('si el movimiento ya no existe, no se envía ni se avisa', async () => {
    const owner = await withImportedTrade()
    stockEvents.status = 503
    await deliver()
    const [movement] = await movements(owner.userId)
    testDb.sqlite.exec('DELETE FROM movement_links')
    await db(transactions.remove(owner.userId, movement.id))
    stockEvents.status = 201

    expect(await left(owner.userId)).toBe(0)
    expect(await run(retryUndelivered(owner.userId, env))).toBe(0)
    expect(sent()).toEqual([])
  })

  it('no guarda la clave ni lo que contesta Stock Events', async () => {
    await withImportedTrade()
    stockEvents.status = 401
    await deliver()

    const rows = JSON.stringify(testDb.sqlite.prepare('SELECT * FROM stockevents_deliveries').all())
    expect(rows).toContain('key-rejected')
    expect(rows).not.toContain('key-owner@example.com')
  })
})
