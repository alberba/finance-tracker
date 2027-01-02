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
 * Makes every local write fail, as a full or broken IndexedDB does, until the returned
 * function is called; reads keep working.
 */
export async function breakLocalWrites(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    const { transaction } = IDBDatabase.prototype
    IDBDatabase.prototype.transaction = function (stores, mode, options) {
      if (mode === 'readwrite') throw new DOMException('Sin espacio', 'QuotaExceededError')
      return transaction.call(this, stores, mode, options)
    }
    Object.assign(window, {
      restoreLocalWrites: () => (IDBDatabase.prototype.transaction = transaction),
    })
  })
  return () =>
    page.evaluate(() => {
      ;(window as unknown as { restoreLocalWrites: () => void }).restoreLocalWrites()
    })
}

/**
 * Keeps every write to the local queue waiting its turn, as on a busy disk, until the returned
 * function is called: a transaction of its own stays open over the same stores.
 */
export async function holdLocalWrites(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(async () => {
    const databases = await indexedDB.databases()
    const { name } = databases.find((item) => item.name?.startsWith('finance-tracker-outbox:'))!
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name!)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    let held = true
    const store = db.transaction([...db.objectStoreNames], 'readwrite').objectStore('commands')
    await new Promise<void>((resolve) => {
      const keepOpen = () => {
        resolve()
        if (held) store.count().onsuccess = keepOpen
        else db.close()
      }
      store.count().onsuccess = keepOpen
    })
    Object.assign(window, { releaseLocalWrites: () => (held = false) })
  })
  return () =>
    page.evaluate(() => {
      ;(window as unknown as { releaseLocalWrites: () => void }).releaseLocalWrites()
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

/**
 * Waits until a matching command is in the local queue, which is what survives a reload. The screen
 * shows the change before that: reloading at once would lose it.
 */
export async function expectQueued(page: Page, entityType: string): Promise<void> {
  const queued = () =>
    page.evaluate(async () => {
      const result = <T>(request: IDBRequest<T>) =>
        new Promise<T>((resolve, reject) => {
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
      const entries: unknown[] = []
      for (const { name } of await indexedDB.databases()) {
        const db = await result(indexedDB.open(name!))
        if (db.objectStoreNames.contains('commands'))
          entries.push(
            ...(await result(db.transaction('commands').objectStore('commands').getAll())),
          )
        db.close()
      }
      return JSON.stringify(entries)
    })
  await expect.poll(queued).toContain(`"entityType":"${entityType}"`)
}
