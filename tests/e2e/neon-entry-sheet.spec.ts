import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { editScenarioState, readScenarioState, syncTestHeaders } from './seed-sync'
import { breakLocalWrites, expectSyncCommand } from './pages/sync'
import { typeOnKeypad } from './entry-keypad'

/** Alta y revisión de pendientes. */
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Nuevo movimiento' })
const MOBILE = { width: 393, height: 780 }
const DESKTOP = { width: 1280, height: 800 }

const TYPES = [
  { label: 'Gasto', description: 'Hoja gasto' },
  { label: 'Ingreso', description: 'Hoja ingreso' },
  { label: 'Ahorro', description: 'Hoja ahorro' },
  { label: 'Inversión', description: 'Compra 2 VWCE' },
] as const

test.describe('Mini modal de alta', () => {
  test('muestra el atajo y abre el alta desde Dashboard y Movimientos', async ({
    page,
    tracker,
  }) => {
    await page.setViewportSize(DESKTOP)
    await tracker.goto()

    const hint = page.locator('[data-entry-shortcut]')
    await expect(tracker.dashboardEntryButton).toHaveAttribute(
      'aria-keyshortcuts',
      /Control\+Enter/,
    )
    await page.keyboard.down('Meta')
    await expect(hint).toBeVisible()
    // Ctrl silences the screen reader: the hint must not make it speak again.
    await expect(page.locator('[aria-live]').filter({ has: hint })).toHaveCount(0)
    await page.keyboard.up('Meta')
    await expect(hint).toBeHidden()
    await page.keyboard.press('Meta+Enter')

    await expect(tracker.entrySheet).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(tracker.entrySheet).toBeHidden()
    await expect(tracker.dashboardEntryButton).toBeFocused()
    await tracker.openTransactions()
    await page.keyboard.down('Control')
    await expect(hint).toContainText('Ctrl + Intro')
    await page.keyboard.press('Enter')
    await page.keyboard.up('Control')
    await expect(tracker.entrySheet).toBeVisible()
    await expect(hint).toBeHidden()
    await page.keyboard.press('Escape')
    await expect(tracker.transactionsEntryButton).toBeFocused()
  })

  test('si el movimiento no se puede guardar, lo dice y deja lo escrito para volver a intentarlo', async ({
    page,
    tracker,
  }) => {
    await page.setViewportSize(DESKTOP)
    await tracker.goto()
    await tracker.dashboardEntryButton.click()
    await tracker.entryAmount.fill('37,5')
    await tracker.entryNote.fill('e2e-sin-espacio')

    const restore = await breakLocalWrites(page)
    await tracker.entrySaveButton.click()
    const notice = page.locator('#toast')
    // Its text stays after the notice hides, so a slow machine still finds it.
    await expect(notice).toHaveText('No se pudo guardar el movimiento. Inténtalo de nuevo.')
    await expect(tracker.entrySheet).toBeVisible()
    await expect(tracker.entryAmount).toHaveValue('37,5')
    await expect(tracker.entryNote).toHaveValue('e2e-sin-espacio')

    await restore()
    const saved = expectSyncCommand(
      page,
      (command) => command.action === 'create' && command.entityType === 'transaction',
    )
    await tracker.entrySaveButton.click()
    await expect(tracker.entrySheet).toBeHidden()
    await expect(notice).toHaveText('Movimiento guardado.')
    await saved
    await tracker.openTransactions()
    await expect(page.locator('[data-tx-id]').filter({ hasText: 'e2e-sin-espacio' })).toHaveCount(1)
  })

  test('guarda varios tipos seguidos desde «Apuntar» en el móvil y sobrevive a recargar', async ({
    page,
    tracker,
  }) => {
    await page.setViewportSize(MOBILE)
    await tracker.goto()

    await page.locator('[data-fab-apuntar]').click()
    for (const { label, description } of TYPES) {
      await expect(sheet(page)).toBeVisible()
      await tracker.pickEntryType(label)
      if (label === 'Inversión') {
        // It asks for the operation: an amount alone is not an investment (#622).
        const purchase = page.getByRole('dialog', { name: 'Nueva inversión' })
        await purchase.getByLabel('Símbolo').fill('VWCE')
        await purchase.getByLabel('Títulos').fill('2')
        await purchase.getByLabel('Precio', { exact: true }).fill('100')
        const saved = expectSyncCommand(
          page,
          (command) =>
            command.action === 'create' &&
            command.entityType === 'transaction' &&
            command.data.type === 'investment',
        )
        await tracker.entrySaveButton.click()
        await saved
        await expect(sheet(page)).toBeHidden()
      } else {
        await typeOnKeypad(sheet(page), '12,34')
        await expect(sheet(page).getByRole('textbox', { name: 'Importe' })).toHaveValue('12,34')
        await sheet(page).getByLabel('Nota').fill(description)
        await sheet(page).getByRole('button', { name: 'Guardar y añadir otro' }).click()
        await expect(sheet(page)).toBeVisible()
        await expect(sheet(page).getByLabel('Nota')).toHaveValue('')
        await expect(sheet(page).getByRole('textbox', { name: 'Importe' })).toHaveValue('')
      }
    }

    await tracker.reload()
    await tracker.openTransactions()
    for (const { description } of TYPES) {
      await expect(tracker.transactionsSection.getByText(description).first()).toBeVisible()
    }
  })

  test('una compra descuenta el efectivo en Stock Events sin haber abierto Configuración', async ({
    page,
    tracker,
    testUserEmail,
  }) => {
    // Never the real service: both answers come from here.
    await page.route('**/api/integrations/stockevents', (route) =>
      route.fulfill({ json: { configured: true } }),
    )
    await page.route('**/api/stockevents/transactions', (route) =>
      route.fulfill({
        status: 201,
        json: { transaction: { id: 'se-1', watchlistId: 'lista', symbol: 'VWCE' } },
      }),
    )
    const seeded = await page.request.post('/api/sync', {
      headers: await syncTestHeaders(page.request, testUserEmail),
      data: {
        commands: [
          {
            commandId: randomUUID(),
            action: 'settingsUpdate',
            patch: { stockeventsEnabled: true, stockeventsTradesToCash: true },
          },
          {
            commandId: randomUUID(),
            action: 'create',
            entityType: 'stockeventsMapping',
            data: {
              id: randomUUID(),
              stockeventsSymbol: 'VWCE',
              sync: true,
              watchlistId: 'lista',
              hidden: false,
            },
          },
        ],
      },
    })
    expect((await seeded.json()).results).toMatchObject([
      { status: 'applied' },
      { status: 'applied' },
    ])
    await page.setViewportSize(DESKTOP)
    await tracker.reload()

    await tracker.dashboardEntryButton.click()
    await tracker.pickEntryType('Inversión')
    const purchase = page.getByRole('dialog', { name: 'Nueva inversión' })
    await purchase.getByLabel('Símbolo').fill('VWCE')
    await purchase.getByLabel('Títulos').fill('2')
    await purchase.getByLabel('Precio', { exact: true }).fill('100')
    await expect(
      purchase.getByRole('switch', { name: 'Descontar del efectivo en Stock Events' }),
    ).toBeChecked()
    const sent = page.waitForRequest('**/api/stockevents/transactions')
    await tracker.entrySaveButton.click()
    expect((await sent).postDataJSON().transaction).toMatchObject({
      symbol: 'VWCE',
      change: 2,
      toCash: true,
    })
  })

  test('guarda un gasto y su mes contable desde la cabecera del Dashboard', async ({
    page,
    tracker,
  }) => {
    await page.setViewportSize(DESKTOP)
    await tracker.goto()

    await tracker.dashboardEntryButton.click()
    await expect(sheet(page)).toBeVisible()
    await sheet(page).getByRole('textbox', { name: 'Importe' }).fill('7')
    await sheet(page).getByLabel('Nota').fill('Gasto escritorio')
    const typedDate = sheet(page).getByRole('textbox', { name: 'Fecha', exact: true })
    await typedDate.fill('31/02/2026')
    await tracker.entrySaveButton.click()
    await expect(sheet(page).getByRole('alert')).toBeVisible()

    await typedDate.fill('12/07/2026')
    await typedDate.press('Enter')
    const calendar = tracker.entryCalendar
    await tracker.openEntryCalendar()
    await calendar.getByRole('button', { name: '13 de julio de 2026', exact: true }).click()
    await expect(typedDate).toHaveValue('13/07/2026')

    await tracker.selectEntryAccountingMonth('Junio')

    const saved = expectSyncCommand(
      page,
      (command) => command.action === 'create' && command.entityType === 'transaction',
    )
    await tracker.entrySaveButton.click()
    await saved
    await expect(sheet(page)).toBeHidden()

    await tracker.reload()
    const state = await readScenarioState(page)
    expect(state.transactions.find((tx) => tx.description === 'Gasto escritorio')).toMatchObject({
      amount: 7,
      date: '2026-07-13',
      month: 6,
    })
  })

  test('conserva la fecha al guardar y añadir otro gasto', async ({ page, tracker }) => {
    await page.setViewportSize(DESKTOP)
    await page.clock.setFixedTime(new Date('2026-07-10T12:00:00Z'))
    await tracker.goto()
    await tracker.dashboardEntryButton.click()

    const date = tracker.entryDate
    await date.fill('05/07/2026')
    await date.press('Enter')
    await tracker.entryAmount.fill('7')
    await tracker.entryNote.fill('Primer gasto anterior')
    await sheet(page).getByRole('button', { name: 'Guardar y añadir otro' }).click()
    await expect(date).toHaveValue('05/07/2026')

    await tracker.entryAmount.fill('8')
    await tracker.entryNote.fill('Segundo gasto anterior')
    await tracker.entrySaveButton.click()
    await expect(sheet(page)).toBeHidden()
    await tracker.reload()
    const state = await readScenarioState(page)
    for (const description of ['Primer gasto anterior', 'Segundo gasto anterior']) {
      expect(state.transactions.find((tx) => tx.description === description)).toMatchObject({
        date: '2026-07-05',
      })
    }
  })

  test('el importe rechaza letras y admite decimales con miles agrupados', async ({
    page,
    tracker,
  }) => {
    await page.setViewportSize(DESKTOP)
    await tracker.goto()
    await tracker.dashboardSection.getByRole('button', { name: 'Apuntar', exact: true }).click()

    const amount = sheet(page).getByRole('textbox', { name: 'Importe' })
    await amount.pressSequentially('e1.234.567,89')
    await expect(amount).toHaveValue('1.234.567,89')
  })

  test('un importe pegado con su euro se guarda, y un texto que no lo es no toca el campo', async ({
    page,
    context,
    tracker,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.setViewportSize(MOBILE)
    await tracker.goto()
    await page.locator('[data-fab-apuntar]').click()

    const amount = sheet(page).getByRole('textbox', { name: 'Importe' })
    const paste = async (text: string) => {
      await page.evaluate((copied) => navigator.clipboard.writeText(copied), text)
      await amount.press('ControlOrMeta+a')
      await amount.press('ControlOrMeta+v')
    }
    await paste('1.250,50\u00a0€')
    await expect(amount).toHaveValue('1.250,50')
    await paste('Total: 99 €')
    await expect(amount).toHaveValue('1.250,50')
    // A bank statement signs what goes out and may name the currency.
    await paste('−45,30 €')
    await expect(amount).toHaveValue('45,30')
    await paste('EUR 99,10')
    await expect(amount).toHaveValue('99,10')
    await paste('-1.250,50 EUR')
    await expect(amount).toHaveValue('1.250,50')

    await sheet(page).getByLabel('Nota').fill('Importe pegado')
    const saved = expectSyncCommand(
      page,
      (command) => command.action === 'create' && command.entityType === 'transaction',
    )
    await tracker.entrySaveButton.click()
    await saved
    const state = await readScenarioState(page)
    expect(state.transactions.find((tx) => tx.description === 'Importe pegado')).toMatchObject({
      amount: 1250.5,
    })
  })

  test('con un teclado físico en el móvil, los puntos de millar no se toman por decimales', async ({
    page,
    tracker,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await tracker.goto()
    await page.locator('[data-fab-apuntar]').click()

    const amount = sheet(page).getByRole('textbox', { name: 'Importe' })
    await amount.pressSequentially('1234567.89')
    await expect(amount).toHaveValue('1.234.567,89')
    // It shrinks to stay whole, with its currency sign.
    const currency = amount.locator('xpath=preceding-sibling::span')
    await expect.poll(async () => (await currency.boundingBox())!.x).toBeGreaterThanOrEqual(0)

    for (let key = 0; key < 4; key += 1) await amount.press('Backspace')
    await expect(amount).toHaveValue('123.456')
    await amount.press('ArrowLeft')
    await amount.press('Backspace')
    await expect(amount).toHaveValue('12.346')
    await amount.pressSequentially('0')
    await expect(amount).toHaveValue('123.406')
    // Erasing goes past the dot, and what is pasted joins the figure that was there.
    for (let key = 0; key < 3; key += 1) await amount.press('Backspace')
    await expect(amount).toHaveValue('126')
    await amount.press('ControlOrMeta+a')
    await amount.press('ControlOrMeta+c')
    await amount.press('End')
    await amount.press('ControlOrMeta+v')
    await amount.press('ControlOrMeta+v')
    await expect(amount).toHaveValue('126.126.126')
  })

  test('cancelar no guarda nada y la hoja reabre vacía y arriba', async ({ page, tracker }) => {
    await page.setViewportSize(MOBILE)
    await page.clock.setFixedTime(new Date('2026-07-10T12:00:00Z'))
    await tracker.goto()

    await page.locator('[data-fab-apuntar]').click()
    await tracker.pickEntryType('Ingreso')
    await typeOnKeypad(sheet(page), '99')
    await sheet(page).getByLabel('Nota').fill('Cancelado')
    const account = sheet(page).getByRole('button', { name: 'Cuenta', exact: true })
    const previousAccount = await account.innerText()
    await account.click()
    const accounts = sheet(page).getByRole('dialog', { name: 'Cuenta', exact: true })
    await expect(accounts.getByRole('button', { pressed: true })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(accounts).toBeHidden()
    await expect(account).not.toHaveText(previousAccount)
    await expect(account).toBeFocused()

    await tracker.entryPickerTrigger('Categoría').click()
    const categories = tracker.entryPicker('Categoría')
    await expect(categories.getByRole('searchbox', { name: 'Buscar categoría' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(categories).toBeHidden()

    // The date's panel also chooses the accounting month.
    await tracker.openEntryCalendar()
    const date = tracker.entryCalendar
    await date.getByRole('combobox', { name: 'Cuenta en el mes' }).selectOption({ label: 'Abril' })
    await expect(date).toBeVisible()
    await page.keyboard.press('Escape')
    // The calendar is only its icon: the chosen day reads over the figure.
    await expect(sheet(page).getByText('Hoy, 10 de julio · Cuenta en abril')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(sheet(page)).toBeHidden()

    await page.locator('[data-fab-apuntar]').click()
    await expect(sheet(page)).toBeVisible()
    await expect(sheet(page).getByRole('textbox', { name: 'Importe' })).toHaveValue('')
    await expect(sheet(page).getByLabel('Nota')).toHaveValue('')
    await expect(tracker.entryTypeMenu).toHaveText('Gasto')
    const scrollTop = await sheet(page)
      .locator('form')
      .evaluate((form) => form.scrollTop)
    expect(scrollTop).toBe(0)

    await page.keyboard.press('Escape')
    await tracker.reload()
    await tracker.openTransactions()
    await expect(tracker.transactionsSection.getByText('Cancelado')).toHaveCount(0)
  })

  test('el mini modal recibe el foco y Escape lo devuelve', async ({ page, tracker }) => {
    await page.setViewportSize(DESKTOP)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await tracker.goto()
    const opener = tracker.dashboardEntryButton
    await opener.click()
    const amount = sheet(page).getByRole('textbox', { name: 'Importe' })
    await expect(amount).toBeFocused()

    await page.keyboard.press('Shift+Tab')
    const type = sheet(page).getByRole('radio', { name: 'Inversión' })
    await expect(type).toBeFocused()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    const category = tracker.entryPickerTrigger('Categoría')
    await expect(category).toBeFocused()
    await page.keyboard.press('ArrowDown')
    const categories = tracker.entryPicker('Categoría')
    await expect(categories).toBeVisible()
    const options = categories.getByRole('button')
    await expect(options.first()).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(options.nth(1)).toBeFocused()
    const selected = await options.nth(1).innerText()
    await page.keyboard.press('Enter')
    await expect(category).toBeFocused()
    await expect(category).toContainText(selected)

    await page.keyboard.press('ArrowUp')
    await expect(categories).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(categories).toBeHidden()
    await expect(sheet(page)).toBeVisible()
    await expect(category).toBeFocused()

    await page.keyboard.press('Escape')
    await expect(sheet(page)).toBeHidden()
    await expect(opener).toBeFocused()
  })
})

test.describe('Editar y confirmar un pendiente', () => {
  const editSheet = (page: Page) => page.getByRole('dialog', { name: 'Editar y confirmar' })

  async function openPendingEdit(page: Page, description: string): Promise<void> {
    await page.locator('[data-pending-trigger]').click()
    await page
      .getByRole('dialog', { name: 'Por confirmar' })
      .locator('[data-pending-item]')
      .filter({ hasText: description })
      .getByRole('button', { name: /^Revisar/ })
      .click()
    await page
      .getByRole('dialog', { name: description })
      .getByRole('button', { name: 'Editar' })
      .click()
    await expect(editSheet(page)).toBeVisible()
  }

  test('cancelar deja el pendiente como estaba; guardar lo confirma con los datos nuevos', async ({
    page,
    tracker,
  }) => {
    await page.setViewportSize(MOBILE)
    // The recurring engine reads this clock: one monthly due date per rule, 1 July.
    await page.addInitScript(() => {
      ;(window as Window & { __FINANCE_TODAY__?: string }).__FINANCE_TODAY__ = '2026-07-10'
    })
    await editScenarioState(page, (state) => {
      state.instruments.push({
        id: 'e2e-rule-vwce',
        type: 'etf',
        symbol: 'VWCE',
        market: 'XETRA',
        currency: 'EUR',
        provider: 'yahoo',
        active: true,
      })
      state.recurringRules.push({
        id: 'rent-rule',
        type: 'expense',
        accountId: state.accounts[0].id,
        categoryId: state.categories.find((c) => c.kind === 'expense')!.id,
        description: 'Alquiler',
        amount: 900,
        frequency: 'monthly',
        interval: 1,
        startDate: '2026-07-01',
        endDate: null,
        active: true,
        lastExecutionDate: null,
        nextOccurrenceDate: '2026-07-01',
      })
      state.recurringRules.push({
        id: 'vwce-rule',
        type: 'investment',
        accountId: state.accounts[0].id,
        // Required since #622: the investment account the titles land in.
        destinationAccountId: state.accounts.find((account) => account.kind === 'investment')!.id,
        categoryId: state.categories.find(
          (c) => c.kind === 'investment' && c.name === 'Fondos Indexados',
        )!.id,
        description: 'Compra VWCE',
        amount: 100,
        frequency: 'monthly',
        interval: 1,
        startDate: '2026-07-01',
        endDate: null,
        active: true,
        lastExecutionDate: null,
        nextOccurrenceDate: '2026-07-01',
        instrumentId: 'e2e-rule-vwce',
        side: 'buy',
        units: 1,
        unitPrice: 100,
        fee: 0,
      })
    })
    await expect(page.locator('[data-pending-trigger]')).toHaveAccessibleName(
      'Por confirmar, 2 pendientes',
    )

    await openPendingEdit(page, 'Alquiler')
    const amount = editSheet(page).getByRole('textbox', { name: 'Importe' })
    await expect(amount).toHaveValue('900')
    await expect(editSheet(page).getByLabel('Descripción')).toHaveValue('Alquiler')
    await amount.fill('950')
    await editSheet(page).getByRole('button', { name: 'Cancelar' }).click()
    await expect(editSheet(page)).toBeHidden()

    await openPendingEdit(page, 'Alquiler')
    await expect(amount).toHaveValue('900')
    const pendingAfterCancel = (await readScenarioState(page)).pendingMovements.find(
      (item) => item.description === 'Alquiler',
    )
    expect(pendingAfterCancel).toMatchObject({ status: 'pending', amount: 900 })

    const isConfirmation = (command: Parameters<Parameters<typeof expectSyncCommand>[1]>[0]) =>
      command.action === 'update' &&
      command.entityType === 'pendingMovement' &&
      command.patch.status === 'confirmed'
    const confirmed = expectSyncCommand(page, isConfirmation)
    await amount.fill('950')
    await editSheet(page).getByRole('button', { name: 'Guardar y confirmar' }).click()
    await confirmed
    await expect(editSheet(page)).toBeHidden()

    // An investment shows its operation instead of the amount; the total follows it.
    await openPendingEdit(page, 'Compra VWCE')
    await expect(editSheet(page).getByLabel('Instrumento')).toHaveValue('e2e-rule-vwce')
    await editSheet(page).getByLabel('Títulos').fill('2')
    await editSheet(page).getByLabel('Precio por título').fill('105')
    await editSheet(page).getByLabel('Comisiones').fill('1')
    await expect(editSheet(page).locator('[data-pending-total]')).toHaveText('211,00 €')
    const investmentConfirmed = expectSyncCommand(page, isConfirmation)
    await editSheet(page).getByRole('button', { name: 'Guardar y confirmar' }).click()
    await investmentConfirmed
    await expect(editSheet(page)).toBeHidden()

    await tracker.reload()
    await expect(page.locator('[data-pending-trigger]')).toHaveAccessibleName('Por confirmar')
    const state = await readScenarioState(page)
    expect(state.pendingMovements.find((item) => item.description === 'Alquiler')).toMatchObject({
      status: 'confirmed',
      amount: 950,
    })
    expect(state.transactions.filter((tx) => tx.description === 'Alquiler')).toEqual([
      expect.objectContaining({ amount: 950, date: '2026-07-01', type: 'expense' }),
    ])
    expect(state.transactions.filter((tx) => tx.description === 'Compra VWCE')).toEqual([
      expect.objectContaining({
        amount: 211,
        type: 'investment',
        instrumentId: 'e2e-rule-vwce',
        symbol: 'VWCE',
        side: 'buy',
        units: 2,
        unitPrice: 105,
        fee: 1,
      }),
    ])
  })
})
