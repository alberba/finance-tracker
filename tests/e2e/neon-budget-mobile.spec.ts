import type { Page } from '@playwright/test'
import { ALL_MONTHS } from '../../src/lib/month'
import { seedHistory, seedReviewInOrder } from './budget-review'
import { test, expect } from './fixtures'
import { expectSyncCommand } from './pages/sync'
import { editScenarioState, readScenarioState } from './seed-sync'

/**
 * Presupuesto en el marco móvil (#434), en el proyecto móvil.
 * El reloj está en el 20 de
 * marzo de 2026, el mes más reciente de la semilla. Las cifras las prueba el
 * unit del view-model; aquí, lo que hace el usuario y lo que obtiene.
 */
test.use({ fixedTime: '2026-03-20T12:00:00Z' })

const section = (page: Page) => page.locator('#budget')
const closingCard = (page: Page) => section(page).getByRole('region', { name: 'Cierre del mes' })
const budgetEntry = (command: object) =>
  'entityType' in command && command.entityType === 'budgetEntry'

test('acepta las sugerencias de cierre desde la portada y las deshace', async ({
  page,
  tracker,
}) => {
  await tracker.goto()
  await tracker.openBudget()
  // The seed starts in January: two closed months are too little to suggest anything.
  await expect(section(page).getByRole('button', { name: /Revisar febrero$/ })).toBeVisible()
  await expect(closingCard(page)).toBeHidden()

  await seedHistory(page)
  await tracker.openBudget()
  await expect(closingCard(page).getByText('Febrero cerrado')).toBeVisible()
  const saved = expectSyncCommand(page, budgetEntry)
  await closingCard(page).getByRole('button', { name: 'Aceptar' }).click()
  await saved

  await expect(closingCard(page)).toBeHidden()
  const done = section(page).getByRole('status').filter({ hasText: 'Febrero revisado' })
  await expect(done).toBeVisible()
  await done.getByRole('button', { name: /Deshacer/ }).click()
  await expect(closingCard(page)).toBeVisible()
})

test('revisa el mes categoría a categoría y aplica los cambios', async ({ page, tracker }) => {
  await tracker.goto()
  await seedHistory(page)
  await tracker.openBudget()
  await closingCard(page).getByRole('button', { name: 'Revisar' }).click()
  await expect(
    section(page).getByRole('heading', { name: 'Revisar febrero', level: 1 }),
  ).toBeVisible()

  const apply = section(page).getByRole('button', { name: 'Aplicar' })
  await expect(apply).toBeDisabled()
  await section(page)
    .getByRole('button', { name: /^Aceptar la sugerencia para/ })
    .first()
    .click()
  await expect(section(page).getByRole('status')).toBeVisible()
  await expect(apply).toBeEnabled()
  const saved = expectSyncCommand(page, budgetEntry)
  await apply.click()
  await saved
  await expect(
    section(page).getByRole('status').filter({ hasText: 'Febrero revisado' }),
  ).toBeVisible()
})

test('la revisión deja a la vista la que se pasó y las que ya tienen decisión', async ({
  page,
  tracker,
}) => {
  await tracker.goto()
  await seedReviewInOrder(page)
  await tracker.openBudget()
  await closingCard(page).getByRole('button', { name: 'Revisar' }).click()

  const row = (name: string) => section(page).getByRole('button', { name: new RegExp(`^${name}`) })
  const fold = section(page).getByRole('button', { name: /en orden/ })
  await expect(row('Salud')).toBeVisible()
  await expect(row('Regalo')).toBeHidden()

  await fold.click()
  await row('Regalo').click()
  const panel = page.getByRole('dialog', { name: 'Regalo' })
  await panel.getByRole('button', { name: 'Subir' }).click()
  await panel.getByRole('button', { name: 'Listo' }).click()
  await fold.click()
  await expect(fold).toHaveAttribute('aria-expanded', 'false')
  await expect(row('Regalo')).toContainText('→')
})

test('prepara el mes, consulta suscripciones y vuelve al borrador para guardarlo', async ({
  page,
  tracker,
}) => {
  await tracker.goto()
  await editScenarioState(page, (state) => {
    const monthly = {
      id: 'e2e-plan-monthly',
      name: 'Servicio mensual',
      amount: 8,
      accountId: state.accounts[0].id,
      categoryId: state.categories.find((c) => c.kind === 'expense' && c.name === 'Ocio')!.id,
      frequency: 'monthly' as const,
      startDate: '2026-04-07',
      nextChargeDate: '2026-04-07',
      active: true,
    }
    state.subscriptions = [
      monthly,
      {
        ...monthly,
        id: 'e2e-plan-quarterly',
        name: 'Cuota trimestral',
        frequency: 'quarterly',
        amount: 25,
      },
      { ...monthly, id: 'e2e-plan-paused', name: 'Servicio pausado', active: false, amount: 50 },
    ]
  })
  await tracker.openBudget()
  await section(page)
    .getByRole('button', { name: /Preparar abril/ })
    .click()
  await expect(
    section(page).getByRole('heading', { name: 'Presupuesto de abril', level: 1 }),
  ).toBeVisible()

  // The dock repeats what is left only once the figure on top scrolls away.
  const dockedFigure = section(page).locator('[data-bottom-dock]').getByText('Sin destino')
  await expect(dockedFigure).toBeHidden()
  await section(page).getByRole('checkbox').scrollIntoViewIfNeeded()
  await expect(dockedFigure).toBeVisible()

  const expenses = section(page).locator('[data-prepare-group="expense"]')
  await expenses.click()
  const sheet = page.getByRole('dialog', { name: 'Gastos' })
  await sheet
    .getByRole('button', { name: /^Sumar/ })
    .first()
    .click()
  await sheet.getByRole('button', { name: 'Listo' }).click()
  await expect(sheet).toBeHidden()

  const draft = await expenses.innerText()
  await expenses.click()
  await sheet.getByRole('button', { name: /^Suscripciones previstas/ }).click()
  const subscriptions = page.getByRole('tab', { name: /^Suscripciones/, selected: true })
  await expect(subscriptions).toBeFocused()
  const panel = page.getByRole('tabpanel', { name: /^Suscripciones/ })
  await expect(panel.getByRole('button', { name: /^Servicio mensual/ })).toBeVisible()
  await page.goBack()
  await expect(expenses).toHaveText(draft, { useInnerText: true })

  const saved = expectSyncCommand(page, budgetEntry)
  await section(page).getByRole('button', { name: 'Guardar' }).click()
  await saved
  await expect(section(page).getByRole('status')).toContainText('Guardado para abril')
})

test('abre el plan del año desde la fila de la categoría', async ({ page, tracker }) => {
  await tracker.goto()
  await tracker.openBudget()
  await section(page).getByRole('button', { name: 'Ver el año' }).click()
  await section(page)
    .getByRole('button', { name: /^Plan de Ocio para el año/ })
    .getByText('Ocio')
    .click()
  await expect(page.getByRole('dialog', { name: 'Ocio' })).toBeVisible()
})

test('lo gastado es una sola cifra, la de Inicio, también con lo fechado más adelante y sin límite', async ({
  page,
  tracker,
}) => {
  await tracker.goto()
  await editScenarioState(page, (state) => {
    const spend = (name: string, date: string, amount: number) => ({
      id: `e2e-${name}`,
      date,
      month: 3 as const,
      type: 'expense' as const,
      accountId: state.accounts[0].id,
      categoryId: state.categories.find((c) => c.kind === 'expense' && c.name === name)!.id,
      description: `e2e ${name}`,
      amount,
    })
    const salud = spend('Salud', '2026-03-30', 100)
    state.budgetCells = state.budgetCells.filter((cell) => cell.categoryId !== salud.categoryId)
    state.transactions = [
      ...state.transactions.filter((tx) => tx.type !== 'expense' || tx.month !== 3),
      spend('Ocio', '2026-03-05', 40),
      salud,
    ]
  })
  await expect(page.locator('#dashboard').getByText('140,00 €')).toBeVisible()

  await tracker.openBudget()
  await expect(section(page).getByRole('region', { name: 'Gastado en marzo' })).toContainText(
    '140,00 €',
  )
  await expect(section(page).getByRole('region', { name: 'Lo que queda este mes' })).toContainText(
    '140,00 €',
  )
})

test.describe('al cambiar de año', () => {
  test.use({ fixedTime: '2027-01-05T12:00:00Z' })

  test('en enero revisa diciembre y aplica los cambios al año nuevo', async ({ page, tracker }) => {
    await tracker.goto()
    await editScenarioState(page, (state) => {
      const ocio = state.categories.find((c) => c.kind === 'expense' && c.name === 'Ocio')!.id
      const expense = state.transactions.find((tx) => tx.type === 'expense')!
      state.budgetCells = [2026, 2027].flatMap((year) =>
        ALL_MONTHS.map((month) => ({ categoryId: ocio, year, month, amount: 100 })),
      )
      state.transactions = ([8, 9, 10, 11, 12] as const).map((month) => ({
        ...expense,
        id: `e2e-ocio-${month}`,
        date: `2026-${String(month).padStart(2, '0')}-05`,
        month,
        categoryId: ocio,
        amount: 150,
      }))
    })
    await tracker.openBudget()
    await expect(closingCard(page).getByText('Diciembre cerrado')).toBeVisible()
    await closingCard(page).getByRole('button', { name: 'Revisar' }).click()
    await expect(
      section(page).getByText('Los cambios se aplican de enero a diciembre de 2027.'),
    ).toBeVisible()
    await section(page).getByRole('button', { name: 'Aceptar la sugerencia para Ocio' }).click()
    await section(page).getByRole('button', { name: 'Aplicar', exact: true }).click()
    await expect(
      section(page).getByRole('status').filter({ hasText: 'Diciembre revisado' }),
    ).toBeVisible()

    const { budgetCells } = await readScenarioState(page)
    const amounts = (year: number) =>
      budgetCells.filter((cell) => cell.year === year).map((cell) => cell.amount)
    expect(amounts(2027)).toEqual(Array(12).fill(amounts(2027)[0]))
    expect(amounts(2027)[0]).toBeGreaterThan(100)
    expect(amounts(2026)).toEqual(Array(12).fill(100))
  })

  test('el alta abierta en Nochevieja conserva su fecha sin llamarla «Hoy»', async ({
    page,
    tracker,
  }) => {
    await page.clock.setFixedTime(new Date('2026-12-31T12:00:00Z'))
    await tracker.goto()
    await tracker.openEntrySheet()
    const sheet = page.getByRole('dialog', { name: 'Nuevo movimiento' })
    await expect(sheet.getByText('Hoy, 31 de diciembre')).toBeVisible()

    await page.clock.setFixedTime(new Date('2027-01-01T12:00:00Z'))
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(sheet.getByText('Jueves, 31 de diciembre')).toBeVisible()
    await expect(sheet.getByText(/Hoy/)).toHaveCount(0)
  })
})
