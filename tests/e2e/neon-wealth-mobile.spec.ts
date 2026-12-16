import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'

/**
 * Patrimonio en el marco móvil (#436), en el proyecto móvil.
 * Las cifras las prueba el
 * unit del view-model; aquí, abrir un mes cerrado desde el historial y que todo
 * se pueda pulsar con el dedo.
 */
test.use({ fixedTime: '2026-03-20T12:00:00Z' })

const section = (page: Page) => page.locator('#wealth')

test('abre un mes desde el historial y lee sus saldos', async ({ page, tracker }) => {
  await tracker.openWealth()
  await section(page).getByRole('button', { name: 'Por meses' }).click()
  await expect(
    section(page).getByRole('heading', { name: 'Balance por meses', level: 1 }),
  ).toBeVisible()

  await section(page)
    .getByRole('button', { name: /^Febrero, cerrado: / })
    .click()
  await expect(section(page).getByRole('heading', { name: 'Saldos de febrero' })).toBeVisible()
  await expect(section(page).locator('[data-wealth-status]')).toHaveText('Febrero cerrado')
  await expect(
    section(page).getByRole('textbox', { name: 'Saldo de Revolut en febrero' }),
  ).toBeVisible()
})
