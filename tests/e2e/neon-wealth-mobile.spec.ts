import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { expectItemsFit, expectWholeFigure, fillFigure, useLargeText } from './pages/controls'
import { holdQuotedAndUnquoted, leaveTitlesOut, serveMarchCloses } from './seed-sync'

/**
 * Patrimonio en el marco móvil (#436), en el proyecto móvil.
 * Las cifras las prueba el
 * unit del view-model; aquí, abrir un mes cerrado desde el historial, cerrar uno
 * escribiendo solo lo que no cotiza y que todo se pueda pulsar con el dedo.
 */
test.use({ fixedTime: '2026-03-20T12:00:00Z' })

const section = (page: Page) => page.locator('#wealth')

test.describe('con inversiones que cotizan', () => {
  test.use({ fixedTime: '2026-04-05T12:00:00Z' })

  test('cierra marzo tecleando solo la inversión que no cotiza, en su hoja', async ({
    page,
    tracker,
  }) => {
    await serveMarchCloses(page)
    await holdQuotedAndUnquoted(page)
    await tracker.openWealth()
    await section(page).getByRole('button', { name: 'Por meses' }).click()
    await section(page)
      .getByRole('button', { name: /^Marzo, sin cerrar: / })
      .click()

    const balance = (name: string, figure: string) =>
      section(page).getByRole('button', { name: `Saldo de ${name} en marzo: ${figure}` })
    await expect(balance('Bróker', '1.200,00')).toBeVisible()
    await expect(balance('Dólares', '1.170,00')).toBeVisible()
    await section(page)
      .getByRole('button', { name: /^Saldo de Plan en marzo: / })
      .click()
    const plan = page.getByRole('dialog', { name: 'Plan' })
    await plan.getByRole('textbox', { name: 'Saldo de Plan en marzo' }).fill('1250000')
    await expectWholeFigure(plan.getByRole('textbox'))
    await plan.getByRole('button', { name: 'Cerrar' }).click()
    await expectWholeFigure(balance('Plan', '1.250.000,00'))
    await balance('Plan', '1.250.000,00').click()
    // It comes selected: the first key replaces it.
    await expect(plan.getByRole('textbox')).toBeFocused()
    for (const key of ['9', '0', '0', 'Sumar', '2', '0', '0', 'Restar', '5', '0'])
      await plan.getByRole('button', { name: key, exact: true }).click()
    await expect(plan.getByRole('status')).toHaveText('= 1.050,00 €')
    await plan.getByRole('button', { name: 'Cerrar' }).click()
    await section(page).getByRole('button', { name: 'Cerrar marzo' }).click()

    await expect(section(page).locator('[data-wealth-status]')).toHaveText('Marzo cerrado')
    await expect(balance('Bróker', '1.200,00')).toBeVisible()
    await expect(balance('Plan', '1.050,00')).toBeVisible()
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
    await expect(tracker.operationDetails(sheet)).toContainText('Bróker')
    await expect(sheet.getByRole('button', { name: /^Títulos: / })).toHaveAccessibleDescription(
      'Los que tenías antes de 2026',
    )
    await expect(sheet.getByRole('textbox', { name: 'Fecha' })).toHaveValue('01/01/2026')
    await fillFigure(sheet, 'Títulos', '4')
    await fillFigure(sheet, 'Precio', '100')
    await sheet.getByRole('button', { name: 'Guardar apertura' }).click()

    await expect(sheet).toBeHidden()
    await expect(
      section(page).getByRole('button', { name: /^Saldo de Bróker en marzo: / }),
    ).toHaveAccessibleDescription('Por revisar 2 compras sin títulos')
  })
})

test('a 320 px con la letra al doble, cada filtro y cada cuenta caben en su sitio', async ({
  page,
  tracker,
}) => {
  await tracker.openWealth()
  await useLargeText(page)
  await expectItemsFit(section(page).getByRole('group', { name: 'Filtrar cuentas' }), 4)
  const cash = section(page)
    .getByRole('region', { name: /^Efectivo/ })
    .getByRole('list')
  await expectItemsFit(cash, await cash.getByRole('listitem').count())
})
