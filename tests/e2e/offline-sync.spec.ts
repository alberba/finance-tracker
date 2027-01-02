import { randomUUID } from 'node:crypto'
import { test, expect, devices, type BrowserContext, type Page } from '@playwright/test'
import { FinanceTrackerPage } from './pages/FinanceTrackerPage'
import { blockSyncApi, expectQueued, holdLocalWrites } from './pages/sync'
import { syncTestHeaders } from './seed-sync'

/**
 * Offline CRUD + sync-on-reconnect E2E, sync flow
 * (`playwright.sync.config.ts`).
 *
 * The engine under test is `src/stores/sync.ts`: every domain
 * mutation is optimistic (written to IndexedDB immediately, queued in the
 * outbox) regardless of connectivity — `context.setOffline(true)` just
 * proves the "offline" and "online" cases are the same code path, by
 * design.
 *
 * A same-user conflict (ADR 0003) is reapplied automatically over the
 * server's current version, with a discreet toast — there is no
 * conflict-resolution dialog to wait on any more.
 */

const TEST_USER_EMAIL_HEADER = 'X-Test-User-Email'
const SYNC_STATUS = '#sidebar-sync-status'

async function provisionUser(
  context: BrowserContext,
  email: string,
): Promise<{ tracker: FinanceTrackerPage; page: Page }> {
  await context.setExtraHTTPHeaders({ [TEST_USER_EMAIL_HEADER]: email })
  const initialization = await context.request.post('/api/state/initialize', {
    headers: { [TEST_USER_EMAIL_HEADER]: email },
    data: {},
  })
  expect(initialization.ok()).toBe(true)
  const page = await context.newPage()
  // The movements are from early 2026, and Movimientos opens on the current year.
  await page.clock.setFixedTime(new Date('2026-03-20T12:00:00Z'))
  const tracker = new FinanceTrackerPage(page)
  await tracker.goto()
  // `goto()` waits for the app's explicit post-hydration readiness marker.
  // Sync can keep network work in flight, so `networkidle` is not a safe
  // proxy for readiness here.
  return { tracker, page }
}

function uniqueEmail(label: string): string {
  return `pw-offline-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@e2e.test`
}

/**
 * Waits for `#sidebar-sync-status` to read "Sincronizado" and *stay* that
 * way.
 *
 * Fix: a bare single check races the `/api/session` →
 * `syncStore.init()` → `/api/changes` (pull) → `/api/sync` (flush) chain —
 * `syncStatus` defaults to `'idle'` ("Sincronizado" with no "N
 * pendiente(s)" suffix) *before* that chain has even started, and a
 * fire-and-forget mutation (a `void`-published intention, called from a
 * form-save handler that resolves synchronously with the save itself) can
 * likewise not have reached its first `await` yet. Waiting for
 * `networkidle` (no in-flight requests for 500ms) after the first sighting
 * rides out whichever leg of that chain was still pending, then the
 * second check confirms it actually landed on "nothing left to sync"
 * rather than a stale snapshot from before any of it began.
 */
async function waitForSynced(page: Page): Promise<void> {
  await expect(page.locator(SYNC_STATUS)).toContainText('Sincronizado', { timeout: 15000 })
  await page.waitForLoadState('networkidle')
  await expect(page.locator(SYNC_STATUS)).toContainText('Sincronizado', { timeout: 15000 })
}

test.describe('Sincronización offline (sync)', () => {
  test('CRUD sin conexión persiste localmente y se sincroniza al reconectar, sin duplicados', async ({
    browser,
  }) => {
    const context = await browser.newContext()
    try {
      const { tracker, page } = await provisionUser(context, uniqueEmail('crud'))
      await tracker.addAccount({ name: 'Cuenta Offline', openingBalance: 0 })
      await waitForSynced(page)

      await context.setOffline(true)

      await tracker.addCustomTransaction({
        date: '2026-02-01',
        monthLabel: 'FEBRERO',
        type: 'expense',
        categoryLabel: 'Alimentación',
        amount: 15,
        description: 'Compra sin conexión',
      })
      await tracker.expectTransactionDescriptionVisible('Compra sin conexión')

      // Note: a `page.reload()` *while offline* isn't exercised here —
      // `context.setOffline(true)` blocks the reload's own navigation
      // request at the network layer (`net::ERR_INTERNET_DISCONNECTED`),
      // which is a plain Chromium/Playwright limitation unrelated to the
      // app (there's no service worker serving the shell from cache). The
      // optimistic-write-survives-without-a-round-trip claim is still
      // exercised: the row is visible immediately after the offline write
      // above with no server request having succeeded yet.

      await context.setOffline(false)
      await waitForSynced(page)

      // Reload again post-sync: the row must appear exactly once, proving
      // the outbox replay didn't duplicate it on reconnect.
      await tracker.reload()
      await tracker.openTransactions()
      await tracker.revealOlderTransactions()
      const rows = tracker.transactionRows.filter({ hasText: 'Compra sin conexión' })
      await expect(rows).toHaveCount(1)
    } finally {
      await context.close()
    }
  })

  test('cerrar la página con un cambio aún sin guardar pide confirmación, y al quedarse se guarda', async ({
    browser,
  }) => {
    const context = await browser.newContext()
    try {
      const { tracker, page } = await provisionUser(context, uniqueEmail('leave'))
      await tracker.addAccount({ name: 'Cuenta Lenta', openingBalance: 0 })
      await waitForSynced(page)
      await blockSyncApi(page)
      const release = await holdLocalWrites(page)
      const remove = page.getByRole('button', { name: 'Eliminar Cuenta Lenta', exact: true })
      await remove.click()
      await page
        .getByRole('alertdialog', { name: '¿Eliminar Cuenta Lenta?' })
        .getByRole('button', { name: 'Eliminar cuenta' })
        .click()
      await expect(remove).toHaveCount(0)

      const asked = page.waitForEvent('dialog')
      await page.close({ runBeforeUnload: true })
      const dialog = await asked
      expect(dialog.type()).toBe('beforeunload')
      await dialog.dismiss()
      await release()
      await expectQueued(page, 'account')

      // Once it is on the device, the page closes without asking.
      page.on('dialog', (unexpected) => unexpected.dismiss())
      const closed = page.waitForEvent('close')
      await page.close({ runBeforeUnload: true })
      await closed
    } finally {
      await context.close()
    }
  })

  test('una edición concurrente en dos dispositivos se resuelve sola, sin diálogo ni cola congelada', async ({
    browser,
  }) => {
    const email = uniqueEmail('conflict')
    const contextDeviceOne = await browser.newContext()
    const contextDeviceTwo = await browser.newContext()

    try {
      // Device 1 creates the account + transaction and syncs it, then a
      // second "device" (fresh context, same identity) pulls it down.
      const { tracker: deviceOne, page: pageOne } = await provisionUser(contextDeviceOne, email)
      await deviceOne.addAccount({ name: 'Cuenta Compartida', openingBalance: 0 })
      // Wait for the account's own `create` command to sync before the
      // second device references it: a reference is just the id (#624), so
      // the transaction would carry it either way — what this wait really
      // settles is that both devices share the same server row.
      await waitForSynced(pageOne)
      await deviceOne.addCustomTransaction({
        date: '2026-02-05',
        monthLabel: 'FEBRERO',
        type: 'expense',
        categoryLabel: 'Alimentación',
        amount: 20,
        description: 'Movimiento en disputa',
        accountLabel: 'Cuenta Compartida',
      })
      await waitForSynced(pageOne)

      const { tracker: deviceTwo, page: pageTwo } = await provisionUser(contextDeviceTwo, email)
      await deviceTwo.expectTransactionDescriptionVisible('Movimiento en disputa')
      // Wait for device two's *pull* (not just "nothing queued to push") to
      // land before editing offline: the edit bases on the version this
      // device's State carries (#624), which only the pull brings in —
      // without this, `editTransactionByDescription` below can race that
      // pull and base on a version it has not seen yet (see
      // `useSyncStore`'s `syncNow` doc comment).
      await waitForSynced(pageTwo)

      // Both devices go offline and edit the *same* row independently.
      await contextDeviceOne.setOffline(true)
      await contextDeviceTwo.setOffline(true)

      // Two edits in a row on device one: the second must not clash with the first.
      await deviceOne.editTransactionByDescription('Movimiento en disputa', { amount: 23 })
      await deviceOne.editTransactionByDescription('Movimiento en disputa', {
        amount: 21,
        category: 'Ocio',
      })
      await deviceTwo.editTransactionByDescription('Movimiento en disputa', {
        amount: 22,
      })

      // Device 1 reconnects first and wins the race — its edit becomes the
      // server's current version.
      await contextDeviceOne.setOffline(false)
      await waitForSynced(pageOne)
      await expect(pageOne.locator('#toast')).not.toContainText('una versión más reciente')

      // Device 2 reconnects with a now-stale `baseVersion` for the same
      // row: `apply-command.ts`'s optimistic-concurrency check rejects it
      // as a conflict — but per ADR 0003 there is no dialog to resolve. It
      // is reapplied automatically over device one's version, and the user
      // gets a discreet notice instead of a choice to make.
      await contextDeviceTwo.setOffline(false)
      await expect(pageTwo.locator('#toast')).toContainText(
        'se ha aplicado sobre una versión más reciente',
        { timeout: 15000 },
      )
      await expect(pageTwo.locator('[data-conflict-resolution-dialog]')).toHaveCount(0)
      await waitForSynced(pageTwo)

      // The queue kept moving through the conflict and drained on its own —
      // device two's amount wins and device one's category, which it did not touch, stays.
      await deviceTwo.reload()
      await deviceTwo.openTransactions()
      await deviceTwo.revealOlderTransactions()
      const disputedRow = deviceTwo.transactionRows.filter({ hasText: 'Movimiento en disputa' })
      await expect(disputedRow).toContainText('22,00 €')
      await expect(disputedRow).toContainText('Ocio')
    } finally {
      await contextDeviceOne.close()
      await contextDeviceTwo.close()
    }
  })

  test('los gastos en una cuenta borrada en otro dispositivo se nombran en un aviso que espera a que lo cierren', async ({
    browser,
  }) => {
    const email = uniqueEmail('rejected')
    const context = await browser.newContext()
    try {
      const { tracker, page } = await provisionUser(context, email)
      const otherDevice = async (command: Record<string, unknown>) => {
        const response = await context.request.post('/api/sync', {
          headers: await syncTestHeaders(context.request, email),
          data: { commands: [{ commandId: randomUUID(), entityType: 'account', ...command }] },
        })
        expect((await response.json()).results[0].status).toBe('applied')
      }
      const id = randomUUID()
      await otherDevice({
        action: 'create',
        data: { id, name: 'Hucha', kind: 'cash', currency: 'EUR', openingBalance: 0 },
      })
      await tracker.reload()
      await waitForSynced(page)

      await context.setOffline(true)
      for (const description of ['Pan', 'Cine']) {
        await tracker.addCustomTransaction({
          date: '2026-02-05',
          monthLabel: 'FEBRERO',
          type: 'expense',
          categoryLabel: 'Alimentación',
          amount: 10,
          description,
          accountLabel: 'Hucha',
        })
      }
      await otherDevice({ action: 'remove', entityId: id, baseVersion: 1 })

      await context.setOffline(false)
      const notice = page.getByRole('status').filter({ hasText: 'No se han guardado' })
      await expect(notice).toContainText('No se han guardado 2 movimientos: Pan y Cine.', {
        timeout: 15000,
      })
      await waitForSynced(page)
      await tracker.openSettings()
      await expect(notice).toBeVisible()

      await notice.getByRole('button', { name: 'Cerrar' }).click()
      await expect(notice).toBeHidden()
    } finally {
      await context.close()
    }
  })

  test('editar lo que otro dispositivo acaba de borrar deja solo el aviso de que no se ha guardado', async ({
    browser,
  }) => {
    const email = uniqueEmail('removed')
    const context = await browser.newContext()
    try {
      const { tracker, page } = await provisionUser(context, email)
      const otherDevice = async (command: Record<string, unknown>) => {
        const response = await context.request.post('/api/sync', {
          headers: await syncTestHeaders(context.request, email),
          data: { commands: [{ commandId: randomUUID(), ...command }] },
        })
        expect((await response.json()).results[0].status).toBe('applied')
      }
      const accountId = randomUUID()
      const id = randomUUID()
      const currency = 'EUR'
      await otherDevice({
        action: 'create',
        entityType: 'account',
        data: { id: accountId, name: 'Compartida', kind: 'cash', currency, openingBalance: 0 },
      })
      const description = 'Borrado a la vez'
      await otherDevice({
        action: 'create',
        entityType: 'transaction',
        data: {
          id,
          accountId,
          type: 'expense',
          date: '2026-02-05',
          description,
          amount: 20,
          currency,
        },
      })
      await tracker.reload()
      await waitForSynced(page)

      // This device does not hear of the deletion until its edit is saved.
      let hear = () => {}
      const edited = new Promise<void>((resolve) => (hear = resolve))
      await page.route('**/api/changes*', async (route) => {
        await edited
        await route.continue()
      })
      await otherDevice({
        action: 'remove',
        entityType: 'transaction',
        entityId: id,
        baseVersion: 1,
      })
      await tracker.editTransactionByDescription(description, { amount: 30 })
      await expect(tracker.toast).toHaveText('Movimiento actualizado.')
      hear()

      await expect(
        page.getByRole('status').filter({ hasText: 'No se ha guardado un cambio' }),
      ).toBeVisible()
      // Read once: waiting would let the toast go away by itself.
      expect(await tracker.toast.getAttribute('data-visible')).toBeNull()
    } finally {
      await context.close()
    }
  })

  test('un movimiento guardado en el móvil aparece en el ordenador abierto sin recargar', async ({
    browser,
  }) => {
    const email = uniqueEmail('live')
    const desktopContext = await browser.newContext()
    const mobileContext = await browser.newContext({ ...devices['Pixel 5'] })

    try {
      const { tracker: desktop, page: desktopPage } = await provisionUser(desktopContext, email)
      await desktop.addAccount({ name: 'Cuenta Viva', openingBalance: 0 })
      await waitForSynced(desktopPage)
      await desktop.openTransactions()
      await desktop.revealOlderTransactions()

      const { tracker: mobile, page: mobilePage } = await provisionUser(mobileContext, email)
      await waitForSynced(mobilePage)
      await mobile.addCustomTransaction({
        date: '2026-02-07',
        monthLabel: 'FEBRERO',
        type: 'expense',
        categoryLabel: 'Alimentación',
        amount: 9,
        description: 'Café desde el móvil',
        accountLabel: 'Cuenta Viva',
      })
      await waitForSynced(mobilePage)

      // No reload and no focus change: the open desktop tab must pick it up by itself.
      await expect(desktop.transactionRows.filter({ hasText: 'Café desde el móvil' })).toBeVisible({
        timeout: 10000,
      })
    } finally {
      await desktopContext.close()
      await mobileContext.close()
    }
  })
})
