import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as budgetEntriesRepo from "../../../../src/db/repositories/budget-entries";
import { createTestDb, type TestDatabase } from "../setup";
import { seedCategory, seedUser } from "./fixtures";
import { runWithDb } from '../../../../src/db/database'

describe("budget-entries repository", () => {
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
    const category = await seedCategory(db, userA.id);
    const created = await runWithDb(db, budgetEntriesRepo.create(userA.id, {
      categoryId: category.id,
      year: 2026,
      month: 1,
      amount: 300,
      currency: "EUR",
    }));

    expect(await runWithDb(db, budgetEntriesRepo.get(userB.id, created.id))).toBeUndefined();
    expect(await runWithDb(db, budgetEntriesRepo.listByUser(userB.id))).toHaveLength(0);
  });
});
