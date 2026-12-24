import { test as base, expect } from './fixtures'

const test = base.extend({
  page: async ({ page }, use) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error' && message.text().includes('Error hydrating')) {
        errors.push(message.text())
      }
    })
    await use(page)
    expect(errors, 'The workspace must hydrate without replacing its Vue runtime').toEqual([])
  },
})

test('hydrates the workspace without client runtime errors', async ({ tracker }) => {
  await expect(
    tracker.dashboardSection.getByRole('button', { name: 'Apuntar' }).first(),
  ).toBeEnabled()
})

test('opens without network after one visit, from the page the service worker stored', async ({
  tracker,
  context,
}) => {
  await tracker.expectStoredForOffline('/')
  await context.setOffline(true)

  await tracker.goto()
  await tracker.openTransactions()
})
