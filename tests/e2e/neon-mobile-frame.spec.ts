import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'

/** Marco móvil (#425). */
const bottomBar = (page: Page) => page.getByRole('navigation', { name: 'Navegación principal' })

test.describe('Marco móvil nuevo', () => {
  test.beforeEach(async ({ tracker }) => {
    await tracker.goto()
  })

  test('al recorrer Movimientos con Tab, las barras no tapan el control con foco', async ({
    page,
    tracker,
  }) => {
    await tracker.openTransactions()
    const bar = (await bottomBar(page).boundingBox())!
    const rows = tracker.transactionRows
    await rows.first().focus()
    const seen = new Set<string>()
    while (seen.size < 12) {
      await page.keyboard.press('Tab')
      const { id, bottom } = await page.evaluate(() => {
        const active = document.activeElement as HTMLElement
        return { id: active.dataset.txId, bottom: active.getBoundingClientRect().bottom }
      })
      expect(bottom).toBeLessThanOrEqual(bar.y)
      if (id) seen.add(id)
    }
  })
})
