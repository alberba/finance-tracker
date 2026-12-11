// @vitest-environment happy-dom
/**
 * Round trip for Patrimonio — audit §4.2 (the balances the user types are
 * never written: only the snapshot's existence is) and §4.6 (a snapshot is
 * keyed by month alone, so two years collide). Since #610 every snapshot
 * lives in one collection by its server id, with the year on the snapshot
 * itself: the round trip reads them back by id and year, never by name or
 * by the active year's month map.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startRoundTrip, type RoundTrip } from "./harness";
import { runWithDb } from '../../../../src/db/database'
import { wealthSnapshotOf } from '../../../../src/lib/wealth-snapshots'

describe("round trip: patrimonio", () => {
  let trip: RoundTrip;
  // The account's own identity — read from the state, not assumed from its
  // name: an entity created from now on carries the id the client minted for
  // it (ADR 0001).
  let accountId: string;

  beforeEach(async () => {
    trip = await startRoundTrip();
    const { useSettingsStore } = await import("../../../../src/stores/settings");
    const { useFinancialStateStore } = await import("../../../../src/stores/financial-state");
    useSettingsStore().addEntity("cash", "Revolut", "0");
    accountId = useFinancialStateStore().accounts[0].id;
    await trip.reload();
  });

  afterEach(() => {
    trip.cleanup();
  });

  it("keeps the balances the user typed, under the snapshot's own id (§4.2)", async () => {
    const { useWealthStore } = await import("../../../../src/stores/wealth");
    const { useFinancialStateStore } = await import("../../../../src/stores/financial-state");
    const wealth = useWealthStore();
    wealth.setMonth(2);
    wealth.saveSnapshot([{ id: accountId, value: 1250.4 }]);
    const saved = wealthSnapshotOf(
      useFinancialStateStore().state.wealthSnapshots,
      useFinancialStateStore().state.year,
      2,
    );
    if (!saved) throw new Error("missing saved snapshot");

    const reloaded = await trip.reload();

    const snapshot = wealthSnapshotOf(reloaded.wealthSnapshots, saved.year, 2);
    expect(snapshot?.id).toBe(saved.id);
    expect(snapshot?.balances[accountId]).toBe(1250.4);

    const wealthRepository = await import("../../../../src/db/repositories/wealth");
    const rows = await runWithDb(trip.testDb.db, wealthRepository.listByUser(trip.userId));
    expect(rows.map((row) => row.id)).toEqual([saved.id]);
  });

  it("keeps editing an existing snapshot under the same id (§4.2)", async () => {
    const { useWealthStore } = await import("../../../../src/stores/wealth");
    const wealth = useWealthStore();
    wealth.setMonth(2);
    wealth.saveSnapshot([{ id: accountId, value: 1000 }]);
    const first = await trip.reload();
    const firstSnapshot = wealthSnapshotOf(first.wealthSnapshots, first.year, 2);
    if (!firstSnapshot) throw new Error("missing first snapshot");

    const reloadedWealth = useWealthStore();
    reloadedWealth.setMonth(2);
    reloadedWealth.saveSnapshot([{ id: accountId, value: 2000 }]);

    const reloaded = await trip.reload();
    const snapshot = wealthSnapshotOf(reloaded.wealthSnapshots, reloaded.year, 2);
    expect(snapshot?.id).toBe(firstSnapshot.id);
    expect(snapshot?.balances[accountId]).toBe(2000);
  });

  it("keeps November and December apart (§4.6)", async () => {
    const { useWealthStore } = await import("../../../../src/stores/wealth");
    const { useFinancialStateStore } = await import("../../../../src/stores/financial-state");
    const wealth = useWealthStore();
    const year = useFinancialStateStore().state.year;

    wealth.setMonth(10);
    wealth.saveSnapshot([{ id: accountId, value: 1000 }]);
    wealth.setMonth(11);
    wealth.saveSnapshot([{ id: accountId, value: 2000 }]);

    const reloaded = await trip.reload();

    expect(wealthSnapshotOf(reloaded.wealthSnapshots, year, 10)?.balances[accountId]).toBe(1000);
    expect(wealthSnapshotOf(reloaded.wealthSnapshots, year, 11)?.balances[accountId]).toBe(2000);
  });

  it("reads both years' snapshots for the same month, each by its own id (§4.6)", async () => {
    const accountsRepository = await import("../../../../src/db/repositories/accounts");
    const wealthRepository = await import("../../../../src/db/repositories/wealth");
    const [account] = await runWithDb(trip.testDb.db, accountsRepository.listByUser(trip.userId));
    if (!account) throw new Error("missing account fixture");

    // The previous year's row is written *after* this year's, so a projection
    // that drops the year and keys by month alone would let it win the slot.
    const year = new Date().getFullYear();
    const currentYear = await runWithDb(trip.testDb.db, wealthRepository.create(trip.userId, {
      snapshotDate: `${year}-03-01`,
      year,
      month: 3,
    }));
    await runWithDb(trip.testDb.db, wealthRepository.createBalance(trip.userId, {
      snapshotId: currentYear.id,
      accountId: account.id,
      balance: 2000,
      currency: "EUR",
    }));
    const previousYear = await runWithDb(trip.testDb.db, wealthRepository.create(trip.userId, {
      snapshotDate: `${year - 1}-03-01`,
      year: year - 1,
      month: 3,
    }));
    await runWithDb(trip.testDb.db, wealthRepository.createBalance(trip.userId, {
      snapshotId: previousYear.id,
      accountId: account.id,
      balance: 1000,
      currency: "EUR",
    }));

    const reloaded = await trip.reload();

    const current = wealthSnapshotOf(reloaded.wealthSnapshots, year, 3);
    const previous = wealthSnapshotOf(reloaded.wealthSnapshots, year - 1, 3);
    expect(current?.id).toBe(currentYear.id);
    expect(current?.balances[accountId]).toBe(2000);
    expect(previous?.id).toBe(previousYear.id);
    expect(previous?.balances[accountId]).toBe(1000);
  });

  it("saves another year's snapshot without changing the active year (#610)", async () => {
    const { useWealthStore } = await import("../../../../src/stores/wealth");
    const { useFinancialStateStore } = await import("../../../../src/stores/financial-state");
    const financialState = useFinancialStateStore();
    const activeYear = financialState.state.year;
    const otherYear = activeYear - 1;

    useWealthStore().saveSnapshot([{ id: accountId, value: 1000 }], {
      year: otherYear,
      month: 2,
    });
    // The store's active year did not move to reach the other year.
    expect(useFinancialStateStore().state.year).toBe(activeYear);
    const saved = wealthSnapshotOf(
      useFinancialStateStore().state.wealthSnapshots,
      otherYear,
      2,
    );
    if (!saved) throw new Error("missing other-year snapshot");

    const reloaded = await trip.reload();

    expect(reloaded.year).toBe(activeYear);
    const snapshot = wealthSnapshotOf(reloaded.wealthSnapshots, otherYear, 2);
    expect(snapshot?.id).toBe(saved.id);
    expect(snapshot?.balances[accountId]).toBe(1000);
    expect(wealthSnapshotOf(reloaded.wealthSnapshots, activeYear, 2)).toBeNull();

    const wealthRepository = await import("../../../../src/db/repositories/wealth");
    const rows = await runWithDb(trip.testDb.db, wealthRepository.listByUser(trip.userId));
    expect(rows.map((row) => [row.id, row.year])).toEqual([[saved.id, otherYear]]);
  });
});
