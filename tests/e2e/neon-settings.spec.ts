import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { expectSyncCommand } from './pages/sync'
import { editScenarioState, holdVwceInFondos } from './seed-sync'

/**
 * Configuración (#443), desktop. The seed brings its accounts, so the journeys edit those.
 */
const section = (page: Page) => page.locator('#settings')

test.describe('Configuración', () => {
  test(
    'cambia la moneda en Preferencias y la ve aplicada al recargar',
    { tag: '@smoke' },
    async ({ page, tracker }) => {
      await tracker.openSettings()
      await expect(
        section(page).getByRole('heading', { name: 'Configuración', level: 1 }),
      ).toBeVisible()
      const index = section(page).getByRole('navigation', { name: 'Índice de configuración' })
      await expect(index.getByRole('link', { name: /Cuentas/ })).toBeVisible()

      await index.getByRole('link', { name: 'Preferencias' }).click()
      await section(page).getByLabel('Año de trabajo').fill('2025')
      await section(page).getByLabel('Moneda').fill('usd')
      const saved = expectSyncCommand(
        page,
        (command) => command.action === 'settingsUpdate' && command.patch.currency === 'USD',
      )
      await section(page).getByRole('button', { name: 'Guardar ajustes' }).click()
      await expect(page.getByRole('status')).toContainText('Configuración general guardada.')
      await saved

      await tracker.reload()
      await tracker.openSettings()
      await expect(section(page).getByLabel('Moneda')).toHaveValue('USD')
    },
  )

  test('edita una cuenta en su fila y ve el total al recargar', async ({ page, tracker }) => {
    await tracker.openSettings()
    const row = section(page).locator('[data-account-id]').first()
    const total = section(page).locator('[data-settings-total="cuentas"]')
    const before = await total.innerText()

    const balance = row.getByLabel(/^Saldo inicial de /)
    const renamed = expectSyncCommand(
      page,
      (command) =>
        command.action === 'update' &&
        command.entityType === 'account' &&
        command.patch.openingBalance === 1234.5,
    )
    await balance.fill('1.234,5')
    await balance.press('Enter')
    await renamed
    await expect(balance).toHaveValue(/^1\.234,50/)
    await expect(total).not.toHaveText(before)

    await tracker.reload()
    await tracker.openSettings()
    await expect(
      section(page)
        .locator('[data-account-id]')
        .first()
        .getByLabel(/^Saldo inicial de /),
    ).toHaveValue(/^1\.234,50/)
  })

  test('añade una cuenta y la elimina tras confirmarlo', async ({ page, tracker }) => {
    await tracker.openSettings()
    const created = expectSyncCommand(
      page,
      (command) =>
        command.action === 'create' &&
        command.entityType === 'account' &&
        command.data.name === 'Cuenta Vacaciones',
    )
    await section(page).getByLabel('Nombre de la nueva cuenta').fill('Cuenta Vacaciones')
    await section(page).getByLabel('Saldo inicial de la nueva cuenta').fill('500')
    await section(page).getByRole('button', { name: 'Añadir' }).first().click()
    await created

    const row = section(page)
      .locator('[data-account-id]')
      .filter({ has: page.getByRole('button', { name: 'Eliminar Cuenta Vacaciones' }) })
    await expect(row).toHaveCount(1)
    await expect(row.getByLabel(/^Saldo inicial de /)).toHaveValue(/^500,00/)

    await row.getByRole('button', { name: 'Eliminar Cuenta Vacaciones' }).click()
    const confirm = page.getByRole('alertdialog', { name: '¿Eliminar esta cuenta?' })
    await expect(confirm).toContainText('Cuenta Vacaciones')
    await confirm.getByRole('button', { name: 'Eliminar cuenta' }).click()
    await expect(row).toHaveCount(0)
  })

  test('añade, reordena y elimina una categoría de gasto', async ({ page, tracker }) => {
    await tracker.openSettings()
    const expenses = section(page).locator('[data-category-list="expenseCategories"]')

    await expenses.getByLabel('Nueva categoría de gastos').fill('Mascotas')
    await expenses.getByRole('button', { name: 'Añadir' }).click()
    const item = expenses.locator('[data-category="Mascotas"]')
    await expect(item).toBeVisible()
    await expect(expenses.locator('[data-category]').last()).toHaveAttribute(
      'data-category',
      'Mascotas',
    )

    await item.getByRole('button', { name: 'Subir Mascotas' }).click()
    await expect(expenses.locator('[data-category]').last()).not.toHaveAttribute(
      'data-category',
      'Mascotas',
    )

    await item.getByRole('button', { name: 'Eliminar categoría Mascotas' }).click()
    const confirm = page.getByRole('alertdialog', { name: '¿Eliminar esta categoría?' })
    await confirm.getByRole('button', { name: 'Eliminar categoría' }).click()
    await expect(item).toHaveCount(0)
  })

  test('crea una regla recurrente y la pausa', async ({ page, tracker }) => {
    await tracker.openSettings()
    await section(page).getByLabel('Descripción de la nueva regla').fill('Alquiler')
    await section(page).getByLabel('Descripción de la nueva regla').press('Enter')
    const panel = page.getByRole('dialog', { name: 'Nueva regla' })
    await expect(panel.getByLabel('Descripción')).toHaveValue('Alquiler')
    await panel.getByLabel('Importe').fill('800')
    const created = expectSyncCommand(
      page,
      (command) =>
        command.action === 'create' &&
        command.entityType === 'recurringRule' &&
        command.data.name === 'Alquiler',
    )
    await panel.getByRole('button', { name: 'Crear regla' }).click()
    await created

    const rule = section(page).locator('[data-settings-rule-id]').filter({ hasText: 'Alquiler' })
    await expect(rule.locator('[data-settings-rule-amount]')).toContainText('800,00')
    // The pause may race the rule's own calendar step; the durable rule write
    // rebuilds and resends it, so what counts is the state after the sync.
    await rule.getByRole('switch', { name: 'Regla Alquiler activa' }).click()
    await expect(rule).toContainText('Pausada')
    await tracker.waitForSync()
    await tracker.reload()
    await tracker.openSettings()
    await expect(rule).toContainText('Pausada')
  })

  test('muestra las conexiones desde el registro de proveedores y abre sus paneles', async ({
    page,
    tracker,
  }) => {
    await tracker.openSettings()
    const index = section(page).getByRole('navigation', { name: 'Índice de configuración' })
    await index.getByRole('link', { name: 'Conexiones' }).click()
    const cards = section(page).locator('[data-provider-card]')
    await expect(cards).toHaveCount(2)
    await expect(section(page).locator('[data-provider-card="stockevents"]')).toContainText(
      'Stock Events',
    )
    await expect(section(page).locator('[data-provider-card="bitvavo"]')).toContainText('Bitvavo')
    await section(page).getByRole('button', { name: 'Stock Events', exact: true }).click()
    const stockEvents = page.getByRole('dialog', { name: 'Stock Events' })
    await expect(stockEvents).toBeVisible()
    await stockEvents.getByRole('button', { name: 'Cerrar', exact: true }).click()
    await expect(stockEvents).toBeHidden()
    await section(page).getByRole('button', { name: 'Bitvavo', exact: true }).click()
    const bitvavo = page.getByRole('dialog', { name: 'Bitvavo', exact: true })
    await expect(bitvavo).toBeVisible()
    // Selecting inside the panel and releasing on the scrim must not close it.
    const box = await bitvavo.boundingBox()
    if (!box) throw new Error('El panel de Bitvavo no tiene caja')
    await page.mouse.move(box.x + box.width / 2, box.y + 80)
    await page.mouse.down()
    await page.mouse.move(20, 20, { steps: 6 })
    await page.mouse.up()
    await expect(bitvavo).toBeVisible()
    await bitvavo.getByRole('button', { name: 'Cerrar', exact: true }).last().click()
    await expect(bitvavo).toBeHidden()
  })

  test('enseña en el activo por qué Stock Events no pudo comprobar su símbolo', async ({
    page,
    tracker,
  }) => {
    const reason = 'Stock Events no respondió a tiempo'
    await page.route('**/api/integrations/stockevents', (route) =>
      route.fulfill({ json: { configured: true } }),
    )
    await page.route('**/api/stockevents/check-symbols', (route) => {
      const { checks } = route.request().postDataJSON() as { checks: object[] }
      return route.fulfill({
        json: { results: checks.map((check) => ({ ...check, status: 'error', message: reason })) },
      })
    })
    await holdVwceInFondos(page)
    await editScenarioState(page, (state) => {
      state.stockEvents.symbolMappings = [
        { symbol: 'VWCE', sync: true, watchlistId: 'lista', targetSymbol: '', hidden: false },
      ]
    })

    await tracker.openSettings()
    await section(page).getByRole('button', { name: 'Stock Events', exact: true }).click()
    const panel = page.getByRole('dialog', { name: 'Stock Events' })
    await panel.getByRole('button', { name: 'Comprobar símbolos' }).click()
    await expect(page.getByRole('status')).toContainText('1 símbolo(s) con problemas')
    await panel.getByRole('button', { name: 'Cerrar', exact: true }).click()

    const row = section(page)
      .getByRole('row')
      .filter({ has: page.getByLabel('Símbolo de cotización de Fondos Indexados') })
    await expect(row).toContainText(reason)
  })

  test('cierra sesión desde el bloque de cuenta y llega al login', async ({ page, tracker }) => {
    await tracker.openSettings()
    await tracker.waitForSync()
    await section(page).getByRole('button', { name: 'Cerrar sesión' }).click()
    // Sign-out first flushes what is still waiting to sync.
    await expect(page).toHaveURL(/\/login$/)
  })
})
