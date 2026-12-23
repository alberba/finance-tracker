import { test as base, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { FinanceTrackerPage } from './pages/FinanceTrackerPage'
import { seedSyncUser, syncTestHeaders } from './seed-sync'

declare global {
  interface Window {
    __FINANCE_NAMESPACE__?: string
  }
}

type Fixtures = {
  testUserEmail: string
  tracker: FinanceTrackerPage
  // Freezes `Date` before the app loads. The selected year and month default to
  // today, so a figure asserted in one month differs from the next.
  fixedTime: string | undefined
}

export const test = base.extend<Fixtures>({
  // Playwright requires a destructured first argument, even when empty.
  // eslint-disable-next-line no-empty-pattern
  testUserEmail: async ({}, use) => {
    await use(`pw-${randomUUID()}@e2e.test`)
  },
  extraHTTPHeaders: async ({ testUserEmail }, use) => {
    await use({ 'X-Test-User-Email': testUserEmail })
  },
  // The demo keeps the guided tour's flags in the browser: seen, as for the
  // fixture's user, so it does not cover the page in unrelated journeys.
  context: async ({ context }, use) => {
    await context.addInitScript(() => {
      window.localStorage.setItem('finance-tour-desktop-seen', '1')
      window.localStorage.setItem('finance-tour-mobile-seen', '1')
    })
    // The server would ask the real providers: a price that arrives halfway changes the
    // figures of a journey. Without one the portfolio is worth its closes; a spec that
    // needs a price answers with `page.route`, which goes before this one.
    await context.route('**/api/market/**', (route) =>
      new URL(route.request().url()).pathname === '/api/market/quotes'
        ? route.fulfill({ json: { quotes: {} } })
        : route.fulfill({ status: 503, json: { error: 'Sin red en E2E' } }),
    )
    await use(context)
  },
  fixedTime: [undefined, { option: true }],
  tracker: async ({ page, context, fixedTime, testUserEmail }, use) => {
    if (fixedTime) {
      await page.clock.setFixedTime(new Date(fixedTime))
    }

    const email = testUserEmail
    const initialization = await context.request.post('/api/state/initialize', {
      headers: { 'X-Test-User-Email': email },
      data: {},
    })
    expect(
      initialization.ok(),
      `No se pudo inicializar la identidad E2E (${initialization.status()})`,
    ).toBe(true)
    await seedSyncUser(context.request, email)
    // Unrelated journeys start after the setup wizard and the guided tour; the
    // onboarding and tour specs provision untouched users and exercise the
    // real first show.
    const completed = await context.request.post('/api/sync', {
      headers: await syncTestHeaders(context.request, email),
      data: {
        commands: [
          {
            commandId: randomUUID(),
            action: 'settingsUpdate',
            patch: {
              onboardingPresented: true,
              onboardingCompleted: true,
              tourDesktopSeen: true,
              tourMobileSeen: true,
            },
          },
        ],
      },
    })
    expect(completed.ok(), await completed.text()).toBe(true)
    const tracker = new FinanceTrackerPage(page)
    await tracker.goto()
    await use(tracker)
  },
})

export { expect }
