import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import type { FinanceTrackerPage } from './pages/FinanceTrackerPage'
import { resetUser } from './seed-sync'

async function startWithoutAccounts(
  page: Page,
  tracker: FinanceTrackerPage,
  testUserEmail: string,
) {
  await tracker.goto()
  await resetUser(page.request, testUserEmail)
  await tracker.reload()
}

test('sin cuentas no se apuntan movimientos, y crear una lo desbloquea', async ({
  page,
  tracker,
  testUserEmail,
}) => {
  await startWithoutAccounts(page, tracker, testUserEmail)

  const create = tracker.transactionsSection.getByRole('button', {
    name: 'Nuevo movimiento',
    exact: true,
  })
  const requirement = tracker.transactionsSection.getByText(
    'Crea una cuenta en Configuración para registrar movimientos y suscripciones.',
  )
  await tracker.openTransactions()
  await expect(create).toBeDisabled()
  await expect(requirement).toBeVisible()

  // Without accounts the budget still works: the reset leaves the default categories.
  await tracker.openBudget()
  await expect(tracker.budgetSection.getByText(/Crea una cuenta/)).toHaveCount(0)

  await tracker.addAccount({ name: 'Cuenta inicial' })
  await tracker.openTransactions()
  await expect(create).toBeEnabled()
  await expect(requirement).toHaveCount(0)

  await tracker.openSettings()
  await tracker
    .section('settings')
    .getByRole('button', { name: 'Eliminar Cuenta inicial', exact: true })
    .click()
  await page
    .getByRole('alertdialog', { name: '¿Eliminar Cuenta inicial?' })
    .getByRole('button', { name: 'Eliminar cuenta', exact: true })
    .click()
  await tracker.openTransactions()
  await expect(create).toBeDisabled()
  await expect(requirement).toBeVisible()
})

test('sin cuentas, la hoja de Inversión las crea y apunta la compra', async ({
  page,
  tracker,
  testUserEmail,
}) => {
  await startWithoutAccounts(page, tracker, testUserEmail)

  await tracker.openInvestment()
  await tracker.openEntrySheet()
  const sheet = tracker.entrySheet
  await sheet.getByLabel('Nombre').fill('Nómina')
  await sheet.getByRole('button', { name: 'Crear una cuenta', exact: true }).click()
  await sheet.getByLabel('Nombre').fill('Trade Republic')
  await sheet.getByRole('button', { name: 'Crear una cuenta de inversión' }).click()

  await sheet.getByLabel('Símbolo').fill('VWCE')
  await sheet.getByLabel('Títulos').fill('2')
  await sheet.getByLabel('Precio').fill('100')
  await tracker.entrySaveButton.click()
  await expect(sheet).toBeHidden()
  // After a reload: the purchase and its accounts were kept, not only shown.
  await tracker.reload()
  await tracker.openTransactions()
  await expect(tracker.transactionsSection.getByText(/VWCE/).first()).toBeVisible()
})
