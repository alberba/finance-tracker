import type { Page } from '@playwright/test'
import type { Month } from '../../src/lib/month'
import type { TransactionType } from '../../src/scripts/types'
import { test, expect } from './fixtures'
import { expectNotCut, expectOnScreen, useLargeText } from './pages/controls'
import type { FinanceTrackerPage } from './pages/FinanceTrackerPage'
import { addTrades, editScenarioState } from './seed-sync'

/**
 * Movimientos en el marco móvil (#432), en el proyecto móvil.
 * El reloj está en marzo de
 * 2026, el mes más reciente de la semilla. Las cifras las prueba el unit del
 * view-model; aquí, lo que hace el usuario y lo que obtiene.
 */
test.use({ fixedTime: '2026-03-20T12:00:00Z' })

const section = (page: Page) => page.locator('#transactions')
const ledger = (page: Page) => section(page).locator('[data-tx-ledger]')
const row = (page: Page, description: string) =>
  ledger(page).locator('[data-tx-id]').filter({ hasText: description })
const sheet = (page: Page, name: string) => page.getByRole('dialog', { name })
const filtersButton = (page: Page) => page.getByRole('button', { name: /^Filtros/ })
const searchChip = (page: Page, text: string) =>
  section(page)
    .getByRole('group', { name: 'Filtros activos' })
    .getByRole('button', { name: `Quitar filtro: «${text}»` })

/** The top bar's search: a sheet with the field; the text comes back as a chip. */
async function searchFor(page: Page, text: string): Promise<void> {
  await page.getByRole('button', { name: 'Buscar movimientos' }).click()
  const field = sheet(page, 'Buscar movimientos').getByRole('searchbox', {
    name: 'Buscar movimientos',
  })
  await field.fill(text)
  await field.press('Enter')
  await expect(searchChip(page, text)).toBeVisible()
}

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

test('busca, filtra por tipo y por importe desde «Filtros»', async ({ page, tracker }) => {
  await addMovements(page, tracker, [
    { id: 'e2e-movil-ingreso', type: 'income', amount: 120, date: '2026-03-10' },
    { id: 'e2e-movil-gasto', type: 'expense', amount: 30, date: '2026-03-11' },
    { id: 'e2e-movil-gasto-grande', type: 'expense', amount: 300, date: '2026-03-12' },
  ])

  await searchFor(page, 'e2e-movil')
  await expect(ledger(page).locator('[data-tx-id]')).toHaveCount(3)

  await filtersButton(page).click()
  const filters = sheet(page, 'Filtros')
  await filters.getByRole('button', { name: 'Gastos', exact: true }).click()
  await expect(ledger(page).locator('[data-tx-id]')).toHaveCount(2)
  await expect(row(page, 'e2e-movil-ingreso')).toHaveCount(0)

  await filters.getByLabel('Mínimo').fill('100')
  await expect(ledger(page).locator('[data-tx-id]')).toHaveCount(1)
  await filters.getByRole('button', { name: /^Ver 1 movimiento/ }).click()
  await expect(filters).toBeHidden()

  await expect(row(page, 'e2e-movil-gasto-grande')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Filtros, 2 activos' })).toBeVisible()
  await expect(section(page).locator('[data-registry-total]')).toHaveText('300,00 €')

  // The chip leaves with its filter: the focus goes to the page's title.
  await page.getByRole('button', { name: 'Quitar filtro: Gastos' }).press('Enter')
  await expect(page.getByRole('button', { name: 'Quitar filtro: Gastos' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Movimientos', level: 1 })).toBeFocused()

  await filtersButton(page).click()
  await filters.getByRole('button', { name: 'Limpiar' }).press('Enter')
  await expect(filters.getByRole('button', { name: /^Ver \d+ movimientos?$/ })).toBeFocused()
})

test('al abrir las categorías con el dedo, el buscador no toma el foco y el teclado no las tapa', async ({
  tracker,
}) => {
  await tracker.goto()
  await tracker.openEntrySheet()
  await tracker.entryPickerTrigger('Categoría').tap()

  const picker = tracker.entryPicker('Categoría')
  await expect(picker.getByRole('button').first()).toBeFocused()
  await expect(picker.getByRole('searchbox', { name: 'Buscar categoría' })).not.toBeFocused()
})

test('filtrando por inversión, el total del mes resta lo vendido', async ({ page, tracker }) => {
  await addTrades(page, [
    { id: 'e2e-neto-compra', category: 'Fondos Indexados', amount: 400 },
    { id: 'e2e-neto-venta', category: 'Crypto', amount: -1000 },
  ])
  await tracker.open('transactions')
  await searchFor(page, 'e2e-neto')
  await filtersButton(page).click()
  const filters = sheet(page, 'Filtros')
  await filters.getByRole('button', { name: 'Inversión', exact: true }).click()
  await filters.getByRole('button', { name: /^Ver 2 movimientos/ }).click()

  await expect(section(page).locator('[data-registry-total]')).toHaveText('−600,00 €')
  await section(page)
    .getByRole('button', { name: /elegir otro mes/ })
    .click()
  await expect(sheet(page, 'Elegir mes').getByRole('button', { name: /^mar/ })).toContainText(
    '−600,00 €',
  )
})

test('a 320 px con la letra al doble, el nombre de cada movimiento se lee entero junto a su icono', async ({
  page,
  tracker,
}) => {
  await tracker.openTransactions()
  await useLargeText(page)
  const names = ledger(page).locator('[data-tx-description]')
  await expectNotCut(names)
  const pick = await ledger(page)
    .getByRole('button', { name: /^Seleccionar / })
    .first()
    .boundingBox()
  const name = await names.first().boundingBox()
  expect(pick!.x + pick!.width).toBeLessThanOrEqual(name!.x)
})

test('la barra de selección cabe con una cuenta de nombre largo y con la letra al doble', async ({
  page,
  tracker,
}) => {
  await editScenarioState(page, (state) => {
    state.accounts[0].name = 'Cuenta conjunta de los gastos de casa'
  })
  await tracker.openTransactions()
  await ledger(page)
    .getByRole('button', { name: /^Seleccionar / })
    .first()
    .click()
  const controls = page.locator('[data-bulk-bar]').locator('button, select')
  await expectOnScreen(controls)
  await useLargeText(page)
  await expectOnScreen(controls)
})
