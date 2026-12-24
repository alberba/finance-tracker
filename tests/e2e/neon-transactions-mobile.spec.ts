import type { Page } from '@playwright/test'
import type { Month } from '../../src/lib/month'
import type { TransactionType } from '../../src/scripts/types'
import { test, expect } from './fixtures'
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

test('elegir un mes llega a él aunque quede tras «Ver más»', async ({ page, tracker }) => {
  await addMovements(page, tracker, [
    ...Array.from({ length: 120 }, (_, index) => ({
      id: `e2e-movil-lejos-${index}`,
      type: 'expense' as const,
      amount: 1,
      date: '2026-03-10',
    })),
    { id: 'e2e-movil-lejos-enero', type: 'expense', amount: 1, date: '2026-01-10' },
  ])
  await searchFor(page, 'e2e-movil-lejos')
  await expect(tracker.transactionRows).toHaveCount(100)
  await expect(section(page).getByRole('button', { name: /^Ver más · quedan 21/ })).toBeVisible()

  await section(page)
    .getByRole('button', { name: /elegir otro mes/ })
    .click()
  await sheet(page, 'Elegir mes').getByRole('button', { name: /^ene/ }).click()

  await expect(row(page, 'e2e-movil-lejos-enero')).toBeInViewport()
})

test('mantiene la posición al pasar de movimientos a ningún resultado y volver', async ({
  page,
  tracker,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await addMovements(
    page,
    tracker,
    Array.from({ length: 12 }, (_, index) => ({
      id: `e2e-movil-scroll-${index}`,
      type: 'expense',
      amount: 30,
      date: '2026-03-12',
    })),
  )

  // The filter chips under the month line push the list down once; open them
  // first so the scroll below is only about the list swapping.
  const filters = sheet(page, 'Filtros')
  const setMinimum = async (amount: string, shown: RegExp) => {
    await filtersButton(page).click()
    await filters.getByLabel('Mínimo').fill(amount)
    await filters.getByRole('button', { name: shown }).click()
    await expect(filters).toBeHidden()
  }
  await setMinimum('1', /^Ver \d+ movimientos/)
  await expect(row(page, 'e2e-movil-scroll-0')).toBeVisible()

  const scrollPosition = () => page.evaluate(() => window.scrollY)
  await page.evaluate(() => window.scrollTo(0, 210))
  await expect.poll(scrollPosition).toBe(210)

  // An amount nothing reaches empties the list; the page stays where it was.
  await setMinimum('999999', /^Ver 0 movimientos/)
  await expect(section(page).getByText(/Ningún movimiento de/)).toBeVisible()
  expect(await scrollPosition()).toBe(210)

  await setMinimum('1', /^Ver \d+ movimientos/)
  await expect(row(page, 'e2e-movil-scroll-0')).toBeVisible()
  expect(await scrollPosition()).toBe(210)
})

test('en una pantalla estrecha los importes caben aunque el botón de meses antiguos sea largo', async ({
  page,
  tracker,
}) => {
  await page.setViewportSize({ width: 320, height: 780 })
  await addMovements(page, tracker, [
    { id: 'e2e-estrecho', type: 'expense', amount: 1234.56, date: '2026-03-12' },
    { id: 'e2e-antiguo', type: 'expense', amount: 5, date: '2025-09-12' },
  ])
  const title = page.locator('[data-bar-title]')
  await expect(title).toHaveText('Movimientos')
  expect(await title.evaluate((item) => item.scrollWidth - item.clientWidth)).toBe(0)

  const older = section(page).getByRole('button', { name: /^Ver .* y anteriores/ })
  await expect(older).toBeVisible()

  for (const item of [row(page, 'e2e-estrecho').locator('[data-tx-amount]'), older]) {
    const box = (await item.boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(320)
  }
})

test('entrar en selección retira el aviso de «Deshacer», que taparía su barra', async ({
  page,
  tracker,
}) => {
  await addMovements(page, tracker, [
    { id: 'e2e-borrado', type: 'expense', amount: 30, date: '2026-03-12' },
    { id: 'e2e-elegido', type: 'expense', amount: 20, date: '2026-03-12' },
  ])
  await row(page, 'e2e-borrado').click()
  await sheet(page, 'e2e-borrado').getByRole('button', { name: 'Eliminar' }).click()
  const notice = page.locator('[data-undo-toast]')
  await expect(notice).toBeVisible()

  await section(page).getByRole('button', { name: 'Seleccionar e2e-elegido' }).click()
  await expect(section(page).locator('[data-bulk-bar]')).toBeVisible()
  await expect(notice).toBeHidden({ timeout: 2000 })
})
