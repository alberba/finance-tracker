import { randomUUID } from 'node:crypto'
import { test, expect, type Page } from '@playwright/test'
import { FinanceTrackerPage } from './pages/FinanceTrackerPage'
import { syncTestHeaders } from './seed-sync'

/** Un usuario con una suscripción vencida y el reloj al día siguiente del cobro. */
async function seedDueSubscription(page: Page): Promise<void> {
  const email = `pw-subscription-${randomUUID()}@e2e.test`
  await page.context().setExtraHTTPHeaders({ 'X-Test-User-Email': email })
  const initialization = await page.request.post('/api/state/initialize', { data: {} })
  expect(initialization.ok()).toBe(true)
  const headers = await syncTestHeaders(page.request, email)
  const accountId = randomUUID()
  const seeded = await page.request.post('/api/sync', {
    headers,
    data: {
      commands: [
        {
          commandId: randomUUID(),
          action: 'create',
          entityType: 'account',
          data: {
            id: accountId,
            name: 'Cuenta Todoist',
            kind: 'cash',
            currency: 'EUR',
            openingBalance: 0,
          },
        },
        {
          commandId: randomUUID(),
          action: 'create',
          entityType: 'subscription',
          data: {
            id: randomUUID(),
            name: 'Todoist',
            accountId,
            amount: 48,
            currency: 'EUR',
            startDate: '2025-09-12',
            nextChargeDate: '2026-09-12',
            frequency: 'yearly',
            isActive: true,
          },
        },
      ],
    },
  })
  expect(seeded.ok()).toBe(true)
  expect((await seeded.json()).results.map((result: { status: string }) => result.status)).toEqual([
    'applied',
    'applied',
  ])
  await page.clock.setFixedTime(new Date('2026-09-13T10:00:00Z'))
}

async function storedCharges(page: Page): Promise<number> {
  const response = await page.request.get('/api/bootstrap')
  return (await response.json()).transactions.filter(
    (tx: { description: string }) => tx.description === 'Todoist',
  ).length
}

test('sync guarda el cobro vencido al arrancar y no lo duplica al recargar', async ({ page }) => {
  await seedDueSubscription(page)
  const tracker = new FinanceTrackerPage(page)
  await tracker.goto()
  await tracker.openTransactions()
  const charges = tracker.transactionRows.filter({ hasText: 'Todoist' })
  await expect(charges).toHaveCount(1)
  await expect.poll(() => storedCharges(page)).toBe(1)
  await tracker.reload()
  await tracker.openTransactions()
  await expect(charges).toHaveCount(1)
})

test('dos pestañas abiertas al llegar el día apuntan el gasto sin recargar, una sola vez', async ({
  page,
  context,
}) => {
  await seedDueSubscription(page)
  const tabs = [page, await context.newPage()].map((tab) => ({
    tab,
    tracker: new FinanceTrackerPage(tab),
  }))
  for (const { tab, tracker } of tabs) {
    await tab.clock.setFixedTime(new Date('2026-09-11T10:00:00Z'))
    await tracker.goto()
    await tracker.openTransactions()
  }
  expect(await storedCharges(page)).toBe(0)

  await Promise.all(
    tabs.map(async ({ tab }) => {
      await tab.clock.setFixedTime(new Date('2026-09-13T10:00:00Z'))
      await tab.evaluate(() => window.dispatchEvent(new Event('focus')))
    }),
  )
  for (const { tracker } of tabs) {
    await expect(tracker.transactionRows.filter({ hasText: 'Todoist' })).toHaveCount(1)
  }
  await expect.poll(() => storedCharges(page)).toBe(1)
  for (const { tracker } of tabs) {
    await tracker.reload()
    await tracker.openTransactions()
    await expect(tracker.transactionRows.filter({ hasText: 'Todoist' })).toHaveCount(1)
  }
  expect(await storedCharges(page)).toBe(1)
})

test('dos pestañas abiertas a la vez cobran una sola vez la suscripción vencida', async ({
  page,
  context,
}) => {
  await seedDueSubscription(page)
  const other = await context.newPage()
  await other.clock.setFixedTime(new Date('2026-09-13T10:00:00Z'))

  // Ninguna recibe sus datos hasta que las dos los han pedido: ambas ven el cobro pendiente.
  let waiting = 0
  let release = () => {}
  const bothAsked = new Promise<void>((resolve) => (release = resolve))
  await context.route('**/api/bootstrap', async (route) => {
    const response = await route.fetch()
    if (++waiting === 2) release()
    await bothAsked
    await route.fulfill({ response })
  })
  const trackers = [new FinanceTrackerPage(page), new FinanceTrackerPage(other)]
  await Promise.all(trackers.map((tracker) => tracker.goto()))

  await expect.poll(() => storedCharges(page)).toBe(1)
  for (const tracker of trackers) {
    await tracker.reload()
    await tracker.openTransactions()
    await expect(tracker.transactionRows.filter({ hasText: 'Todoist' })).toHaveCount(1)
  }
  expect(await storedCharges(page)).toBe(1)
})
