import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as marketRepo from '../../../../src/db/repositories/market'
import { createTestDb, type TestDatabase } from '../setup'
import { seedUser } from './fixtures'
import { runWithDb } from '../../../../src/db/database'

describe('market repository', () => {
  let testDb: TestDatabase

  beforeEach(() => {
    testDb = createTestDb()
  })

  afterEach(() => {
    testDb.close()
  })

  describe('catalog identity (#622)', () => {
    it('is unique by (visible symbol, market): provider and ticker are not identity', async () => {
      const { db } = testDb
      const first = await runWithDb(
        db,
        marketRepo.findOrCreateInstrument({
          symbol: 'BTC',
          market: 'cripto',
          type: 'crypto',
          provider: 'coingecko',
          currency: 'EUR',
        }),
      )
      const again = await runWithDb(
        db,
        marketRepo.findOrCreateInstrument({
          symbol: 'BTC',
          market: '',
          type: 'crypto',
          provider: 'yahoo',
          quoteSymbol: 'BTC-EUR',
          currency: 'EUR',
        }),
      )
      expect(again.id).toBe(first.id)
      expect(await runWithDb(db, marketRepo.listInstruments())).toHaveLength(1)
    })

    it('the same symbol in another market is another instrument', async () => {
      const { db } = testDb
      const xetra = await runWithDb(
        db,
        marketRepo.createInstrument({
          symbol: 'XDWH',
          market: 'XETRA',
          type: 'etf',
          currency: 'EUR',
        }),
      )
      const london = await runWithDb(
        db,
        marketRepo.createInstrument({
          symbol: 'XDWH',
          market: 'XLON',
          type: 'etf',
          currency: 'EUR',
        }),
      )
      expect(london.id).not.toBe(xetra.id)
    })

    it('an instrument may have no price source', async () => {
      const { db } = testDb
      const created = await runWithDb(
        db,
        marketRepo.createInstrument({
          symbol: 'NEWCO',
          market: 'XETRA',
          type: 'stock',
          currency: 'EUR',
        }),
      )
      expect(created.provider).toBeNull()
      expect(created.quoteSymbol).toBeNull()
    })
  })

  describe('user instruments (per-user tracking link)', () => {
    it('enforces cross-user isolation', async () => {
      const { db } = testDb
      const userA = await seedUser(db)
      const userB = await seedUser(db)
      const instrument = await runWithDb(
        db,
        marketRepo.createInstrument({
          symbol: 'AAPL',
          provider: 'twelve-data',
          currency: 'USD',
        }),
      )
      const created = await runWithDb(
        db,
        marketRepo.createUserInstrument(userA.id, { instrumentId: instrument.id }),
      )

      expect(
        await runWithDb(db, marketRepo.getUserInstrument(userB.id, created.id)),
      ).toBeUndefined()
      expect(await runWithDb(db, marketRepo.listUserInstrumentsByUser(userB.id))).toHaveLength(0)
    })

    it('a typed symbol creates the catalog row and the link, with no provider (#622)', async () => {
      const { db } = testDb
      const user = await seedUser(db)
      const link = await runWithDb(
        db,
        marketRepo.createUserInstrument(user.id, {
          symbol: 'NEWCO',
          market: 'XETRA',
          type: 'stock',
          currency: 'EUR',
        }),
      )
      const catalog = await runWithDb(db, marketRepo.getInstrument(link.instrumentId))
      expect(catalog).toMatchObject({ symbol: 'NEWCO', market: 'XETRA', provider: null })
      // Tracking it again returns the same link.
      const again = await runWithDb(
        db,
        marketRepo.createUserInstrument(user.id, {
          symbol: 'NEWCO',
          market: 'XETRA',
          type: 'stock',
          currency: 'EUR',
        }),
      )
      expect(again.id).toBe(link.id)
    })
  })
})
