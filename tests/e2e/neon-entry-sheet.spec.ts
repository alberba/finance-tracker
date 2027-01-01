import type { Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { connectStockEvents, editScenarioState, readScenarioState } from './seed-sync'
import { breakLocalWrites, expectSyncCommand } from './pages/sync'
import { typeOnKeypad } from './entry-keypad'
import { expectNotCut, fillFigure, useLargeText } from './pages/controls'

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
        await fillFigure(purchase, 'Títulos', '2')
        await fillFigure(purchase, 'Precio', '100')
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

  test('«Atrás» en el móvil con un importe a medias no lo pierde, ni repetido', async ({
    page,
    tracker,
  }) => {
    await page.setViewportSize(MOBILE)
    await tracker.goto()
    await page.locator('[data-fab-apuntar]').click()
    await typeOnKeypad(sheet(page), '12,34')
    const amount = sheet(page).getByRole('textbox', { name: 'Importe' })
    const question = page.getByRole('alertdialog', { name: '¿Descartar lo escrito?' })

    // Chrome on Android handles «Back» as Escape. Repeated without touching the page, the fifth is
    // one it does not let the app stop: it closes the sheet, which comes back.
    for (const asks of [true, false, true, false, true]) {
      await page.keyboard.press('Escape')
      await expect(question).toBeVisible({ visible: asks })
    }
    await question.getByRole('button', { name: 'Seguir escribiendo' }).click()
    await expect(sheet(page)).toBeVisible()
    await expect(amount).toHaveValue('12,34')

    // An open menu goes first, on its own.
    await sheet(page).getByRole('button', { name: 'Gasto', exact: true }).click()
    await expect(page.getByRole('menu', { name: 'Tipo de movimiento' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu', { name: 'Tipo de movimiento' })).toBeHidden()
    await expect(question).toBeHidden()

    await page.keyboard.press('Escape')
    await question.getByRole('button', { name: 'Descartar' }).click()
    await expect(sheet(page)).toBeHidden()

    // Another type, or an amount taken back, is nothing to lose.
    await page.locator('[data-fab-apuntar]').click()
    await sheet(page).getByRole('button', { name: 'Gasto', exact: true }).click()
    await page.getByRole('menuitemradio', { name: 'Ingreso' }).click()
    await typeOnKeypad(sheet(page), '1')
    await sheet(page).getByRole('button', { name: 'Borrar', exact: true }).click()
    await page.keyboard.press('Escape')
    await expect(sheet(page)).toBeHidden()
  })

  test('una compra descuenta el efectivo en Stock Events sin haber abierto Configuración', async ({
    page,
    tracker,
    testUserEmail,
  }) => {
    await connectStockEvents(page, testUserEmail)
    await page.route('**/api/stockevents/transactions', (route) =>
      route.fulfill({
        status: 201,
        json: { transaction: { id: 'se-1', watchlistId: 'lista', symbol: 'VWCE' } },
      }),
    )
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
      symbol: 'VWCE.XETRA',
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

  test('el selector de categoría se abre listo para escribir e Intro elige la primera coincidencia', async ({
    page,
    tracker,
  }) => {
    await page.setViewportSize(DESKTOP)
    await tracker.goto()
    await tracker.dashboardEntryButton.click()
    await tracker.entryAmount.fill('7')

    const trigger = tracker.entryPickerTrigger('Categoría')
    const picker = tracker.entryPicker('Categoría')
    const search = picker.getByRole('searchbox', { name: 'Buscar categoría' })
    await trigger.click()
    await expect(search).toBeFocused()

    // Nothing written, or nothing found: Intro neither picks nor saves.
    await page.keyboard.press('Enter')
    await expect(picker).toBeVisible()
    await page.keyboard.type('zzzz')
    await expect(picker.getByRole('status')).toHaveText('No hay categorías que coincidan.')
    await page.keyboard.press('Enter')
    await expect(picker).toBeVisible()

    await search.clear()
    await page.keyboard.type('om')
    await expect(picker.getByRole('button', { name: /^Com/ })).toHaveText(['Comer fuera', 'Comida'])
    await page.keyboard.press('Enter')
    await expect(picker).toBeHidden()
    await expect(trigger).toHaveAccessibleDescription('Comer fuera')
    await expect(trigger).toBeFocused()
    await expect(tracker.entrySheet).toBeVisible()

    // From the keyboard too, and Escape closes only the picker.
    await page.keyboard.press('ArrowDown')
    await expect(search).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(picker).toBeHidden()
    await expect(trigger).toBeFocused()
    await expect(tracker.entrySheet).toBeVisible()
  })

  test('un importe largo se encoge hasta caber entero en el móvil, con su moneda', async ({
    page,
    tracker,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await tracker.goto()
    await page.locator('[data-fab-apuntar]').click()

    const amount = sheet(page).getByRole('textbox', { name: 'Importe' })
    await amount.pressSequentially('1234567.89')
    await expect(amount).toHaveValue('1.234.567,89')
    const currency = amount.locator('xpath=preceding-sibling::span')
    await expect.poll(async () => (await currency.boundingBox())!.x).toBeGreaterThanOrEqual(0)
    // Nothing is left out, so its start does not fade.
    await expect(amount.locator('xpath=..')).toHaveCSS('mask-image', 'none')
  })

  test('con la letra al doble, el teclado no tapa la cuenta ni la categoría, que se leen enteras', async ({
    page,
    tracker,
  }) => {
    await tracker.goto()
    await useLargeText(page)
    await page.setViewportSize({ width: 390, height: 780 })
    await page.locator('[data-fab-apuntar]').click()

    const pad = sheet(page).getByRole('group', { name: 'Operaciones' })
    for (const name of ['Cuenta', 'Categoría']) {
      const field = sheet(page).getByRole('button', { name, exact: true })
      await expect
        .poll(async () => {
          const { y, height } = (await field.boundingBox())!
          return (await pad.boundingBox())!.y - (y + height)
        })
        .toBeGreaterThanOrEqual(0)
      await expectNotCut(field.locator('[id$="-value"]'))
    }
  })

  test('en una ventana baja, el campo con el foco no queda bajo el teclado ni bajo «Guardar»', async ({
    page,
    tracker,
  }) => {
    await tracker.goto()
    await page.setViewportSize({ width: 390, height: 560 })
    await page.locator('[data-fab-apuntar]').click()

    const note = sheet(page).getByLabel('Nota')
    const roomUnder = async (fixed: Locator) => {
      const { y, height } = (await note.boundingBox())!
      return (await fixed.boundingBox())!.y - (y + height)
    }
    await note.focus()
    await expect
      .poll(() => roomUnder(sheet(page).getByRole('group', { name: 'Operaciones' })))
      .toBeGreaterThanOrEqual(0)

    // The system keyboard opens: there is no room for both, and only the save buttons stay.
    await page.setViewportSize({ width: 390, height: 420 })
    await expect
      .poll(() => roomUnder(sheet(page).getByRole('button', { name: 'Guardar gasto' })))
      .toBeGreaterThanOrEqual(0)
    await expect(note).toBeInViewport({ ratio: 1 })
  })

  test('en una ventana baja, el importe se ve mientras se teclea, también al volver de la nota', async ({
    page,
    tracker,
  }) => {
    await tracker.goto()
    await page.setViewportSize({ width: 390, height: 480 })
    await page.locator('[data-fab-apuntar]').click()

    const amount = sheet(page).getByRole('textbox', { name: 'Importe' })
    const pad = sheet(page).getByRole('group', { name: 'Operaciones' })
    const amountIsAbovePad = () =>
      expect
        .poll(async () => {
          const { y, height } = (await amount.boundingBox())!
          return (await pad.boundingBox())!.y - (y + height)
        })
        .toBeGreaterThanOrEqual(0)
    await expect(sheet(page).getByRole('button', { name: 'Coma decimal' })).toBeInViewport()
    await amountIsAbovePad()

    await sheet(page).getByLabel('Nota').fill('Pan')
    await typeOnKeypad(sheet(page), '7')
    await expect(amount).toBeInViewport({ ratio: 1 })
    await amountIsAbovePad()
    await expect(sheet(page).getByLabel('Nota')).toHaveValue('Pan')
  })
})

test.describe('Atajo de nuevo movimiento', () => {
  test.use({ fixedTime: '2026-03-20T12:00:00Z' })
  const SHORTCUT = 'ControlOrMeta+Enter'

  test('abre el alta en todas las pantallas y devuelve el foco', async ({ page, tracker }) => {
    await page.setViewportSize(DESKTOP)
    await tracker.goto()

    // Its own button takes the focus back; without one, whatever had it.
    const screens = [
      { section: 'dashboard', returnsTo: tracker.dashboardEntryButton },
      { section: 'transactions', returnsTo: tracker.transactionsEntryButton },
      { section: 'investment', returnsTo: tracker.investmentEntryButton },
      { section: 'budget', returnsTo: tracker.navItem('budget') },
      { section: 'wealth', returnsTo: tracker.navItem('wealth') },
      { section: 'goals', returnsTo: tracker.navItem('goals') },
      { section: 'settings', returnsTo: tracker.navItem('settings') },
      { section: 'data', returnsTo: tracker.navItem('data') },
    ] as const
    for (const { section, returnsTo } of screens) {
      await test.step(section, async () => {
        await tracker.open(section)
        await page.keyboard.down('ControlOrMeta')
        await expect(tracker.entryShortcutNotice).toBeVisible()
        await page.keyboard.press('Enter')
        await page.keyboard.up('ControlOrMeta')
        await expect(tracker.entrySheet).toBeVisible()
        await expect(tracker.entryShortcutNotice).toBeHidden()
        await page.keyboard.press('Escape')
        await expect(tracker.entrySheet).toBeHidden()
        await expect(returnsTo).toBeFocused()
      })
    }
  })

  test('en «Mis reportes» abre un movimiento, también al llegar desde Inversión', async ({
    page,
    tracker,
  }) => {
    await page.setViewportSize(DESKTOP)
    await tracker.goto()
    await tracker.openInvestment()
    await tracker.openGlobalReportDialog()
    await tracker.issueReportDialog.getByRole('link', { name: /reportes/i }).click()
    await expect(tracker.issueReportDialog).toBeHidden()
    await expect(
      tracker.reportsPage.getByRole('heading', { name: 'Mis reportes', exact: true }),
    ).toBeVisible()
    await page.keyboard.press(SHORTCUT)
    await expect(sheet(page)).toBeVisible()
  })

  test('con el foco en la gráfica de Patrimonio abre el alta', async ({ page, tracker }) => {
    await page.setViewportSize(DESKTOP)
    await tracker.goto()
    await tracker.openWealth()
    const chart = tracker.wealthSection.getByRole('slider')
    await chart.focus()
    await page.keyboard.press(SHORTCUT)
    await expect(tracker.entrySheet).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(chart).toBeFocused()
  })
})

test.describe('Nómina cobrada a final de año', () => {
  test.use({ fixedTime: '2026-12-28T12:00:00Z' })

  test('la que se apunta en «Enero 2027» cuenta allí y no en diciembre', async ({
    page,
    tracker,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const entered = (amount: string) =>
      tracker.dashboardSection
        .locator('[data-dashboard-month]')
        .getByText(`de los ${amount} que han entrado`)
    const budgetedIncome = async () => {
      await tracker.openBudget()
      await tracker.budgetSection.getByRole('button', { name: 'Ver el año' }).click()
      await tracker.budgetSection.getByRole('tab', { name: 'Ingresos' }).click()
      return tracker.budgetSection
        .getByRole('row')
        .filter({ has: page.getByRole('rowheader', { name: 'Nómina' }) })
        .getByRole('cell')
    }

    await tracker.openEntrySheet()
    await tracker.pickEntryType('Ingreso')
    await tracker.entryAmount.fill('1234')
    await tracker.entryNote.fill('Nómina de enero')
    const category = tracker.entryPickerTrigger('Categoría')
    await category.click()
    await tracker
      .entryPicker('Categoría')
      .getByRole('button', { name: 'Nómina', exact: true })
      .last()
      .click()
    await tracker.selectEntryAccountingMonth('Enero 2027')
    // The options change places with the date: the chosen month stays chosen.
    const month = tracker.entrySheet.getByRole('combobox', { name: 'Cuenta en el mes' })
    for (const [date, chosen] of [
      ['10/06/2026', 'Enero'],
      ['28/12/2026', 'Enero 2027'],
    ]) {
      await tracker.entryDate.fill(date)
      await tracker.entryDate.press('Enter')
      await expect(month.locator('option:checked')).toHaveText(chosen)
    }
    const saved = expectSyncCommand(
      page,
      (command) => command.action === 'create' && command.entityType === 'transaction',
    )
    await tracker.entrySaveButton.click()
    await saved

    await tracker.reload()
    await tracker.openDashboard()
    await expect(entered('0,00 €')).toBeVisible()
    await expect((await budgetedIncome()).nth(11)).not.toContainText('1.234')
    await tracker.openTransactions()
    const months = tracker.transactionsSection
    await expect(months.getByRole('region', { name: 'Diciembre 2026' })).toHaveCount(0)
    await months.getByRole('button', { name: 'Mes siguiente' }).click()
    await expect(
      months.getByRole('region', { name: 'Enero 2027' }).getByText('Nómina de enero'),
    ).toBeVisible()

    await page.clock.setFixedTime(new Date('2027-01-05T12:00:00Z'))
    await tracker.reload()
    await tracker.openDashboard()
    await expect(entered('1.234,00 €')).toBeVisible()
    await expect((await budgetedIncome()).first()).toContainText('1.234')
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
