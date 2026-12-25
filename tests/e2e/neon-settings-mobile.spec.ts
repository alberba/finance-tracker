import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { expectSyncCommand } from './pages/sync'
import { splitFundInstrument } from './seed-sync'

/**
 * Configuración in the mobile frame (#444), in the mobile
 * project. The index opens each
 * apartado on its own screen; the seed brings its accounts. Labels and counts
 * are the view-model's unit tests'; here, what the user does and what they get.
 */
const section = (page: Page) => page.locator('#settings')
const index = (page: Page) => section(page).getByRole('navigation', { name: 'Ajustes' })

async function openPart(page: Page, label: string): Promise<void> {
  await index(page)
    .getByRole('button', { name: new RegExp(`^${label} `) })
    .click()
  await expect(
    section(page).getByRole('heading', { name: label, level: 1, exact: true }),
  ).toBeVisible()
}

test.beforeEach(async ({ tracker }) => {
  await tracker.openSettings()
})

test('edita una cuenta en su hoja, añade otra y la elimina', async ({ page }) => {
  await openPart(page, 'Cuentas')
  const total = section(page).locator('[data-settings-total="cuentas"]')
  const before = await total.innerText()

  const first = section(page).locator('[data-settings-row]').first()
  await first.getByRole('button', { name: /^Editar / }).click()
  const edit = page.getByRole('dialog', { name: 'Editar cuenta' })
  await expect(edit).toBeVisible()
  const updated = expectSyncCommand(
    page,
    (command) =>
      command.action === 'update' &&
      command.entityType === 'account' &&
      command.patch.openingBalance === 1234.5,
  )
  await edit.getByLabel('Saldo inicial').fill('1.234,5')
  await edit.getByRole('button', { name: 'Guardar' }).click()
  await expect(edit).toBeHidden()
  await updated
  await expect(first.locator('[data-settings-row-amount]')).toContainText('1.234,50')
  await expect(total).not.toHaveText(before)

  await section(page).getByRole('button', { name: 'Nueva cuenta' }).click()
  const fresh = page.getByRole('dialog', { name: 'Nueva cuenta' })
  await fresh.getByLabel('Nombre').fill('Cuenta Vacaciones')
  await fresh.getByLabel('Saldo inicial').fill('500')
  const created = expectSyncCommand(
    page,
    (command) =>
      command.action === 'create' &&
      command.entityType === 'account' &&
      command.data.name === 'Cuenta Vacaciones',
  )
  await fresh.getByRole('button', { name: 'Añadir' }).click()
  await expect(fresh).toBeHidden()
  await created

  const row = section(page).locator('[data-settings-row]').filter({ hasText: 'Cuenta Vacaciones' })
  await expect(row.locator('[data-settings-row-amount]')).toContainText('500,00')
  await row.getByRole('button', { name: 'Eliminar Cuenta Vacaciones' }).click()
  const confirm = page.getByRole('alertdialog', { name: '¿Eliminar Cuenta Vacaciones?' })
  await confirm.getByRole('button', { name: 'Eliminar cuenta' }).click()
  await expect(row).toHaveCount(0)
})

test('la regla se lee entera en su fila y se elimina desde su detalle', async ({
  page,
  tracker,
}) => {
  await openPart(page, 'Recurrentes')
  await section(page).getByRole('button', { name: 'Nueva regla' }).click()
  const form = page.getByRole('dialog', { name: 'Nueva regla' })
  await form.getByLabel('Descripción').fill('Nómina mensual')
  await form.getByLabel('Importe').fill('2350')
  await form.getByRole('button', { name: 'Crear regla' }).click()
  await expect(form).toBeHidden()

  const row = section(page).locator('[data-settings-row]').filter({ hasText: 'Nómina mensual' })
  const name = row.getByText('Nómina mensual', { exact: true })
  await expect
    .poll(() => name.evaluate((element) => element.scrollWidth <= element.clientWidth))
    .toBe(true)

  await row.getByRole('button', { name: 'Ver Nómina mensual' }).click()
  const detail = page.getByRole('dialog', { name: 'Historial de la regla' })
  await detail.getByRole('button', { name: 'Eliminar regla' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Eliminar regla' }).click()
  await expect(detail).toBeHidden()
  await expect(row).toHaveCount(0)
  await tracker.waitForSync()
})

test('muestra las conexiones del registro de proveedores en móvil', async ({ page, tracker }) => {
  await tracker.openSettings()
  await openPart(page, 'Conexiones')
  await expect(section(page).locator('[data-provider-card]')).toHaveCount(2)
  await expect(section(page).locator('[data-provider-card="stockevents"]')).toContainText(
    'Stock Events',
  )
  await expect(section(page).locator('[data-provider-card="bitvavo"]')).toContainText('Bitvavo')
  await section(page).getByRole('button', { name: 'Bitvavo', exact: true }).click()
  const bitvavo = page.getByRole('dialog', { name: 'Bitvavo', exact: true })
  await expect(bitvavo).toBeVisible()
  await bitvavo.getByRole('button', { name: 'Cerrar', exact: true }).last().click()
  await expect(bitvavo).toBeHidden()
})

test('una regla de ahorro sin categorías crea la suya, que se gestiona en «Ahorro»', async ({
  page,
  tracker,
}) => {
  await openPart(page, 'Recurrentes')
  await section(page).getByRole('button', { name: 'Nueva regla' }).click()
  const form = page.getByRole('dialog', { name: 'Nueva regla' })
  await form.getByRole('button', { name: 'Ahorro' }).click()
  await form.getByLabel('Descripción').fill('Viaje a Japón')
  await form.getByLabel('Importe').fill('150')
  await form.getByRole('button', { name: 'Crear regla' }).click()
  await expect(form).toBeHidden()
  await tracker.waitForSync()
  await tracker.reload()
  await tracker.openSettings()

  await openPart(page, 'Categorías')
  const kinds = section(page).getByRole('group', { name: 'Tipo de categoría' })
  await kinds.getByRole('button', { name: 'Ahorro' }).click()
  const savings = section(page).getByRole('list', { name: 'Categorías de ahorro' })
  await savings.getByRole('button', { name: 'Viaje a Japón', exact: true }).click()
  await savings.getByRole('button', { name: 'Eliminar categoría Viaje a Japón' }).click()
  await expect(
    page.getByRole('alertdialog', { name: 'No se puede eliminar «Viaje a Japón»' }),
  ).toBeVisible()
})

test('vincula desde la hoja del activo la compra que está en otro instrumento', async ({
  page,
}) => {
  await splitFundInstrument(page)
  await openPart(page, 'Activos')
  const row = section(page).getByRole('button', { name: /^Editar Fondos Indexados/ })
  await expect(row).toContainText('Revisar 1 movimiento')
  await row.click()
  const sheet = page.getByRole('dialog', { name: 'Editar activo' })
  await sheet.getByRole('button', { name: 'Vincular' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Vincular' }).click()

  await expect(sheet).toBeHidden()
  await expect(row).not.toContainText('Revisar')
})
