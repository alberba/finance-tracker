import { test, expect, type BrowserContext, type Page } from '@playwright/test'
import { FinanceTrackerPage } from './pages/FinanceTrackerPage'

/**
 * Multi-user isolation E2E through the authenticated sync flow.
 *
 * Two independent browser contexts stand in for "user A" and "user B",
 * each authenticated via the `X-Test-User-Email` shim (`src/middleware.ts`
 * — only honored when `TEST_AUTH_ENABLED=true` and
 * `AUTH_ENFORCED` is off, this repo's CI/dev-only configuration).
 *
 * Each test user is provisioned only in the relational store and sync isolation follows the
 * authenticated principal resolved by the server.
 */

const TEST_USER_EMAIL_HEADER = 'X-Test-User-Email'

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
  // `goto()` waits for `data-finance-ready=true`, which the application
  // publishes only after state hydration and event binding. Do not wait for
  // `networkidle`: sync may legitimately keep network work in flight.
  return { tracker, page }
}

function uniqueEmail(label: string): string {
  return `pw-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@e2e.test`
}

test.describe('Aislamiento multiusuario (sync)', () => {
  let contextA: BrowserContext
  let contextB: BrowserContext

  test.beforeEach(async ({ browser }) => {
    contextA = await browser.newContext()
    contextB = await browser.newContext()
  })

  test.afterEach(async () => {
    await contextA?.close()
    await contextB?.close()
  })

  test('el movimiento creado por el usuario A no es visible para el usuario B', async () => {
    const { tracker: trackerA } = await provisionUser(contextA, uniqueEmail('a'))
    await trackerA.addAccount({ name: 'Cuenta A', openingBalance: 100 })
    await trackerA.addCustomTransaction({
      date: '2026-01-05',
      monthLabel: 'ENERO',
      type: 'expense',
      categoryLabel: 'Alimentación',
      amount: 42,
      description: 'Gasto exclusivo de A',
    })
    await trackerA.expectTransactionDescriptionVisible('Gasto exclusivo de A')

    const { tracker: trackerB } = await provisionUser(contextB, uniqueEmail('b'))
    await trackerB.openTransactions()
    await trackerB.revealOlderTransactions()

    await expect(trackerB.transactionsSection.getByText('Gasto exclusivo de A')).toHaveCount(0)
  })

  test('cada usuario conserva sus propios datos entre sesiones (misma identidad, contexto nuevo)', async ({
    browser,
  }) => {
    const email = uniqueEmail('owner')
    const { tracker: trackerA } = await provisionUser(contextA, email)
    await trackerA.addAccount({ name: 'Cuenta Persistente', openingBalance: 250 })
    await trackerA.addCustomTransaction({
      date: '2026-01-10',
      monthLabel: 'ENERO',
      type: 'income',
      categoryLabel: 'Nómina',
      amount: 1500,
      description: 'Nómina de A',
    })
    await trackerA.expectTransactionDescriptionVisible('Nómina de A')

    // A brand-new context re-authenticating as the *same* email must see the
    // same data back — isolation is per-identity, not per-browser-session,
    // the reverse assertion of the test above.
    const returningContext = await browser.newContext()
    try {
      const { tracker: returningTracker } = await provisionUser(returningContext, email)
      await returningTracker.expectTransactionDescriptionVisible('Nómina de A')
    } finally {
      await returningContext.close()
    }
  })
})
