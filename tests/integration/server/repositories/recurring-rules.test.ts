import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as recurringRulesRepo from "../../../../src/db/repositories/recurring-rules";
import { createTestDb, type TestDatabase } from "../setup";
import { seedUser } from "./fixtures";
import { runWithDb } from '../../../../src/db/database'

describe("recurring-rules repository", () => {
  let testDb: TestDatabase;

  beforeEach(() => {
    testDb = createTestDb();
  });

  afterEach(() => {
    testDb.close();
  });

  it("enforces cross-user isolation", async () => {
    const { db } = testDb;
    const userA = await seedUser(db);
    const userB = await seedUser(db);
    const created = await runWithDb(db, recurringRulesRepo.create(userA.id, {
      name: "Alquiler",
      type: "expense",
      amount: 750,
      currency: "EUR",
      frequency: "monthly",
    }));

    expect(await runWithDb(db, recurringRulesRepo.get(userB.id, created.id))).toBeUndefined();
    expect(await runWithDb(db, recurringRulesRepo.listByUser(userB.id))).toHaveLength(0);
  });

  it("stores and round-trips a sub-cent unit price exactly on create and edit", async () => {
    const { db, sqlite } = testDb;
    const user = await seedUser(db);
    const created = await runWithDb(db, recurringRulesRepo.create(user.id, {
      name: "Compra SHIB",
      type: "investment",
      amount: 24.68,
      currency: "EUR",
      frequency: "monthly",
      symbol: "SHIB",
      side: "buy",
      units: 2_000_000,
      unitPrice: 0.00001234,
      fee: 0.5,
    }));

    expect(created.unitPrice).toBe(0.00001234);
    expect(created.fee).toBe(0.5);
    expect(sqlite.prepare("SELECT unit_price, fee_minor, amount_minor FROM recurring_rules WHERE id = ?").get(created.id)).toEqual({
      unit_price: "0.00001234",
      fee_minor: 50,
      amount_minor: 2468,
    });

    const edited = await runWithDb(db, recurringRulesRepo.update(user.id, created.id, {
      unitPrice: 0.000012345678,
    }));
    expect(edited?.unitPrice).toBe(0.000012345678);
    expect(sqlite.prepare("SELECT unit_price FROM recurring_rules WHERE id = ?").get(created.id)).toEqual({
      unit_price: "0.000012345678",
    });
  });
});
