import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as wealthRepo from "../../../../src/db/repositories/wealth";
import { createTestDb, type TestDatabase } from "../setup";
import { seedUser } from "./fixtures";
import { runWithDb } from '../../../../src/db/database'

describe("wealth repository", () => {
  let testDb: TestDatabase;

  beforeEach(() => {
    testDb = createTestDb();
  });

  afterEach(() => {
    testDb.close();
  });

  describe("wealth snapshots", () => {
    it("enforces cross-user isolation", async () => {
      const { db } = testDb;
      const userA = await seedUser(db);
      const userB = await seedUser(db);
      const created = await runWithDb(db, wealthRepo.create(userA.id, {
        snapshotDate: "2026-01-31",
        year: 2026,
        month: 1,
      }));

      expect(await runWithDb(db, wealthRepo.get(userB.id, created.id))).toBeUndefined();
      expect(await runWithDb(db, wealthRepo.listByUser(userB.id))).toHaveLength(0);
    });
  });

  describe("snapshot balances", () => {
    it("enforces cross-user isolation", async () => {
      const { db } = testDb;
      const userA = await seedUser(db);
      const userB = await seedUser(db);
      const snapshot = await runWithDb(db, wealthRepo.create(userA.id, {
        snapshotDate: "2026-01-31",
        year: 2026,
        month: 1,
      }));
      const created = await runWithDb(db, wealthRepo.createBalance(userA.id, {
        snapshotId: snapshot.id,
        balance: 1,
        currency: "EUR",
      }));

      expect(await runWithDb(db, wealthRepo.getBalance(userB.id, created.id))).toBeUndefined();
    });
  });
});
