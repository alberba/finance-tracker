import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthPrincipal } from "../../../../src/lib/server/auth/principal";
import * as accountsRepository from "../../../../src/db/repositories/accounts";
import * as budgetEntriesRepository from "../../../../src/db/repositories/budget-entries";
import * as syncRepository from "../../../../src/db/repositories/sync";
import { syncCommands } from "../../../../src/db/schema";
import { eq } from "drizzle-orm";
import { applyOneCommand } from "../../../../src/lib/server/sync/apply-command";
import { createTestDb, type TestDatabase } from "../setup";
import { seedUser } from "../repositories/fixtures";
import { runWithDb } from '../../../../src/db/database'

let currentDb: TestDatabase["db"];
vi.mock("../../../../src/db/client", () => ({
  getDb: () => currentDb,
}));

function postJson(url: string, body: unknown): Request {
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/sync", () => {
  let testDb: TestDatabase;
  let principal: AuthPrincipal;

  beforeEach(async () => {
    testDb = createTestDb();
    currentDb = testDb.db;
    const user = await seedUser(testDb.db, "sync-user@example.com");
    principal = {
      userId: user.id,
      email: user.email,
      provider: "better-auth",
      subject: "sub-1",
    };
  });

  afterEach(() => {
    testDb.close();
  });

  it("returns 401 without a principal", async () => {
    const { POST } = await import("../../../../src/pages/api/sync");
    const response = await POST({
      request: postJson("https://example.test/api/sync", { commands: [] }),
      locals: {},
    } as never);
    expect(response.status).toBe(401);
  });

  it("un cliente que no conoce el año del saldo inicial no lo cambia, y sus cuentas son de 2026", async () => {
    // Las 00:30 del 1 de enero en España, todavía 31 de diciembre en UTC.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-31T23:30:00Z") });
    try {
      const { POST } = await import("../../../../src/pages/api/sync");
      const send = (command: object) =>
        POST({
          request: postJson("https://example.test/api/sync", { commands: [command] }),
          locals: { principal },
        } as never);
      const account = { name: "Cuenta", kind: "cash", currency: "EUR", openingBalance: 100 };
      const create = { action: "create", entityType: "account" };
      await send({ ...create, commandId: "old", data: { id: "sin-ano", ...account } });
      await send({
        ...create,
        commandId: "new",
        data: { id: "de-2025", ...account, openingYear: 2025 },
      });
      await send({
        commandId: "edit",
        action: "update",
        entityType: "account",
        entityId: "de-2025",
        baseVersion: 1,
        patch: { openingBalance: 250 },
      });

      const rows = await runWithDb(testDb.db, accountsRepository.listByUser(principal.userId));
      expect(
        rows.map(({ id, openingYear, openingBalance }) => [id, openingYear, openingBalance]),
      ).toEqual([
        ["sin-ano", 2026, 100],
        ["de-2025", 2025, 250],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("applies a create command and bumps the revision", async () => {
    const { POST } = await import("../../../../src/pages/api/sync");
    const response = await POST({
      request: postJson("https://example.test/api/sync", {
        commands: [
          {
            commandId: "create-account-1",
            action: "create",
            entityType: "account",
            data: { name: "Cuenta", kind: "cash", currency: "EUR", openingBalance: 100 },
          },
        ],
      }),
      locals: { principal },
    } as never);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.results[0].status).toBe("applied");
    expect(body.revision).toBe(1);

    const accounts = await runWithDb(testDb.db, accountsRepository.listByUser(principal.userId));
    expect(accounts).toHaveLength(1);
  });

  it("idempotent replay: the same commandId returns the stored result without re-applying the mutation", async () => {
    const { POST } = await import("../../../../src/pages/api/sync");
    const command = {
      commandId: "create-account-replay",
      action: "create" as const,
      entityType: "account" as const,
      data: { name: "Cuenta", kind: "cash", currency: "EUR", openingBalance: 50 },
    };

    const first = await POST({
      request: postJson("https://example.test/api/sync", { commands: [command] }),
      locals: { principal },
    } as never);
    expect(first.status).toBe(200);

    const second = await POST({
      request: postJson("https://example.test/api/sync", { commands: [command] }),
      locals: { principal },
    } as never);
    expect(second.status).toBe(200);
    const secondBody = await second.json();
    expect(secondBody.results[0].replayed).toBe(true);

    // Only one account was ever created — the replay did not duplicate the mutation.
    const accounts = await runWithDb(testDb.db, accountsRepository.listByUser(principal.userId));
    expect(accounts).toHaveLength(1);
  });

  it("recovers a stale processing create without duplicating a partially applied entity", async () => {
    const commandId = "recover-partial-create";
    const clientId = "local-account-recovery";
    await runWithDb(testDb.db, accountsRepository.create(principal.userId, {
      id: clientId, name: "Ya aplicada", kind: "cash", currency: "EUR", openingBalance: 25,
    }));
    await runWithDb(testDb.db, syncRepository.createCommand(principal.userId, {
      id: commandId, commandType: "create", status: "processing", result: null,
      payload: JSON.stringify({ commandId }),
    }));
    await testDb.db.update(syncCommands)
      .set({ createdAt: "2000-01-01T00:00:00.000Z" })
      .where(eq(syncCommands.id, commandId));

    const outcome = await runWithDb(testDb.db, applyOneCommand(principal.userId, {
      commandId, action: "create", entityType: "account",
      data: { id: clientId, name: "Ya aplicada", kind: "cash", currency: "EUR", openingBalance: 25 },
    }));

    expect(outcome.status).toBe("noop");
    expect(await runWithDb(testDb.db, accountsRepository.listByUser(principal.userId))).toHaveLength(1);
    expect((await runWithDb(testDb.db, syncRepository.getCommand(principal.userId, commandId)))?.result).not.toBeNull();
  });

  it("answers a command still inside its processing lease with in_progress and halts the batch, not a 500 (issue #202)", async () => {
    const { POST } = await import("../../../../src/pages/api/sync");
    const commandId = "still-processing";
    await runWithDb(testDb.db, syncRepository.createCommand(principal.userId, {
      id: commandId, commandType: "create", status: "processing", result: null,
      payload: JSON.stringify({ commandId }),
    }));

    const response = await POST({
      request: postJson("https://example.test/api/sync", {
        commands: [
          { commandId, action: "create", entityType: "account", data: { name: "Cuenta", kind: "cash", currency: "EUR", openingBalance: 0 } },
          { commandId: "after-in-progress", action: "noop" },
        ],
      }),
      locals: { principal },
    } as never);

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.halted).toBe(true);
    expect(body.results).toHaveLength(1);
    expect(body.results[0]).toMatchObject({ commandId, status: "in_progress" });
    expect(await runWithDb(testDb.db, accountsRepository.listByUser(principal.userId))).toHaveLength(0);
    expect((await runWithDb(testDb.db, syncRepository.getCommand(principal.userId, commandId)))?.result).toBeNull();
  });

  it("applies a concurrently repeated commandId at most once", async () => {
    const command = {
      commandId: "create-account-concurrent",
      action: "create" as const,
      entityType: "account" as const,
      data: { name: "Única", kind: "cash", currency: "EUR", openingBalance: 50 },
    };

    const outcomes = await Promise.allSettled([
      runWithDb(testDb.db, applyOneCommand(principal.userId, command)),
      runWithDb(testDb.db, applyOneCommand(principal.userId, command)),
    ]);

    expect(outcomes.some((outcome) => outcome.status === "fulfilled")).toBe(true);
    expect(await runWithDb(testDb.db, accountsRepository.listByUser(principal.userId))).toHaveLength(1);
  });

  it("allows only one of two concurrent updates with the same baseVersion", async () => {
    const account = await runWithDb(testDb.db, accountsRepository.create(principal.userId, {
      name: "Original",
      kind: "cash",
      currency: "EUR",
      openingBalance: 0,
    }));

    const outcomes = await Promise.all([
      runWithDb(testDb.db, applyOneCommand(principal.userId, {
        commandId: "concurrent-update-a",
        action: "update",
        entityType: "account",
        entityId: account.id,
        baseVersion: account.version,
        patch: { name: "Cambio A" },
      })),
      runWithDb(testDb.db, applyOneCommand(principal.userId, {
        commandId: "concurrent-update-b",
        action: "update",
        entityType: "account",
        entityId: account.id,
        baseVersion: account.version,
        patch: { name: "Cambio B" },
      })),
    ]);

    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(["applied", "conflict"]);
    const reloaded = await runWithDb(testDb.db, accountsRepository.get(principal.userId, account.id));
    expect(reloaded?.version).toBe(account.version + 1);
    expect(["Cambio A", "Cambio B"]).toContain(reloaded?.name);
  });

  it("dos altas de la misma celda dejan una fila con el último importe, y reenviarla no la repite", async () => {
    const category = { name: "Comida", kind: "expense" } as const;
    const { id: categoryId } = await runWithDb(testDb.db, accountsRepository.createCategory(principal.userId, category));
    const cell = { year: 2026, month: 3, currency: "EUR" };
    const create = (id: string, amount: number) => ({
      commandId: `create-${id}`,
      action: "create" as const,
      entityType: "budgetEntry" as const,
      data: { ...cell, id, categoryId, amount },
    });
    const apply = (command: Parameters<typeof applyOneCommand>[1]) =>
      runWithDb(testDb.db, applyOneCommand(principal.userId, command));

    await apply(create("movil", 100));
    expect(await apply(create("portatil", 250))).toMatchObject({
      status: "applied",
      entityId: "movil",
      entity: { id: "movil", amount: 250, version: 2 },
    });
    await apply({
      commandId: "edit",
      action: "update",
      entityType: "budgetEntry",
      entityId: "movil",
      baseVersion: 2,
      patch: { amount: 300 },
    });
    expect(await apply(create("portatil", 250))).toMatchObject({ replayed: true, entityId: "movil" });

    expect(await runWithDb(testDb.db, budgetEntriesRepository.listByUser(principal.userId))).toMatchObject([
      { id: "movil", amount: 300, version: 3 },
    ]);
    const changes = await runWithDb(testDb.db, syncRepository.listChangesSince(principal.userId, 0));
    expect(changes.map(({ entityId, changeType }) => [entityId, changeType])).toEqual([
      ["movil", "create"],
      ["movil", "update"],
      ["movil", "update"],
    ]);
  });

  it("returns a 409 with a conflict body shape on a version mismatch, and halts remaining commands", async () => {
    const account = await runWithDb(testDb.db, accountsRepository.create(principal.userId, {
      name: "Cuenta",
      kind: "cash",
      currency: "EUR",
      openingBalance: 0,
    }));
    expect(account.version).toBe(1);

    const { POST } = await import("../../../../src/pages/api/sync");
    const response = await POST({
      request: postJson("https://example.test/api/sync", {
        commands: [
          {
            commandId: "update-stale",
            action: "update",
            entityType: "account",
            entityId: account.id,
            baseVersion: 999, // stale on purpose
            patch: { name: "Renombrada" },
          },
          {
            commandId: "should-not-run",
            action: "noop",
          },
        ],
      }),
      locals: { principal },
    } as never);

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.results).toHaveLength(1);
    expect(body.results[0]).toMatchObject({
      commandId: "update-stale",
      status: "conflict",
      currentVersion: 1,
    });
    expect(body.halted).toBe(true);

    // The account was not mutated.
    const reloaded = await runWithDb(testDb.db, accountsRepository.get(principal.userId, account.id));
    expect(reloaded?.name).toBe("Cuenta");
  });
});
