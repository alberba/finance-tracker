import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { expectItemsFit, expectNotCut, expectOnScreen, useLargeText } from './pages/controls'
import { StockEventsPage } from './pages/StockEventsPage'
import { expectSyncCommand } from './pages/sync'
import { editScenarioState, splitFundInstrument } from './seed-sync'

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
  await edit.getByLabel(/^Saldo a 1 de enero de /).fill('1.234,5')
  await edit.getByRole('button', { name: 'Guardar' }).click()
  await expect(edit).toBeHidden()
  await updated
  await expect(first.locator('[data-settings-row-amount]')).toContainText('1.234,50')
  await expect(total).not.toHaveText(before)

  await section(page).getByRole('button', { name: 'Nueva cuenta' }).click()
  const fresh = page.getByRole('dialog', { name: 'Nueva cuenta' })
  await fresh.getByLabel('Nombre').fill('Cuenta Vacaciones')
  await fresh.getByLabel(/^Saldo a 1 de enero de /).fill('500')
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
  // A reload stays in the apartado of the address.
  await section(page).getByRole('button', { name: 'Ajustes' }).click()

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

test('un enlace abre su apartado, y «Atrás» y «Ajustes» deshacen el camino sin perder lo escrito', async ({
  page,
  tracker,
}) => {
  await editScenarioState(page, (state) => {
    state.categories = state.categories.filter(({ kind }) => kind !== 'saving')
    for (const tx of state.transactions) if (tx.type === 'saving') tx.categoryId = null
  })
  const title = (name: string) => section(page).getByRole('heading', { name, level: 1 })
  await tracker.openBudget()
  await page.getByRole('button', { name: 'Ver el año' }).click()
  await page.getByRole('button', { name: 'Ahorro', exact: true }).click()
  await page.getByRole('button', { name: 'Editar categorías' }).click()
  await expect(title('Categorías')).toBeFocused()
  await page.goBack()
  await expect(tracker.section('budget')).toBeVisible()

  await page.goto('/configuracion#conexiones')
  await expect(title('Conexiones')).toBeVisible()
  await section(page).getByRole('button', { name: 'Ajustes' }).click()
  await expect(title('Configuración')).toBeFocused()
  await openPart(page, 'Cuentas')
  await page.goBack()
  await expect(title('Configuración')).toBeFocused()
  await openPart(page, 'Cuentas')
  // The second tap of a double one does not leave Configuración.
  await section(page).getByRole('button', { name: 'Ajustes' }).dblclick()
  await expect(title('Configuración')).toBeFocused()

  await tracker.openTransactions()
  await tracker.openSettings()
  await expect(title('Configuración')).toBeVisible()

  // What is being written waits for the person to come back, until it is cancelled.
  await openPart(page, 'Categorías')
  const row = section(page).getByRole('button', { name: 'Ocio', exact: true })
  const rename = section(page).getByLabel('Nombre de Ocio')
  await row.click()
  await rename.fill('Ocio y viajes')
  const fresh = section(page).getByLabel('Nueva categoría de gastos')
  await fresh.fill('Mascotas')
  await section(page).getByRole('button', { name: 'Ajustes' }).click()

  await openPart(page, 'Cuentas')
  const add = section(page).getByRole('button', { name: 'Nueva cuenta' })
  const name = page.getByRole('dialog', { name: 'Nueva cuenta' }).getByLabel('Nombre')
  await add.click()
  await name.fill('Cuenta Vacaciones')
  // The first «Atrás» waits for the sheet; the second leaves Configuración.
  await page.goBack()
  await expect(name).toBeVisible()
  await page.goBack()
  await expect(section(page)).toHaveCount(0)

  await tracker.openSettings()
  await openPart(page, 'Categorías')
  await expect(rename).toHaveValue('Ocio y viajes')
  await expect(fresh).toHaveValue('Mascotas')
  await section(page).getByRole('button', { name: 'Ajustes' }).click()
  await openPart(page, 'Cuentas')
  await add.click()
  await expect(name).toHaveValue('Cuenta Vacaciones')
  await page.keyboard.press('Escape')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Seguir escribiendo' }).click()
  await expect(name).toHaveValue('Cuenta Vacaciones')
  await page.getByRole('dialog').getByRole('button', { name: 'Cancelar' }).click()
  await add.click()
  await expect(name).toHaveValue('')
})

test('«Más» dice que hay cambios sin enviar, y solo entonces', async ({
  page,
  context,
  tracker,
}) => {
  const more = page.getByRole('dialog', { name: 'Más secciones' })
  const pending = more.getByText('Sin conexión (1 pendiente)')
  await page.getByRole('button', { name: 'Más secciones' }).click()
  await expect(more).toBeVisible()
  await expect(more.locator('[data-more-sync]')).toBeHidden()
  await more.getByRole('button', { name: 'Cerrar menú' }).click()

  await tracker.open('transactions')
  await context.setOffline(true)
  await tracker.openEntrySheet()
  await tracker.entryAmount.fill('9')
  await tracker.entrySaveButton.click()
  await page.getByRole('button', { name: 'Más secciones' }).click()
  await expect(pending).toBeVisible()
})

test('un saldo a medio escribir no conserva el símbolo de la moneda anterior', async ({
  page,
  tracker,
}) => {
  await openPart(page, 'Cuentas')
  const edit = section(page)
    .getByRole('button', { name: /^Editar / })
    .first()
  const balance = page
    .getByRole('dialog', { name: 'Editar cuenta' })
    .getByLabel(/^Saldo a 1 de enero de /)
  await edit.click()
  await balance.fill('1.250,00 €')
  // The first «Atrás» waits for the sheet; the second leaves Configuración.
  await page.goBack()
  await expect(balance).toBeVisible()
  await page.goBack()
  await expect(section(page)).toHaveCount(0)

  await tracker.openSettings()
  await openPart(page, 'Preferencias')
  const currency = section(page).getByLabel('Moneda')
  await currency.fill('USD')
  await currency.press('Enter')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cambiar moneda' }).click()
  await section(page).getByRole('button', { name: 'Ajustes' }).click()
  await openPart(page, 'Cuentas')
  await edit.click()
  await expect(balance).toHaveValue('1.250,00')
})

test('con un año de trabajo pasado, ninguna portada dice que sus cifras son de hoy ni de este mes', async ({
  page,
  tracker,
}) => {
  await openPart(page, 'Preferencias')
  const year = section(page).getByLabel('Año de trabajo')
  await year.fill('2024')
  await year.press('Enter')

  await tracker.openDashboard()
  await expect(
    tracker.section('dashboard').getByRole('heading', { name: 'Te quedaron en diciembre 2024' }),
  ).toBeVisible()
  await expect(tracker.section('dashboard')).toContainText(
    'Aún no hay movimientos en diciembre 2024.',
  )
  await expect(
    tracker.section('dashboard').getByRole('button', { name: 'Mes', exact: true }),
  ).toBeVisible()
  await tracker.section('dashboard').getByRole('tab', { name: 'Categorías' }).click()
  await expect(tracker.section('dashboard')).toContainText(
    'Aún no hay gastos ni límites en diciembre 2024.',
  )
  await expect(
    tracker.section('dashboard').getByRole('heading', { name: 'Patrimonio a 31 dic 2024' }),
  ).toBeAttached()
  await expect(
    tracker.section('dashboard').getByRole('heading', { name: 'Tu cartera a 31 dic 2024' }),
  ).toBeAttached()
  await tracker.openWealth()
  await expect(tracker.section('wealth').getByText('A 31 dic 2024', { exact: true })).toBeVisible()
  // The date beside it says the year: the button only names it, and keeps the figure's line.
  await expect(
    tracker.section('wealth').getByRole('button', { name: 'Cerrar diciembre 2024', exact: true }),
  ).toHaveText('Cerrar diciembre')
  await tracker.openInvestment()
  await expect(tracker.section('investment').getByText('Valor a 31 dic 2024')).toBeVisible()
  await tracker.openBudget()
  await expect(
    tracker.section('budget').getByRole('region', { name: 'Lo que queda en diciembre 2024' }),
  ).toContainText('Gastado en diciembre 2024')
  await expect(
    tracker.section('budget').getByRole('heading', { name: 'Gastado en diciembre 2024' }),
  ).toBeVisible()
  await expect(tracker.section('budget')).toContainText(
    'Aún no hay presupuesto de gastos para diciembre 2024.',
  )
  await tracker
    .section('budget')
    .getByRole('group', { name: 'Para hacer en diciembre 2024' })
    .getByRole('button', { name: 'Ver el año' })
    .click()
  await expect(
    tracker.section('budget').getByRole('button', { name: 'Diciembre 2024', exact: true }),
  ).toBeVisible()
})

test.describe('con un año de trabajo futuro', () => {
  test.use({ fixedTime: '2026-03-20T12:00:00Z' })

  test('las portadas dicen que sus saldos son los apuntados, sin ponerles día ni ofrecer cerrarlos', async ({
    page,
    tracker,
  }) => {
    await openPart(page, 'Preferencias')
    const year = section(page).getByLabel('Año de trabajo')
    await year.fill('2027')
    await year.press('Enter')

    await tracker.openDashboard()
    await expect(
      tracker.section('dashboard').getByRole('heading', { name: 'Patrimonio según lo apuntado' }),
    ).toBeAttached()
    await tracker.openWealth()
    await expect(
      tracker.section('wealth').getByText('Según lo apuntado', { exact: true }),
    ).toBeVisible()
    await tracker.section('wealth').getByRole('button', { name: 'Revisar diciembre' }).click()
    await expect(tracker.section('wealth').locator('[data-wealth-status]')).toHaveText(
      'Diciembre aún no ha llegado',
    )
    await expect(tracker.section('wealth').getByRole('button', { name: /^Cerrar/ })).toHaveCount(0)
    await tracker.openInvestment()
    await expect(tracker.section('investment').getByText('Valor según lo apuntado')).toBeVisible()
  })
})

test('con la letra al doble, «Más secciones» se abre con un toque y se leen sus nombres', async ({
  page,
}) => {
  await page.addStyleTag({ content: 'html { font-size: 200% !important }' })
  await page.getByRole('button', { name: 'Más secciones' }).click()
  const more = page.getByRole('dialog', { name: 'Más secciones' })
  await expect(more).toBeVisible()
  await expectNotCut(more.getByRole('navigation').locator('button > span'))
})

test('a 320 px con la letra al doble, los botones de la barra superior caben sin pisar el título', async ({
  page,
  tracker,
}) => {
  await page.setViewportSize({ width: 320, height: 690 })
  await page.addStyleTag({ content: 'html { font-size: 200% !important }' })
  // The brand and two buttons, and the registry's title and three.
  for (const open of [() => tracker.openDashboard(), () => tracker.openTransactions()]) {
    await open()
    await expect(page.locator('[data-search-trigger]')).toBeVisible()
    await expect
      .poll(() =>
        page.locator('[data-mobile-app-bar]').evaluate((bar) => {
          const [title, ...buttons] = [
            [...bar.querySelectorAll('p')].find((text) => text.checkVisibility())!,
            ...[...bar.querySelectorAll('button')].filter((button) => button.checkVisibility()),
          ].map((element) => element.getBoundingClientRect())
          const edges = [title, ...buttons, { left: innerWidth, right: innerWidth }]
          return edges.slice(1).every((next, index) => edges[index].right <= next.left)
        }),
      )
      .toBe(true)
  }
})

test('a 320 px con la letra al doble, cada apartado del índice se lee con su contador', async ({
  page,
}) => {
  await useLargeText(page)
  await expectItemsFit(index(page).getByRole('list').first(), 5)
})

test('a 320 px con la letra al doble, «Buscar» cabe en su hoja y el título no toca el cierre', async ({
  page,
}) => {
  await useLargeText(page)
  await page.locator('[data-search-trigger]').click()
  const sheet = page.getByRole('dialog', { name: 'Buscar movimientos' })
  await expectOnScreen(sheet.locator('button, input'))
  await expectNotCut(sheet.getByRole('heading').locator('xpath=..'))
})

test('en Stock Events la hoja de un activo elige su lista, y «‹ Conexiones» vuelve a las conexiones', async ({
  page,
  tracker,
}) => {
  const stockEvents = new StockEventsPage(page)
  await stockEvents.simulate(['FNDX.XETRA'])
  await openPart(page, 'Conexiones')
  await stockEvents.openFromCard()
  await stockEvents.connect()

  const sheet = await stockEvents.openAsset('FNDX')
  await sheet.getByRole('button', { name: 'Cartera' }).click()
  await expect(sheet.getByText('Stock Events lo reconoce')).toBeVisible()
  // The refusal arrives when the sheet is no longer there to show it.
  const answer = stockEvents.holdChecks()
  await sheet.getByLabel('Ticker en Stock Events').fill('OTRO')
  await sheet.getByRole('button', { name: 'Cerrar' }).click()
  await expect(sheet).toBeHidden()
  answer()
  await expect(page.getByText('Stock Events no reconoce el ticker OTRO.')).toBeVisible()
  await tracker.waitForSync()
  await tracker.reload()
  await expect(stockEvents.asset('FNDX')).toContainText('Cartera')
  await expect(
    (await stockEvents.openAsset('FNDX')).getByLabel('Ticker en Stock Events'),
  ).toHaveValue('FNDX.XETRA')
  await sheet.getByRole('button', { name: 'Cerrar' }).click()

  await section(page).getByRole('button', { name: 'Conexiones' }).click()
  await expect(section(page).getByRole('heading', { name: 'Conexiones', level: 1 })).toBeFocused()
  await section(page).getByRole('button', { name: 'Ajustes' }).click()
  await expect(index(page)).toBeVisible()
})
