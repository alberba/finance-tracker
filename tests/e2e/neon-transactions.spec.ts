import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import type { Month } from '../../src/lib/month'
import type { TransactionType } from '../../src/scripts/types'
import { test, expect } from './fixtures'
import type { FinanceTrackerPage } from './pages/FinanceTrackerPage'
import { breakLocalWrites, expectSyncCommand } from './pages/sync'
import { addTrades, connectStockEvents, editScenarioState } from './seed-sync'

/**
 * Movimientos (#431), desktop. The clock sits in March 2026, the newest month of the seed.
 */
test.use({ fixedTime: '2026-03-20T12:00:00Z' })

const section = (page: Page) => page.locator('#transactions')
const ledger = (page: Page) => section(page).locator('[data-tx-ledger]')
const row = (page: Page, description: string) =>
  ledger(page).locator('[data-tx-id]').filter({ hasText: description })
const month = (page: Page, title: string) =>
  ledger(page)
    .locator('[data-ledger-month]')
    .filter({
      has: page.getByRole('heading', { name: title, exact: true }),
    })
const detail = (page: Page, title: string) => page.getByRole('dialog', { name: title })

async function addMovements(
  page: Page,
  tracker: FinanceTrackerPage,
  movements: Array<{ id: string; type: TransactionType; amount: number; date: string }>,
): Promise<void> {
  await page.goto('/movimientos')
  await expect(page.locator('html[data-finance-ready="true"]')).toBeVisible()
  await editScenarioState(page, (state) => {
    for (const movement of movements) {
      state.transactions.push({
        id: movement.id,
        date: movement.date,
        month: Number(movement.date.slice(5, 7)) as Month,
        type: movement.type,
        accountId: state.accounts[0].id,
        categoryId:
          state.categories.find(
            (c) =>
              c.name === (movement.type === 'income' ? 'Nómina' : 'Comida') &&
              c.kind === movement.type,
          )?.id ?? null,
        description: movement.id,
        amount: movement.amount,
      })
    }
  })
  await tracker.open('transactions')
}

test.describe('Movimientos', () => {
  test('dice el mes que queda a la altura de la barra al arrastrarla', async ({
    page,
    tracker,
  }) => {
    await addMovements(page, tracker, [
      { id: 'e2e-barra-marzo', type: 'expense', amount: 10, date: '2026-03-10' },
      { id: 'e2e-barra-enero', type: 'expense', amount: 10, date: '2026-01-10' },
    ])
    await tracker.revealOlderTransactions()

    await tracker.dragPageBarToEnd()
    await expect(tracker.scrollBubble).toHaveText('Enero 2026')
    await expect(month(page, 'Enero 2026')).toBeInViewport()
    await page.mouse.up()
  })

  test('al volver a la app otro día, lo de hoy pasa a ayer y sigue el mes que se miraba', async ({
    page,
    tracker,
  }) => {
    await page.clock.setFixedTime(new Date('2026-03-31T12:00:00Z'))
    await addMovements(page, tracker, [
      { id: 'e2e-medianoche', type: 'expense', amount: 10, date: '2026-03-31' },
    ])
    const movement = ledger(page).getByRole('button', { name: /^e2e-medianoche/ })
    await expect(movement).toHaveAccessibleName(/, hoy,/)

    await page.clock.setFixedTime(new Date('2026-04-01T12:00:00Z'))
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))

    await expect(movement).toHaveAccessibleName(/, ayer,/)
    await expect(section(page).getByRole('heading', { name: 'Marzo 2026' }).first()).toBeVisible()
    await expect(section(page).getByRole('button', { name: 'Mes siguiente' })).toBeEnabled()
  })

  test('busca un movimiento por texto y filtra por tipo', async ({ page, tracker }) => {
    await addMovements(page, tracker, [
      { id: 'e2e-filtro-ingreso', type: 'income', amount: 120, date: '2026-03-10' },
      { id: 'e2e-filtro-gasto', type: 'expense', amount: 30, date: '2026-03-11' },
    ])

    await tracker.transactionSearch.fill('e2e-filtro')
    await expect(ledger(page).locator('[data-tx-id]')).toHaveCount(2)
    await expect(section(page).locator('[data-registry-total]')).toHaveText('+90,00 €')

    // Each filter is a chip that says its value and opens a list of choices.
    const type = section(page).getByRole('button', { name: /^Tipo: / })
    await type.click()
    await page
      .getByRole('menu', { name: 'Tipo de movimiento' })
      .getByRole('menuitemradio', { name: 'Gastos' })
      .click()
    await expect(type).toHaveAccessibleName('Tipo: Gastos')
    await expect(ledger(page).locator('[data-tx-id]')).toHaveCount(1)
    await expect(row(page, 'e2e-filtro-gasto')).toBeVisible()
    await expect(section(page).locator('[data-registry-total]')).toHaveText('30,00 €')

    // «Todos» shows every type again.
    await type.click()
    await page
      .getByRole('menu', { name: 'Tipo de movimiento' })
      .getByRole('menuitemradio', { name: 'Todos' })
      .click()
    await expect(type).toHaveAccessibleName('Tipo: Todos')
    await expect(ledger(page).locator('[data-tx-id]')).toHaveCount(2)

    await tracker.transactionSearch.fill('nada coincide con esto')
    await expect(section(page).getByText('Ningún movimiento coincide')).toBeVisible()
  })

  test('filtrando por inversión, el total y las categorías restan lo vendido', async ({
    page,
    tracker,
  }) => {
    await addTrades(page, [
      { id: 'e2e-neto-compra', category: 'Fondos Indexados', amount: 1000 },
      { id: 'e2e-neto-venta', category: 'Crypto', amount: -400 },
    ])
    await tracker.open('transactions')
    await tracker.transactionSearch.fill('e2e-neto')
    await section(page)
      .getByRole('button', { name: /^Tipo: / })
      .click()
    await page
      .getByRole('menu', { name: 'Tipo de movimiento' })
      .getByRole('menuitemradio', { name: 'Inversión' })
      .click()

    await expect(section(page).locator('[data-registry-total]')).toHaveText('600,00 €')
    const summary = section(page).getByRole('complementary', { name: 'Resumen del filtro' })
    await expect(
      summary.getByRole('button', { name: 'Crypto: −400,00 €, 1 movimiento' }),
    ).toBeVisible()
    // What was sold has no part of the strip.
    await expect(
      summary.getByRole('group', { name: 'Reparto por categoría' }).getByRole('button'),
    ).toHaveAccessibleName('Fondos Indexados: 100,0 %')
  })

  test('llega a un gasto fechado el año siguiente con las flechas y buscándolo', async ({
    page,
    tracker,
  }) => {
    await addMovements(page, tracker, [
      { id: 'e2e-otro-ano', type: 'expense', amount: 50, date: '2027-02-10' },
    ])

    await tracker.transactionSearch.fill('e2e-otro-ano')
    await expect(
      month(page, 'Febrero 2027').getByRole('button', { name: /^e2e-otro-ano/ }),
    ).toBeVisible()
    await tracker.transactionSearch.fill('')

    const next = section(page).getByRole('button', { name: 'Mes siguiente' })
    await next.click()
    await expect(section(page).locator('[data-registry-month]')).toHaveText('Febrero 2027')
    await expect(row(page, 'e2e-otro-ano')).toBeVisible()
    await expect(next).toBeDisabled()
  })

  test('abre un movimiento, lo edita y el cambio sigue al recargar', async ({ page, tracker }) => {
    await addMovements(page, tracker, [
      { id: 'e2e-editar', type: 'expense', amount: 30, date: '2026-03-12' },
    ])

    await row(page, 'e2e-editar').click()
    const panel = detail(page, 'e2e-editar')
    await expect(panel).toBeVisible()
    await expect(panel.locator('[data-detail-amount]')).toHaveText('−30,00 €')

    await panel.getByRole('button', { name: 'Editar' }).click()
    await panel.getByLabel('Importe').fill('45,50')
    await panel.getByLabel('Descripción').fill('e2e-editado')
    await panel.getByRole('button', { name: 'Categoría', exact: true }).click()
    await panel
      .getByRole('dialog', { name: 'Categoría' })
      .getByRole('button', { name: 'Ocio', exact: true })
      .click()
    const saved = expectSyncCommand(
      page,
      (command) =>
        command.action === 'update' &&
        command.entityType === 'transaction' &&
        command.patch.description === 'e2e-editado',
    )
    await panel.getByRole('button', { name: 'Guardar' }).click()
    await saved

    await expect(detail(page, 'e2e-editado').locator('[data-detail-amount]')).toHaveText('−45,50 €')
    await tracker.reload()
    await expect(row(page, 'e2e-editado').locator('[data-tx-amount]')).toHaveText('−45,50 €')
    await expect(row(page, 'e2e-editado')).toContainText('Ocio')
    await expect(row(page, 'e2e-editar')).toHaveCount(0)
  })

  test('un borrado que no se puede guardar deja el movimiento, y deshacer se puede repetir', async ({
    page,
    tracker,
  }) => {
    await addMovements(page, tracker, [
      { id: 'e2e-se-queda', type: 'expense', amount: 13, date: '2026-03-13' },
    ])
    await row(page, 'e2e-se-queda').click()
    const panel = detail(page, 'e2e-se-queda')
    const undoNotice = page.locator('[data-undo-toast]')

    let restore = await breakLocalWrites(page)
    await panel.getByRole('button', { name: 'Eliminar' }).click()
    await expect(page.locator('#toast')).toHaveText(
      'No se pudo eliminar el movimiento. Inténtalo de nuevo.',
    )
    await expect(panel).toBeVisible()
    await expect(undoNotice).toBeHidden()
    await expect(row(page, 'e2e-se-queda')).toHaveCount(1)

    await restore()
    await panel.getByRole('button', { name: 'Eliminar' }).click()
    await expect(undoNotice).toContainText('Movimiento eliminado: e2e-se-queda')
    restore = await breakLocalWrites(page)
    await undoNotice.getByRole('button', { name: 'Deshacer' }).click()
    await expect(undoNotice).toContainText('No se pudo recuperar el movimiento')
    await expect(row(page, 'e2e-se-queda')).toHaveCount(0)

    await restore()
    await undoNotice.getByRole('button', { name: 'Deshacer' }).click()
    await expect(undoNotice).toBeHidden()
    await expect(row(page, 'e2e-se-queda')).toBeVisible()

    await ledger(page).getByRole('button', { name: 'Seleccionar e2e-se-queda' }).click()
    const bar = section(page).getByRole('region', { name: 'Acciones sobre la selección' })
    await breakLocalWrites(page)
    await bar.getByRole('button', { name: 'Eliminar', exact: true }).click()
    await bar.getByRole('button', { name: 'Eliminar 1 movimiento' }).click()
    await expect(page.locator('#toast')).toHaveText(
      'No se pudieron eliminar los movimientos. Inténtalo de nuevo.',
    )
    await expect(bar).toContainText('1 seleccionado')
  })

  test('borra un movimiento y lo recupera desde el aviso', async ({ page, tracker }) => {
    await addMovements(page, tracker, [
      { id: 'e2e-borrar', type: 'expense', amount: 13, date: '2026-03-13' },
    ])

    await row(page, 'e2e-borrar').click()
    const removed = expectSyncCommand(
      page,
      (command) => command.action === 'remove' && command.entityType === 'transaction',
    )
    await page.clock.install()
    await detail(page, 'e2e-borrar').getByRole('button', { name: 'Eliminar' }).click()
    const notice = page.locator('[data-undo-toast]')
    await expect(notice).toContainText('Movimiento eliminado: e2e-borrar')
    await expect(detail(page, 'e2e-borrar')).toBeHidden()
    const undo = notice.getByRole('button', { name: 'Deshacer' })
    await undo.focus()
    await expect(undo).toBeFocused()
    await page.clock.fastForward(30_000)
    await expect(undo).toBeFocused()
    await expect(row(page, 'e2e-borrar')).toHaveCount(0)
    await removed

    const restored = expectSyncCommand(
      page,
      (command) =>
        command.action === 'create' &&
        command.entityType === 'transaction' &&
        command.data.description === 'e2e-borrar',
    )
    await undo.click()
    await expect(notice).toBeHidden()
    await expect(row(page, 'e2e-borrar')).toBeVisible()
    await restored

    await tracker.reload()
    await expect(row(page, 'e2e-borrar').locator('[data-tx-amount]')).toHaveText('−13,00 €')
  })

  test('recuerda Stock Events al editar o borrar una compra que se envía allí', async ({
    page,
    tracker,
    testUserEmail,
  }) => {
    await addTrades(
      page,
      ['e2e-uno', 'e2e-dos', 'e2e-tres'].map((id) => ({
        id,
        category: 'Fondos Indexados',
        amount: 100,
      })),
    )
    await editScenarioState(page, (state) => {
      state.instruments[0].symbol = 'VWCE'
    })
    await connectStockEvents(page, testUserEmail)
    await tracker.reload()
    await tracker.open('transactions')
    const toast = page.locator('#toast')

    await ledger(page).getByRole('button', { name: 'Seleccionar e2e-dos' }).click()
    await row(page, 'e2e-tres').click()
    const bar = section(page).getByRole('region', { name: 'Acciones sobre la selección' })
    await bar.getByRole('button', { name: 'Eliminar', exact: true }).click()
    await bar.getByRole('button', { name: 'Eliminar 2 movimientos' }).click()
    await expect(toast).toHaveText('Eliminadas 2 filas. Hazlo también en Stock Events.')

    await row(page, 'e2e-uno').click()
    const panel = page.locator('[data-movement-detail]')
    await panel.getByRole('button', { name: 'Editar' }).click()
    await panel.getByLabel('Descripción').fill('e2e-uno con nota')
    await panel.getByRole('button', { name: 'Guardar' }).click()
    await expect(toast).toHaveText('Movimiento actualizado.')

    await panel.getByRole('button', { name: 'Editar' }).click()
    await panel.getByLabel('Precio').fill('120')
    await panel.getByRole('button', { name: 'Guardar' }).click()
    await expect(toast).toHaveText('Movimiento actualizado. Hazlo también en Stock Events.')

    await panel.getByRole('button', { name: 'Eliminar' }).click()
    const notice = page.locator('[data-undo-toast]')
    await expect(notice).toContainText(
      'Movimiento eliminado: e2e-uno con nota. Hazlo también en Stock Events.',
    )
    // It is back as it was, here and there: nothing is left to do.
    await notice.getByRole('button', { name: 'Deshacer' }).click()
    await expect(row(page, 'e2e-uno con nota')).toBeVisible()
    await expect(notice).toBeHidden()
  })

  test('despliega los meses antiguos plegados', async ({ page, tracker }) => {
    await page.goto('/movimientos')
    await tracker.open('transactions')

    await expect(month(page, 'Marzo 2026')).toBeVisible()
    await expect(month(page, 'Febrero 2026')).toHaveCount(0)

    await section(page)
      .getByRole('button', { name: /^Ver febrero y anteriores/ })
      .click()

    await expect(month(page, 'Febrero 2026')).toBeVisible()
    await expect(month(page, 'Enero 2026')).toBeVisible()
  })

  test('muestra muchas coincidencias por tandas y «Seleccionar todo» las coge todas', async ({
    page,
    tracker,
  }) => {
    await addMovements(
      page,
      tracker,
      Array.from({ length: 130 }, (_, index) => ({
        id: `e2e-tanda-${index}`,
        type: 'expense',
        amount: 1,
        date: `2026-03-${String(1 + (index % 15)).padStart(2, '0')}`,
      })),
    )
    await tracker.transactionSearch.fill('e2e-tanda')
    await expect(tracker.transactionRows).toHaveCount(100)
    const filterSummary = section(page).getByRole('complementary', { name: 'Resumen del filtro' })
    await expect(filterSummary).toContainText('130 movimientos')

    await ledger(page)
      .getByRole('button', { name: /^Seleccionar / })
      .first()
      .click()
    const bar = section(page).getByRole('region', { name: 'Acciones sobre la selección' })
    await bar.getByRole('button', { name: 'Seleccionar todo' }).click()
    await expect(bar).toContainText('130 seleccionados')
    await expect(bar).toContainText('−130,00 €')

    // From the keyboard, the focus goes on at the first of the new rows.
    await section(page)
      .getByRole('button', { name: 'Ver más · quedan 30 movimientos' })
      .press('Enter')
    await expect(tracker.transactionRows).toHaveCount(130)
    await expect(tracker.transactionRows.nth(100)).toBeFocused()
    await expect(section(page).getByRole('button', { name: /^Ver más/ })).toHaveCount(0)

    // The rows already on screen do not come in again with the next search.
    await tracker.transactionSearch.fill('e2e-tanda-')
    await expect(tracker.transactionRows).toHaveCount(100)
    const entering = await tracker.transactionRows.evaluateAll(
      (rows) => rows.filter((row) => row.getAnimations({ subtree: true }).length > 0).length,
    )
    expect(entering).toBe(0)
  })

  test('exporta el informe de un periodo como PDF y CSV', async ({ page, tracker }) => {
    await page.goto('/movimientos')
    await tracker.open('transactions')

    await section(page).getByRole('button', { name: 'Exportar' }).click()
    const panel = page.getByRole('dialog', { name: 'Informe mensual' })
    await expect(panel).toBeVisible()

    await panel.getByLabel('Desde').fill('2026-02-01')
    await panel.getByLabel('Hasta').fill('2026-02-28')
    const summary = panel.locator('[data-report-summary]')
    await expect(summary).toContainText('13 movimientos')

    await panel.getByLabel('Hasta').fill('2999-01-01')
    await expect(panel.locator('[data-report-error]')).toContainText('futura')
    await expect(panel.getByRole('button', { name: 'Descargar PDF' })).toBeDisabled()
    await panel.getByLabel('Hasta').fill('2026-02-28')

    const pdf = page.waitForEvent('download')
    await panel.getByRole('button', { name: 'Descargar PDF' }).click()
    expect((await pdf).suggestedFilename()).toBe('Informe 2026-02-01 - 2026-02-28.pdf')

    const csv = page.waitForEvent('download')
    await panel.getByRole('button', { name: 'Descargar CSV' }).click()
    expect((await csv).suggestedFilename()).toBe('movimientos-2026-02-01-2026-02-28.csv')
  })

  test('el CSV del informe lleva lo que se busca por su categoría', async ({ page, tracker }) => {
    await addMovements(page, tracker, [
      { id: 'e2e-csv-a', type: 'expense', amount: 11, date: '2025-11-11' },
      { id: 'e2e-csv-b', type: 'expense', amount: 12, date: '2025-11-12' },
      { id: 'e2e-csv-otro', type: 'income', amount: 13, date: '2025-11-13' },
    ])
    await tracker.transactionSearch.fill('comida')
    await section(page).getByRole('button', { name: 'Exportar' }).click()
    const panel = page.getByRole('dialog', { name: 'Informe mensual' })
    await panel.getByLabel('Desde').fill('2025-11-11')
    await panel.getByLabel('Hasta').fill('2025-11-13')

    const download = page.waitForEvent('download')
    await panel.getByRole('button', { name: 'Descargar CSV' }).click()
    const csv = await readFile(await (await download).path(), 'utf8')
    expect(csv.match(/e2e-csv-\w+/g)?.toSorted()).toEqual(['e2e-csv-a', 'e2e-csv-b'])
  })

  test('selecciona varios movimientos, los cambia de golpe y los borra tras confirmar', async ({
    page,
    tracker,
  }) => {
    await addMovements(page, tracker, [
      { id: 'e2e-lote-a', type: 'expense', amount: 11, date: '2026-03-11' },
      { id: 'e2e-lote-b', type: 'expense', amount: 12, date: '2026-03-12' },
    ])
    await tracker.transactionSearch.fill('e2e-lote')

    // Pressing a row's icon selects it and enters the selection.
    await ledger(page).getByRole('button', { name: 'Seleccionar e2e-lote-a' }).click()
    const bar = section(page).getByRole('region', { name: 'Acciones sobre la selección' })
    await ledger(page)
      .getByRole('checkbox', { name: /^e2e-lote-b/ })
      .click()
    await expect(bar).toContainText('2 seleccionados')
    await expect(bar).toContainText('−23,00 €')

    await bar.getByLabel('Cambiar tipo').selectOption('income')
    await expect(bar).toContainText('Se perderán 2 categorías.')
    await bar.getByRole('button', { name: 'Aplicar' }).click()
    await expect(row(page, 'Sin categoría')).toHaveCount(2)

    await bar.getByLabel('Cambiar categoría').selectOption('Nómina')
    await bar.getByRole('button', { name: 'Aplicar' }).click()
    await expect(row(page, 'Nómina')).toHaveCount(2)
    await expect(bar).toContainText('2 seleccionados')

    // The change stays after reloading.
    await tracker.reload()
    await tracker.transactionSearch.fill('e2e-lote')
    await expect(row(page, 'Nómina')).toHaveCount(2)
    await ledger(page).getByRole('button', { name: 'Seleccionar e2e-lote-a' }).click()
    await section(page).getByRole('button', { name: 'Seleccionar todo' }).click()

    await bar.getByRole('button', { name: 'Eliminar', exact: true }).click()
    const confirm = bar.getByRole('alertdialog', { name: /¿Eliminar 2 movimientos\?/ })
    await expect(confirm).toContainText('No se puede deshacer')
    const removed = expectSyncCommand(
      page,
      (command) => command.action === 'remove' && command.entityType === 'transaction',
    )
    await confirm.getByRole('button', { name: 'Eliminar 2 movimientos' }).click()
    await removed
    await expect(ledger(page)).toHaveCount(0)

    await tracker.reload()
    await tracker.transactionSearch.fill('e2e-lote')
    await expect(ledger(page)).toHaveCount(0)
  })
})
