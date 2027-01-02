import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { StockEventsPage } from './pages/StockEventsPage'
import { connectImports, cryptoBuy } from './provider-imports'
import { FinanceTrackerPage } from './pages/FinanceTrackerPage'
import { breakLocalWrites, expectSyncCommand } from './pages/sync'
import { splitFundInstrument } from './seed-sync'

/**
 * Configuración (#443), desktop. The seed brings its accounts, so the journeys edit those. The clock
 * sits in March 2026, the newest month of the seed: Movimientos opens on the current year.
 */
test.use({ fixedTime: '2026-03-20T12:00:00Z' })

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
      await tracker.openSettings('Preferencias')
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
    await tracker.openSettings('Preferencias')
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
    await tracker.openSettings('Preferencias')
    await expect(currency).toHaveValue('EUR')
  })

  test('Escape en la puesta en marcha con una moneda a medio escribir la cierra sin preguntar', async ({
    page,
    tracker,
  }) => {
    await tracker.openSettings('Preferencias')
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
    await tracker.openSettings('Preferencias')
    const currency = section(page).getByLabel('Moneda')
    await currency.fill('usd')
    // «Atrás» to another apartado asks, with the field still on screen.
    await page.goBack()
    const dialog = page.getByRole('alertdialog', { name: '¿Cambiar a US$?' })
    await dialog.getByRole('button', { name: 'Cancelar' }).click()
    await expect(section(page).getByRole('heading', { name: 'Cuentas', level: 2 })).toBeFocused()

    await tracker.openSettings('Preferencias')
    await currency.fill('usd')
    // Out of Configuración: past the entry of the first apartado.
    await page.evaluate(() => history.go(-2))
    await expect(page.locator('#toast')).toHaveText('No se ha cambiado la moneda.')

    await tracker.openSettings('Preferencias')
    await expect(currency).toHaveValue('EUR')
  })

  test('edita una cuenta en su fila y ve el total al recargar', async ({ page, tracker }) => {
    await tracker.openSettings()
    const row = section(page).locator('[data-account-id]').first()
    const total = section(page).locator('[data-settings-total="cuentas"]')
    const before = await total.innerText()

    const balance = row.getByLabel(/^Saldo de /)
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
    // What was refused waits, with its reason, for the person to come back.
    await tracker.openTransactions()
    await tracker.openSettings()
    await expect(balance).toHaveValue('abc')
    await expect(balance).toHaveAccessibleDescription('El saldo inicial no es un número.')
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
        .getByLabel(/^Saldo de /),
    ).toHaveValue(/^1\.234,50/)
  })

  test('lo rechazado no tapa el nombre que cambió otro dispositivo', async ({
    page,
    tracker,
    context,
  }) => {
    const name = (of: Page) =>
      section(of).locator('[data-account-id]').first().getByLabel('Nombre de la cuenta')
    await tracker.openSettings()
    await name(page).fill('')
    await name(page).press('Tab')
    await expect(name(page)).toHaveAccessibleDescription('Indica un nombre.')
    await tracker.openTransactions()

    const other = await context.newPage()
    const otherTracker = new FinanceTrackerPage(other)
    await otherTracker.goto()
    await otherTracker.openSettings()
    await name(other).fill('Cuenta compartida')
    await name(other).press('Enter')

    await expect(
      page.getByText('Cuenta compartida').filter({ visible: true }).first(),
    ).toBeVisible()
    await tracker.openSettings()
    await expect(name(page)).toHaveValue('Cuenta compartida')
    await expect(name(page)).toHaveAccessibleDescription('')
  })

  test('vincula al activo la compra que está en otro instrumento con su símbolo', async ({
    page,
    tracker,
  }) => {
    await tracker.openSettings('Activos')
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

  test('añade una cuenta y la elimina tras confirmarlo; una categoría que ya existe no se añade', async ({
    page,
    tracker,
  }) => {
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
    await expect(row.getByLabel(/^Saldo de /)).toHaveValue(/^500,00/)

    await row.getByRole('button', { name: 'Eliminar Cuenta Vacaciones' }).click()
    const confirm = page.getByRole('alertdialog', { name: '¿Eliminar Cuenta Vacaciones?' })
    await confirm.getByRole('button', { name: 'Eliminar cuenta' }).click()
    await expect(row).toHaveCount(0)

    await section(page)
      .getByRole('link', { name: /^Categorías/ })
      .click()
    const expenses = section(page).locator('[data-category-list="expenseCategories"]')
    const categories = expenses.locator('[data-category]')
    const count = await categories.count()
    const taken = (await categories.first().getAttribute('data-category'))!
    await section(page).getByRole('button', { name: 'Nueva categoría' }).click()
    const name = section(page).getByLabel('Nueva categoría de gastos')
    await name.fill(` ${taken.toUpperCase()} `)
    await section(page).getByRole('button', { name: 'Añadir', exact: true }).click()
    await expect(name).toHaveAccessibleDescription('Ese elemento ya existe.')
    await expect(categories).toHaveCount(count)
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
    await panel.getByLabel(/^Saldo a 1 de enero de /).fill('500')
    await panel.getByRole('button', { name: 'Añadir' }).click()
    await expect(notice).toHaveText('No se pudo guardar. Inténtalo de nuevo.')
    await expect(panel.getByLabel('Nombre')).toHaveValue('Cuenta Vacaciones')
    await expect(panel.getByLabel(/^Saldo a 1 de enero de /)).toHaveValue('500')

    await restore()
    await panel.getByRole('button', { name: 'Añadir' }).click()
    await expect(panel).toBeHidden()
    await expect(notice).toHaveText('Elemento agregado.')
    const remove = section(page).getByRole('button', { name: 'Eliminar Cuenta Vacaciones' })
    await expect(remove).toHaveCount(1)

    await breakLocalWrites(page)
    const balance = section(page).getByLabel(/^Saldo de Cuenta Vacaciones a 1 de enero de /)
    await balance.fill('750')
    await balance.press('Enter')
    await expect(balance).toHaveAccessibleDescription('No se ha guardado.')
    await expect(balance).toHaveValue('750')

    await tracker.openSettings('Activos')
    const ticker = section(page).locator('[data-asset-quote]').first()
    await ticker.fill('OTRO.DE')
    await ticker.press('Enter')
    await expect(ticker).toHaveAccessibleDescription('No se ha guardado.')
    await expect(ticker).toHaveValue('OTRO.DE')

    await tracker.openSettings('Cuentas')
    await expect(balance).toHaveValue('750')
    await remove.click()
    const confirm = page.getByRole('alertdialog', { name: '¿Eliminar Cuenta Vacaciones?' })
    await confirm.getByRole('button', { name: 'Eliminar cuenta' }).click()
    await expect(notice).toHaveText('No se pudo eliminar. Inténtalo de nuevo.')
    await expect(remove).toHaveCount(1)
  })

  test('sin poder abrir el almacenamiento lo dice en español y «Reintentar» enseña los datos sin recargar', async ({
    page,
    tracker,
  }) => {
    await page.addInitScript(() => {
      const { open } = IDBFactory.prototype
      IDBFactory.prototype.open = () => {
        throw new DOMException('The operation is insecure.', 'SecurityError')
      }
      Object.assign(window, { restoreStorage: () => (IDBFactory.prototype.open = open) })
    })
    await page.goto('/configuracion')
    const failure = tracker.loadError('No se han podido cargar tus datos.')
    await expect(failure).toBeVisible()
    await expect(section(page)).toHaveCount(0)
    await expect(tracker.toast).toHaveText(/^No se pudo abrir/)

    await page.evaluate(() => {
      ;(window as unknown as { restoreStorage: () => void }).restoreStorage()
    })
    await failure.getByRole('button', { name: 'Reintentar' }).click()
    await expect(section(page).locator('[data-account-id]').first()).toBeVisible()
    await expect(failure).toHaveCount(0)
  })

  test('sin conexión, «Cerrar sesión» avisa sin ofrecer descartar lo que falta por enviar', async ({
    page,
    context,
    tracker,
  }) => {
    // The section's code has to be down before the network goes.
    await tracker.openEntrySheet()
    await context.setOffline(true)
    await tracker.entryAmount.fill('12,5')
    await tracker.entrySaveButton.click()
    await expect(tracker.syncStatus).toContainText('(1 pendiente)')

    const questions: string[] = []
    page.on('dialog', (dialog) => {
      questions.push(dialog.message())
      void dialog.accept()
    })
    await page.getByRole('button', { name: 'Abrir menú de usuario' }).click()
    await page.getByRole('button', { name: /^Cerrar sesión/ }).click()
    await expect(tracker.toast).toHaveText('No se puede cerrar sesión sin conexión.')
    expect(questions).toEqual([])
    await expect(tracker.syncStatus).toContainText('(1 pendiente)')
  })

  test('crea una regla recurrente, la pausa, la edita y la elimina', async ({ page, tracker }) => {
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

    await rule.getByRole('button', { name: 'Editar Alquiler' }).click()
    const panel = page.getByRole('dialog', { name: 'Alquiler', exact: true })
    await panel.getByLabel('Importe').fill('850')
    await panel.getByRole('button', { name: 'Guardar' }).click()
    await expect(panel).toBeHidden()
    await expect(rule.locator('[data-settings-rule-amount]')).toContainText('850,00')
    await tracker.waitForSync()
    await tracker.reload()
    await expect(rule.locator('[data-settings-rule-amount]')).toContainText('850,00')

    await rule.getByRole('button', { name: 'Editar Alquiler' }).click()
    await panel.getByRole('button', { name: 'Eliminar regla' }).click()
    const confirm = page.getByRole('alertdialog', { name: '¿Eliminar la regla Alquiler?' })
    await confirm.getByRole('button', { name: 'Cancelar' }).click()
    await expect(panel).toBeVisible()
    await panel.getByRole('button', { name: 'Eliminar regla' }).click()
    await confirm.getByRole('button', { name: 'Eliminar regla' }).click()
    await expect(panel).toBeHidden()
    await expect(rule).toHaveCount(0)
  })

  test('crea un plan de compra por importe, lo pausa y lo elimina', async ({ page, tracker }) => {
    await tracker.openSettings('Recurrentes')
    await section(page).getByRole('button', { name: 'Añadir regla' }).click()
    const form = page.getByRole('dialog', { name: 'Nueva regla' })
    await form.getByRole('button', { name: 'Inversión' }).click()
    await form.getByLabel('Descripción').fill('Plan mensual')
    await form.getByLabel('Qué compras').selectOption({ label: 'FNDX · XETRA' })
    await form.getByLabel('Importe').fill('55')
    const created = expectSyncCommand(
      page,
      (command) =>
        command.action === 'create' &&
        command.entityType === 'recurringRule' &&
        command.data.side === 'buy' &&
        command.data.amount === 55 &&
        command.data.units === null,
    )
    await form.getByRole('button', { name: 'Crear regla' }).click()
    await expect(form).toBeHidden()
    await created

    const plan = section(page).locator('[data-settings-investment-rule]')
    await expect(plan).toContainText('Plan mensual')
    await plan.getByRole('switch', { name: 'Regla Plan mensual activa' }).click()
    await expect(plan).toContainText('En pausa')
    await tracker.waitForSync()
    await tracker.reload()
    await expect(plan).toContainText('En pausa')

    await plan.getByRole('button', { name: 'Editar Plan mensual' }).click()
    const panel = page.getByRole('dialog', { name: 'Plan mensual' })
    await panel.getByRole('button', { name: 'Eliminar regla' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Eliminar regla' }).click()
    await expect(plan).toHaveCount(0)
  })

  test('enseña un bloque cada vez y no pierde lo que está a medio escribir', async ({
    page,
    tracker,
  }) => {
    const heading = (name: string) => section(page).getByRole('heading', { name, level: 2 })
    const field = section(page).getByLabel(/^Saldo de /)
    await tracker.openSettings()
    await expect(heading('Cuentas')).toBeVisible()
    await expect(heading('Categorías')).toBeHidden()
    await field.nth(0).fill('abc')
    await field.nth(1).fill('750')

    // The field left halfway is saved; what cannot be saved waits as typed.
    const saved = expectSyncCommand(
      page,
      (command) =>
        command.action === 'update' &&
        command.entityType === 'account' &&
        command.patch.openingBalance === 750,
    )
    await tracker.openSettings('Categorías')
    await saved
    await expect(heading('Categorías')).toBeFocused()
    await expect(heading('Cuentas')).toBeHidden()
    await expect(tracker.settingsIndexLink('Categorías')).toHaveAttribute('aria-current')
    await expect(tracker.settingsIndexLink('Cuentas')).not.toHaveAttribute('aria-current')

    await page.getByRole('link', { name: 'Saltar al contenido' }).press('Enter')
    await expect(page).toHaveURL(/#app-main$/)
    await expect(heading('Categorías')).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(/#categorias$/)

    await page.goBack()
    await expect(heading('Cuentas')).toBeFocused()
    await expect(field.nth(0)).toHaveValue('abc')
    await expect(field.nth(0)).toHaveAccessibleDescription('El saldo inicial no es un número.')
    await expect(field.nth(1)).toHaveValue(/^750,00/)

    // «Adelante» with the field still focused leaves it like a click does.
    const again = expectSyncCommand(
      page,
      (command) =>
        command.action === 'update' &&
        command.entityType === 'account' &&
        command.patch.openingBalance === 800,
    )
    await field.nth(1).fill('800')
    await page.goForward()
    await again
    await expect(heading('Categorías')).toBeFocused()

    await tracker.reload()
    await expect(heading('Categorías')).toBeVisible()
    await expect(heading('Cuentas')).toBeHidden()
  })

  test('«Atrás» con una hoja abierta la conserva y cambia de bloque al cerrarla', async ({
    page,
    tracker,
  }) => {
    await tracker.openSettings('Activos')
    await tracker.openSettings('Cuentas')
    await section(page).getByRole('button', { name: 'Añadir cuenta' }).click()
    const panel = page.getByRole('dialog', { name: 'Nueva cuenta' })
    await panel.getByLabel('Nombre').fill('Cuenta Vacaciones')
    await page.goBack()
    await expect(page).toHaveURL(/#activos$/)
    await expect(panel.getByLabel('Nombre')).toHaveValue('Cuenta Vacaciones')
    await panel.getByRole('button', { name: 'Cancelar' }).click()
    await expect(section(page).getByRole('heading', { name: 'Activos', level: 2 })).toBeFocused()
  })

  test.describe('Stock Events', () => {
    const TICKER = 'Ticker en Stock Events'

    test('la clave se reconoce por su final, se cambia sin poder vaciarla y se quita tras confirmarlo', async ({
      page,
      tracker,
    }) => {
      const stockEvents = new StockEventsPage(page)
      await stockEvents.simulate()
      await tracker.openSettings('Conexiones')
      await stockEvents.openFromCard()
      await stockEvents.connect('se_live_inventada0000111122223f9a')
      await expect(stockEvents.title).toBeFocused()
      const masked = (end: string) => stockEvents.root.getByText(`se_live_••••${end}`)
      await expect(masked('3f9a')).toBeVisible()
      await expect(
        stockEvents.root.getByRole('switch', { name: 'Enviar compras y ventas' }),
      ).toBeChecked()

      await tracker.reload()
      await stockEvents.root.getByRole('button', { name: 'Cambiar' }).click()
      await expect(stockEvents.keyField).toBeFocused()
      await stockEvents.keyField.press('Enter')
      await expect(stockEvents.root.getByText('Pega la clave de Stock Events.')).toBeVisible()
      await stockEvents.keyField.fill('se_live_inventada00001111222277b0')
      await stockEvents.keyField.press('Enter')
      await expect(masked('77b0')).toBeVisible()

      const remove = stockEvents.root.getByRole('button', { name: 'Quitar' })
      const question = page.getByRole('alertdialog', { name: '¿Quitar la clave?' })
      await remove.click()
      await question.getByRole('button', { name: 'Cancelar' }).click()
      await expect(masked('77b0')).toBeVisible()
      await remove.click()
      await question.getByRole('button', { name: 'Quitar' }).click()
      await expect(stockEvents.root.getByRole('button', { name: 'Conectar' })).toBeVisible()
      await expect(stockEvents.title).toBeFocused()
      await tracker.reload()
      await expect(stockEvents.root.getByRole('button', { name: 'Conectar' })).toBeVisible()
    })

    test('un activo se envía a la lista y con el ticker elegidos, también al recargar', async ({
      page,
      tracker,
    }) => {
      const stockEvents = new StockEventsPage(page)
      await stockEvents.simulate(['FNDX.XETRA', 'FNDX.MI'])
      await tracker.openSettings('Conexiones')
      await stockEvents.openFromCard()
      await stockEvents.connect()
      const row = stockEvents.asset('FNDX')
      await expect(row).toContainText('No se envía')

      const editor = await stockEvents.openAsset('FNDX')
      await expect(editor.getByRole('button', { name: 'No se envía' })).toBeFocused()
      await editor.getByRole('button', { name: 'Seguimiento' }).click()
      await expect(row).toContainText('FNDX.XETRA')
      await editor.getByLabel(TICKER).fill('fndx.mi')
      // Leaving by pressing elsewhere also keeps what was typed.
      await stockEvents.status.click()
      await expect(editor).toBeHidden()
      await expect(row).toContainText('FNDX.MI')
      await expect(stockEvents.status).toContainText('1 activo')

      await tracker.waitForSync()
      await tracker.reload()
      await expect(row).toContainText('Seguimiento')
      await expect(row).toContainText('FNDX.MI')
    })

    test('un ticker que Stock Events no reconoce no se guarda y ofrece el propuesto', async ({
      page,
      tracker,
    }) => {
      const stockEvents = new StockEventsPage(page)
      await stockEvents.simulate(['FNDX.XETRA', 'FNDX.MI'])
      await tracker.openSettings('Conexiones')
      await stockEvents.openFromCard()
      await stockEvents.connect()
      const row = stockEvents.asset('FNDX')
      const editor = await stockEvents.openAsset('FNDX')
      await editor.getByRole('button', { name: 'Cartera' }).click()
      await expect(row).toContainText('FNDX.XETRA')

      const ticker = editor.getByLabel(TICKER)
      await ticker.fill('OTRO')
      await ticker.press('Enter')
      await expect(editor.getByText('Stock Events no reconoce el ticker OTRO.')).toBeVisible()
      await expect(ticker).toHaveValue('OTRO')
      await expect(row).toContainText('FNDX.XETRA')
      await editor.getByRole('button', { name: 'Usar FNDX.XETRA' }).click()
      await expect(ticker).toHaveValue('FNDX.XETRA')
      await expect(editor.getByText('Stock Events no reconoce')).toBeHidden()

      // Escape drops what was being typed, and gives the focus back to the row.
      await ticker.fill('FNDX.MI')
      await ticker.press('Escape')
      await expect(row).toBeFocused()
      await tracker.waitForSync()
      await tracker.reload()
      await expect(row).toContainText('FNDX.XETRA')
    })

    test('si Stock Events no responde, lo que se envía no sale como «No se envía» y se puede reintentar', async ({
      page,
      tracker,
    }) => {
      const stockEvents = new StockEventsPage(page)
      await stockEvents.simulate(['FNDX.XETRA'])
      await tracker.openSettings('Conexiones')
      await stockEvents.openFromCard()
      await stockEvents.connect()
      const row = stockEvents.asset('FNDX')
      await (await stockEvents.openAsset('FNDX')).getByRole('button', { name: 'Cartera' }).click()
      await expect(row).toContainText('Cartera')
      await tracker.waitForSync()

      stockEvents.up = false
      await tracker.reload()
      await expect(stockEvents.status).toContainText('Stock Events no responde.')
      await expect(row).toContainText('Se envía')
      await expect(row).not.toContainText('No se envía')

      stockEvents.up = true
      await stockEvents.status.getByRole('button', { name: 'Reintentar' }).click()
      await expect(row).toContainText('Cartera')
      await expect(stockEvents.status).toContainText('Conectado.')
    })

    test('lo que el servidor importa se envía solo con su interruptor, y lo que no llega se reintenta', async ({
      page,
      context,
      tracker,
      testUserEmail,
    }) => {
      const identity = { 'X-Test-User-Email': testUserEmail }
      const importTrades = await connectImports(context.request, testUserEmail)
      await importTrades([cryptoBuy('historial', '2020-01-01T00:00:00.000Z')])

      const stockEvents = new StockEventsPage(page)
      await stockEvents.simulate(['BTC.CRYPTO'])
      await tracker.reload()
      await tracker.openSettings('Conexiones')
      await stockEvents.openFromCard()
      await stockEvents.connect()
      await (await stockEvents.openAsset('BTC')).getByRole('button', { name: 'Cartera' }).click()
      await expect(stockEvents.asset('BTC')).toContainText('Cartera')
      await expect(stockEvents.importedTrades).not.toBeChecked()
      await stockEvents.importedTrades.click()
      await tracker.waitForSync()

      // Stock Events is down for the server while it imports.
      await importTrades([cryptoBuy('nueva', new Date().toISOString())])
      await expect
        .poll(async () => (await context.request.get('/api/stockevents/deliveries')).json())
        .toEqual({ undelivered: 1 })
      await tracker.reload()
      await expect(stockEvents.importedTrades).toBeChecked()
      await expect(stockEvents.status).toContainText('1 compra o venta no ha llegado')

      await page.setExtraHTTPHeaders({ ...identity, 'X-Test-Stock-Events-Status': '201' })
      await stockEvents.status.getByRole('button', { name: 'Reintentar' }).click()
      await expect(stockEvents.status).toContainText('Conectado.')
      await expect(stockEvents.title).toBeFocused()
    })
  })

  test('«Nueva categoría» la crea en el grupo elegido', async ({ page, tracker }) => {
    // The link other sections use: straight to the apartado.
    await tracker.openDashboard()
    await page.goto('/configuracion#categorias')
    await expect(section(page).getByRole('heading', { name: 'Categorías', level: 2 })).toBeVisible()
    await expect(section(page).getByRole('textbox')).toHaveCount(0)
    await section(page).getByRole('button', { name: 'Nueva categoría' }).click()
    await expect(section(page).getByLabel('Nueva categoría de gastos')).toBeFocused()
    await page.keyboard.type('Boda')
    await section(page).getByRole('radio', { name: 'Ahorro' }).click()
    const created = expectSyncCommand(
      page,
      (command) =>
        command.action === 'create' &&
        command.entityType === 'category' &&
        command.data.name === 'Boda' &&
        command.data.kind === 'saving',
    )
    await section(page).getByRole('button', { name: 'Añadir', exact: true }).click()
    await created
    await expect(
      section(page).getByRole('list', { name: 'Categorías de ahorro' }).getByText('Boda'),
    ).toBeVisible()
  })
})
