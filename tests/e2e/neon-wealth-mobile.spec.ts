import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { holdQuotedAndUnquoted, leaveTitlesOut, serveMarchCloses } from './seed-sync'

/**
 * Patrimonio en el marco móvil (#436), en el proyecto móvil.
 * Las cifras las prueba el
 * unit del view-model; aquí, abrir un mes cerrado desde el historial, cerrar uno
 * escribiendo solo lo que no cotiza y que todo se pueda pulsar con el dedo.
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

test.describe('con inversiones que cotizan', () => {
  test.use({ fixedTime: '2026-04-05T12:00:00Z' })

  test('cierra marzo escribiendo solo la inversión que no cotiza', async ({ page, tracker }) => {
    await serveMarchCloses(page)
    await holdQuotedAndUnquoted(page)
    await tracker.openWealth()
    await section(page).getByRole('button', { name: 'Por meses' }).click()
    await section(page)
      .getByRole('button', { name: /^Marzo, sin cerrar: / })
      .click()

    const field = (name: string) =>
      section(page).getByRole('textbox', { name: `Saldo de ${name} en marzo` })
    await expect(field('Bróker')).toHaveValue('1.200,00')
    await expect(field('Dólares')).toHaveValue('1.170,00')
    await field('Plan').fill('1050')
    await section(page).getByRole('button', { name: 'Cerrar marzo' }).click()

    await expect(section(page).locator('[data-wealth-status]')).toHaveText('Marzo cerrado')
    await expect(field('Bróker')).toHaveValue('1.200,00')
    await expect(field('Plan')).toHaveValue('1.050,00')
  })

  test('apunta la apertura que falta desde su aviso', async ({ page, tracker }) => {
    await serveMarchCloses(page)
    await holdQuotedAndUnquoted(page)
    await leaveTitlesOut(page)
    await tracker.openWealth()
    await section(page).getByRole('button', { name: 'Por meses' }).click()
    await section(page)
      .getByRole('button', { name: /^Marzo, sin cerrar: / })
      .click()
    await section(page).getByRole('button', { name: 'Faltan títulos anteriores a 2026' }).click()

    const sheet = page.getByRole('dialog', { name: 'Apertura de AAA' })
    await expect(sheet.getByRole('button', { name: 'Cuenta de inversión' })).toContainText('Bróker')
    await expect(sheet.getByLabel('Títulos')).toHaveAccessibleDescription(
      'Los que tenías antes de 2026',
    )
    await expect(sheet.getByRole('textbox', { name: 'Fecha' })).toHaveValue('01/01/2026')
    await sheet.getByLabel('Títulos').fill('4')
    await sheet.getByLabel('Precio').fill('100')
    await sheet.getByRole('button', { name: 'Guardar apertura' }).click()

    await expect(sheet).toBeHidden()
    await expect(
      section(page).getByRole('textbox', { name: 'Saldo de Bróker en marzo' }),
    ).toHaveAccessibleDescription('Por revisar 2 compras sin títulos')
  })
})
