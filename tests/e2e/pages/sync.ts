import { expect, type Page, type Route } from '@playwright/test'
import type { SyncCommandInput } from '../../../src/lib/server/sync/command-schemas'

/** Register before submitting the UI action; completion means its own command was applied. */
export async function expectSyncCommand(
  page: Page,
  matches: (command: SyncCommandInput) => boolean,
  count = 1,
): Promise<void> {
  const applied = new Set<string>()
  await page.waitForResponse(async (candidate) => {
    if (!candidate.url().endsWith('/api/sync') || candidate.request().method() !== 'POST')
      return false
    const body = candidate.request().postDataJSON() as { commands: SyncCommandInput[] }
    const commands = body.commands.filter(matches)
    if (!commands.length) return false
    // ADR 0003: a batch returns 409 when *any* command conflicts and halts.
    // The matched command may still have been applied earlier in that batch;
    // the assertion below is the one that proves its own outcome.
    expect([200, 409]).toContain(candidate.status())
    const response = (await candidate.json()) as {
      results: Array<{ commandId: string; status: string }>
    }
    for (const command of commands) {
      expect(
        response.results.find((result) => result.commandId === command.commandId),
      ).toMatchObject({
        status: 'applied',
      })
      applied.add(command.commandId)
    }
    return applied.size >= count
  })
}

/**
 * Makes the sync endpoints unreachable while the app shell keeps loading, so the
 * durable queue is the only source of truth across a reload (`context.setOffline`
 * cannot reload: there is no service worker). Returns the function that
 * reconnects; register `expectSyncCommand` before calling it.
 */
export async function blockSyncApi(page: Page): Promise<() => Promise<void>> {
  const block = (route: Route) => route.abort()
  const endpoints = ['**/api/sync', '**/api/bootstrap', '**/api/changes*']
  for (const endpoint of endpoints) await page.route(endpoint, block)
  return async () => {
    for (const endpoint of endpoints) await page.unroute(endpoint, block)
  }
}

/** Makes every write to the browser's storage fail, as a full disk does; returns how to undo it. */
export async function breakLocalWrites(page: Page): Promise<() => Promise<void>> {
  const original = await page.evaluateHandle(() => {
    const transaction = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (stores, mode, options) {
      if (mode === 'readwrite') throw new DOMException('Sin espacio', 'QuotaExceededError')
      return transaction.call(this, stores, mode, options)
    }
    return transaction
  })
  return () =>
    original.evaluate((transaction) => {
      IDBDatabase.prototype.transaction = transaction
    })
}
