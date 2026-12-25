import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { breakLocalWrites, expectSyncCommand } from './pages/sync'
import { splitFundInstrument } from './seed-sync'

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
      const year = section(page).getByLabel('Año de trabajo')
      const current = await year.inputValue()
      await year.fill('1999')
      await year.press('Enter')
      await expect(year).toHaveAccessibleDescription('Entre 2000 y 2100.')
      await year.fill(current)
      await expect(year).toHaveAccessibleDescription('')
      await year.fill('2025')
      await year.press('Enter')
      await expect(page.getByRole('status')).toContainText('Configuración general guardada.')
      await expect(year).toHaveValue('2025')

      const saved = expectSyncCommand(
        page,
        (command) => command.action === 'settingsUpdate' && command.patch.currency === 'USD',
      )
      await section(page).getByLabel('Moneda').fill('usd')
      await section(page).getByLabel('Moneda').press('Tab')
      await page
        .getByRole('alertdialog', { name: '¿Cambiar a US$?' })
        .getByRole('button', { name: 'Cambiar moneda' })
        .click()
      await saved

      await tracker.reload()
      await tracker.openSettings()
      await expect(section(page).getByLabel('Moneda')).toHaveValue('USD')
    },
  )

  test('con importes guardados pregunta antes de cambiar la moneda, y al cancelar no cambia', async ({
    page,
    tracker,
  }) => {
    await tracker.openSettings()
    const currency = section(page).getByLabel('Moneda')
    const dialog = page.getByRole('alertdialog', { name: '¿Cambiar a US$?' })
    const cancel = dialog.getByRole('button', { name: 'Cancelar' })

    await currency.fill('usd')
    await currency.press('Enter')
    await expect(dialog).toContainText(
      /Tus importes no se convierten: 1\.000\s€ pasan a ser 1\.000\sUS\$\./,
    )
    await expect(cancel).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(currency).toHaveValue('EUR')
    await expect(currency).toBeFocused()

    await currency.fill('usd')
    await currency.press('Tab')
    await expect(cancel).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(dialog).toBeHidden()
    await expect(currency).toHaveValue('EUR')
    await expect(currency).toBeFocused()

    await tracker.reload()
    await tracker.openSettings()
    await expect(currency).toHaveValue('EUR')
  })

  test('Escape en la puesta en marcha con una moneda a medio escribir la cierra sin preguntar', async ({
    page,
    tracker,
  }) => {
    await tracker.openSettings()
    const currency = section(page).getByLabel('Moneda')
    await section(page).getByRole('button', { name: 'Puesta en marcha' }).click()
    const setup = page.locator('[data-setup]')
    await setup.getByRole('button', { name: 'Otra' }).click()
    await setup.getByLabel('Código de tres letras').fill('SEK')
    await page.keyboard.press('Escape')

    await expect(setup).toBeHidden()
    await currency.click()
    await expect(currency).toBeFocused()
    await expect(currency).toHaveValue('EUR')
  })

  test('volver atrás con una moneda a medio escribir avisa de que no ha cambiado', async ({
    page,
    tracker,
  }) => {
    await tracker.openSettings()
    const currency = section(page).getByLabel('Moneda')
    await currency.fill('usd')
    await page.goBack()
    await expect(page.locator('#toast')).toHaveText('No se ha cambiado la moneda.')

    await tracker.openSettings()
    await expect(currency).toHaveValue('EUR')
  })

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
    await balance.fill('abc')
    await balance.press('Tab')
    await expect(balance).toHaveAccessibleDescription('El saldo inicial no es un número.')
    await expect(balance).toHaveValue('abc')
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

  test('vincula al activo la compra que está en otro instrumento con su símbolo', async ({
    page,
    tracker,
  }) => {
    await tracker.openSettings()
    await splitFundInstrument(page)
    const row = section(page)
      .locator('[data-asset-id]')
      .filter({ has: page.getByRole('button', { name: 'Eliminar Fondos Indexados' }) })
    await expect(row).toContainText('Revisar 1 movimiento')

    await row.getByRole('button', { name: /^Vincular 1 movimiento/ }).click()
    const question = page.getByRole('alertdialog', { name: '¿Vincular 1 movimiento a FNDX?' })
    await expect(question).toContainText('Cotización actual: FNDX (FNDX.E2E).')
    await question.getByRole('button', { name: 'Cancelar' }).click()
    await expect(row).toContainText('Revisar 1 movimiento')

    const linked = expectSyncCommand(
      page,
      (command) => command.action === 'update' && command.entityType === 'transaction',
    )
    await row.getByRole('button', { name: /^Vincular 1 movimiento/ }).click()
    await question.getByRole('button', { name: 'Vincular' }).click()
    await linked
    await tracker.reload()
    await expect(row).toBeVisible()
    await expect(row).not.toContainText('Revisar')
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
    await tracker.addAccount({ name: 'Cuenta Vacaciones', openingBalance: 500 })
    await created

    const row = section(page)
      .locator('[data-account-id]')
      .filter({ has: page.getByRole('button', { name: 'Eliminar Cuenta Vacaciones' }) })
    await expect(row).toHaveCount(1)
    await expect(row.getByLabel(/^Saldo inicial de /)).toHaveValue(/^500,00/)

    await row.getByRole('button', { name: 'Eliminar Cuenta Vacaciones' }).click()
    const confirm = page.getByRole('alertdialog', { name: '¿Eliminar Cuenta Vacaciones?' })
    await confirm.getByRole('button', { name: 'Eliminar cuenta' }).click()
    await expect(row).toHaveCount(0)
  })

  test('lo que no se pudo guardar no se da por hecho y sigue escrito', async ({
    page,
    tracker,
  }) => {
    await tracker.openSettings()
    const notice = page.locator('#toast')
    const restore = await breakLocalWrites(page)

    await section(page).getByRole('button', { name: 'Añadir cuenta' }).click()
    const panel = page.getByRole('dialog', { name: 'Nueva cuenta' })
    await panel.getByLabel('Nombre').fill('Cuenta Vacaciones')
    await panel.getByLabel('Saldo inicial').fill('500')
    await panel.getByRole('button', { name: 'Añadir' }).click()
    await expect(notice).toHaveText('No se pudo guardar. Inténtalo de nuevo.')
    await expect(panel.getByLabel('Nombre')).toHaveValue('Cuenta Vacaciones')
    await expect(panel.getByLabel('Saldo inicial')).toHaveValue('500')

    await restore()
    await panel.getByRole('button', { name: 'Añadir' }).click()
    await expect(panel).toBeHidden()
    await expect(notice).toHaveText('Elemento agregado.')
    const remove = section(page).getByRole('button', { name: 'Eliminar Cuenta Vacaciones' })
    await expect(remove).toHaveCount(1)

    await breakLocalWrites(page)
    const balance = section(page).getByLabel('Saldo inicial de Cuenta Vacaciones')
    await balance.fill('750')
    await balance.press('Enter')
    await expect(balance).toHaveAccessibleDescription('No se ha guardado.')
    await expect(balance).toHaveValue('750')

    const ticker = section(page).locator('[data-asset-quote]').first()
    await ticker.fill('OTRO.DE')
    await ticker.press('Enter')
    await expect(ticker).toHaveAccessibleDescription('No se ha guardado.')
    await expect(ticker).toHaveValue('OTRO.DE')

    await remove.click()
    const confirm = page.getByRole('alertdialog', { name: '¿Eliminar Cuenta Vacaciones?' })
    await confirm.getByRole('button', { name: 'Eliminar cuenta' }).click()
    await expect(notice).toHaveText('No se pudo eliminar. Inténtalo de nuevo.')
    await expect(remove).toHaveCount(1)
  })

  test('sin poder abrir el almacenamiento, la cuenta nueva no se queda en pantalla', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      IDBFactory.prototype.open = () => {
        throw new DOMException('Sin acceso', 'SecurityError')
      }
    })
    await page.goto('/configuracion')
    await section(page).getByRole('button', { name: 'Añadir cuenta' }).click()
    const panel = page.getByRole('dialog', { name: 'Nueva cuenta' })
    await panel.getByLabel('Nombre').fill('Cuenta Vacaciones')
    await panel.getByRole('button', { name: 'Añadir' }).click()

    await expect(page.locator('#toast')).toHaveText('No se pudo guardar. Inténtalo de nuevo.')
    await expect(panel.getByLabel('Nombre')).toHaveValue('Cuenta Vacaciones')
    await panel.getByRole('button', { name: 'Cancelar' }).click()
    await expect(section(page).locator('[data-account-id]')).toHaveCount(0)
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

    await item.getByRole('button', { name: 'Mascotas', exact: true }).click()
    await item.getByRole('button', { name: 'Subir Mascotas' }).click()
    await expect(expenses.locator('[data-category]').last()).not.toHaveAttribute(
      'data-category',
      'Mascotas',
    )

    await item.getByRole('button', { name: 'Eliminar categoría Mascotas' }).click()
    const confirm = page.getByRole('alertdialog', { name: '¿Eliminar Mascotas?' })
    await confirm.getByRole('button', { name: 'Eliminar categoría' }).click()
    await expect(item).toHaveCount(0)
  })

  test('explica por qué no se elimina una cuenta o una categoría en uso', async ({
    page,
    tracker,
  }) => {
    await tracker.openSettings()
    const explained = page.getByRole('alertdialog', { name: /^No se puede eliminar/ })
    const account = section(page).getByRole('button', { name: 'Eliminar Revolut', exact: true })
    await account.click()
    await expect(explained).toHaveAccessibleName('No se puede eliminar «Revolut»')
    const movements = explained.getByText('Movimientos', { exact: true })
    await expect(movements).toBeHidden()
    await explained.getByText('Dónde se usa').click()
    await expect(movements).toBeVisible()
    await expect(explained.getByRole('button')).toHaveText(['Entendido'])
    await explained.getByRole('button', { name: 'Entendido' }).click()
    await expect(account).toBeVisible()

    const category = section(page).getByRole('button', {
      name: 'Eliminar categoría Comida',
      exact: true,
    })
    await section(page).getByRole('button', { name: 'Comida', exact: true }).click()
    await category.click()
    await expect(explained).toHaveAccessibleName('No se puede eliminar «Comida»')
    await explained.getByRole('button', { name: 'Entendido' }).click()
    await expect(category).toBeVisible()
  })

  test('gestiona la categoría que crea un objetivo y dice por qué no se elimina', async ({
    page,
    tracker,
  }) => {
    await tracker.openGoals()
    await tracker.addGoal({ name: 'Viaje a Japón', amount: '3.000' })

    await tracker.openSettings()
    const savings = section(page).locator('[data-category-list="savingCategories"]')
    await savings.getByRole('button', { name: 'Viaje a Japón', exact: true }).click()
    await savings.getByLabel('Nombre de Viaje a Japón').fill('Japón')
    await savings.getByRole('button', { name: 'Guardar' }).click()
    await savings.getByRole('button', { name: 'Japón', exact: true }).click()
    await savings.getByRole('button', { name: 'Eliminar categoría Japón' }).click()

    const explained = page.getByRole('alertdialog', { name: 'No se puede eliminar «Japón»' })
    await explained.getByText('Dónde se usa').click()
    await expect(explained.getByText('Objetivos de ahorro', { exact: true })).toBeVisible()
    await explained.getByRole('button', { name: 'Entendido' }).click()
    await expect(savings.locator('[data-category="Japón"]')).toBeVisible()
  })

  test('crea una regla recurrente, la pausa y la elimina desde su historial', async ({
    page,
    tracker,
  }) => {
    await tracker.openSettings()
    const created = expectSyncCommand(
      page,
      (command) =>
        command.action === 'create' &&
        command.entityType === 'recurringRule' &&
        command.data.name === 'Alquiler',
    )
    await tracker.addRecurringRule({ description: 'Alquiler', amount: 800 })
    await created

    const rule = section(page).locator('[data-settings-rule-id]').filter({ hasText: 'Alquiler' })
    await expect(rule.locator('[data-settings-rule-amount]')).toContainText('800,00')
    // The pause may race the rule's own calendar step; the durable rule write
    // rebuilds and resends it, so what counts is the state after the sync.
    await rule.getByRole('switch', { name: 'Regla Alquiler activa' }).click()
    await expect(rule).toContainText('En pausa')
    await tracker.waitForSync()
    await tracker.reload()
    await tracker.openSettings()
    await expect(rule).toContainText('En pausa')

    await rule.getByRole('button', { name: 'Ver Alquiler' }).click()
    const history = page.getByRole('dialog', { name: 'Historial de la regla' })
    await history.getByRole('button', { name: 'Eliminar regla' }).click()
    const confirm = page.getByRole('alertdialog', { name: '¿Eliminar la regla Alquiler?' })
    await confirm.getByRole('button', { name: 'Cancelar' }).click()
    await expect(history).toBeVisible()
    await history.getByRole('button', { name: 'Eliminar regla' }).click()
    await confirm.getByRole('button', { name: 'Eliminar regla' }).click()
    await expect(history).toBeHidden()
    await expect(rule).toHaveCount(0)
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

  test('cierra sesión desde el bloque de cuenta y llega al login', async ({ page, tracker }) => {
    await tracker.openSettings()
    await tracker.waitForSync()
    await section(page).getByRole('button', { name: 'Cerrar sesión' }).click()
    // Sign-out first flushes what is still waiting to sync.
    await expect(page).toHaveURL(/\/login$/)
  })
})
