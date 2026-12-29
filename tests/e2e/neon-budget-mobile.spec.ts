import type { Page } from '@playwright/test'
import { seedHistory } from './budget-review'
import { test, expect } from './fixtures'
import { expectNotCut, expectOnScreen, useLargeText } from './pages/controls'
import { expectSyncCommand } from './pages/sync'
import { editScenarioState } from './seed-sync'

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
  await expect(section(page).getByRole('heading', { level: 1 })).toBeFocused()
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
  const rows = section(page).locator('[data-review-category]')
  const head = (index: number) => rows.nth(index).getByRole('button').first()
  await expect(head(0)).toHaveAttribute('aria-expanded', 'true')
  await rows
    .first()
    .getByRole('button', { name: /^Aceptar la sugerencia para/ })
    .click()
  await expect(head(0)).toHaveAttribute('aria-expanded', 'false')
  await expect(head(0)).not.toContainText('Por revisar')
  await expect(head(1)).toHaveAttribute('aria-expanded', 'true')
  // Down the list the page scrolls and leaves the next button under the finger: the second tap of
  // a double tap does not decide it.
  await rows
    .nth(1)
    .getByRole('button', { name: /^Aceptar la sugerencia para/ })
    .hover()
  await page.mouse.down({ clickCount: 2 })
  await page.mouse.up({ clickCount: 2 })
  await expect(head(1)).toContainText('Por revisar')
  await rows
    .nth(1)
    .getByRole('button', { name: /^Dejar el presupuesto/ })
    .press('Enter')
  await expect(head(1)).toContainText('Se queda en')
  await expect(head(2)).toBeFocused()

  // Choosing again what was chosen takes the decision back.
  await head(1).click()
  await rows
    .nth(1)
    .getByRole('button', { name: /^Dejar el presupuesto/ })
    .press('Enter')
  await expect(head(1)).toContainText('Por revisar')
  // An amount that is not one is not swapped for the suggested one.
  await rows
    .nth(1)
    .getByRole('button', { name: /^Otro importe/ })
    .click()
  const sheet = page.getByRole('dialog')
  await sheet.getByRole('button', { name: 'Subir' }).click()
  const amount = sheet.getByLabel('Nuevo presupuesto')
  await amount.fill('abc')
  await sheet.getByRole('button', { name: 'Listo' }).click()
  await expect(amount).toHaveAccessibleDescription('Escribe un importe de 0 o más.')
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(head(1)).toContainText('Por revisar')
  await expect(section(page).getByRole('status')).toHaveText(/^\d+ por revisar, sin cambios$/)
  await expect(apply).toBeEnabled()
  const saved = expectSyncCommand(page, budgetEntry)
  await apply.click()
  await saved
  await expect(
    section(page).getByRole('status').filter({ hasText: 'Febrero revisado' }),
  ).toBeVisible()
})

test('«Atrás» con la hoja de una categoría abierta conserva lo decidido', async ({
  page,
  tracker,
}) => {
  await tracker.goto()
  await seedHistory(page)
  await tracker.openBudget()
  await closingCard(page).getByRole('button', { name: 'Revisar' }).click()
  const rows = section(page).locator('[data-review-category]')
  const head = (index: number) => rows.nth(index).getByRole('button').first()
  await rows
    .first()
    .getByRole('button', { name: /^Dejar el presupuesto/ })
    .click()
  await rows
    .nth(1)
    .getByRole('button', { name: /^Otro importe/ })
    .click()
  const sheet = page.getByRole('dialog')
  await sheet.getByRole('button', { name: 'Subir' }).click()
  await sheet.getByLabel('Nuevo presupuesto').fill('987')

  await page.goBack()
  await expect(section(page)).toHaveCount(0)
  await page.goForward()

  await expect(head(0)).toContainText('Se queda en')
  await expect(head(1)).toContainText('987,00')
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
  const first = sheet.locator('[data-prepare-row]').first()
  await first.click()
  // The same sheet, now with the name of the category.
  const review = page.getByRole('dialog')
  await expect(review.getByRole('textbox', { name: /en abril$/ })).toBeFocused()
  for (const key of '75') await review.getByRole('button', { name: key, exact: true }).click()
  await review.getByRole('button', { name: 'Volver a Gastos' }).click()
  await expect(first).toContainText('75,00')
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

test('el año sin nada apuntado ofrece prepararlo en vez de una lista a cero', async ({
  page,
  tracker,
}) => {
  await tracker.goto()
  await editScenarioState(page, (state) => {
    const income = state.categories.find(({ kind }) => kind === 'income')!.id
    // Last year only the income was planned: its copy fills nothing in the expenses.
    state.budgetCells = [{ categoryId: income, year: 2025, month: 1, amount: 2000 }]
    state.transactions = state.transactions.filter(
      ({ type }) => type !== 'expense' && type !== 'income',
    )
  })
  await tracker.openBudget()
  const copy = section(page).getByRole('button', { name: 'Copiar el plan de 2025' })
  await expect(
    section(page).getByText('Aún no hay presupuesto de gastos para marzo.'),
  ).toBeVisible()
  await expect(copy).toHaveCount(0)
  await section(page)
    .getByRole('group', { name: 'Para hacer este mes' })
    .getByRole('button', { name: 'Ver el año' })
    .click()
  const plan = section(page).getByRole('button', { name: 'Plan de Ocio para el año' })
  await expect(section(page).getByText('Aún no hay presupuesto de gastos para 2026.')).toBeVisible()
  await expect(plan).toHaveCount(0)
  await section(page).getByRole('button', { name: 'Ingresos', exact: true }).click()
  await expect(copy).toBeVisible()
  await section(page).getByRole('button', { name: 'Gastos', exact: true }).click()
  await expect(copy).toHaveCount(0)
  await section(page).getByRole('button', { name: 'Preparar abril' }).click()
  await expect(
    section(page).getByRole('heading', { name: 'Presupuesto de abril', level: 1 }),
  ).toBeVisible()

  // The month in progress is not prepared: its limits are set category by category.
  await section(page).getByRole('button', { name: 'Este mes', exact: true }).click()
  await section(page)
    .getByRole('group', { name: 'Para hacer este mes' })
    .getByRole('button', { name: 'Ver el año' })
    .click()
  await section(page).getByRole('button', { name: 'Fijar límites' }).click()
  const hint = section(page).getByText('Toca una categoría para poner su límite.')
  await expect(hint).toBeVisible()
  await plan.click()
  const sheet = page.getByRole('dialog', { name: 'Ocio' })
  await sheet.getByRole('textbox', { name: 'Presupuesto de Ocio en marzo' }).fill('100')
  await sheet.getByRole('button', { name: 'Guardar plan' }).click()
  await expect(sheet).toBeHidden()
  await expect(hint).toHaveCount(0)
})

test('sin nada apuntado hasta el mes anterior no se ofrece revisarlo ni se compara con él', async ({
  page,
  tracker,
}) => {
  await tracker.goto()
  await editScenarioState(page, (state) => {
    state.transactions = state.transactions.filter(({ month }) => month === 3)
  })
  const chart = page
    .locator('#dashboard')
    .getByRole('slider', { name: /^Gasto acumulado de marzo/ })
  await expect(chart).toBeVisible()
  await expect(chart).not.toHaveAccessibleName(/febrero/)

  await tracker.openBudget()
  await expect(section(page).getByRole('button', { name: 'Preparar abril' })).toBeVisible()
  await expect(section(page).getByRole('button', { name: /Revisar febrero$/ })).toHaveCount(0)
  await expect(section(page).getByRole('region', { name: 'Gastado en marzo' })).not.toContainText(
    /febrero/i,
  )
})

test.describe('en diciembre', () => {
  test.use({ fixedTime: '2026-12-26T12:00:00Z' })

  test('la hoja de una categoría se abre con el mes en curso a la vista', async ({
    page,
    tracker,
  }) => {
    await tracker.goto()
    await tracker.openBudget()
    await section(page)
      .getByRole('group', { name: 'Para hacer este mes' })
      .getByRole('button', { name: 'Ver el año' })
      .click()
    await section(page).getByRole('button', { name: 'Plan de Ocio para el año' }).click()
    const months = page.getByRole('dialog', { name: 'Ocio' }).getByRole('textbox')
    await expect(months.last()).toHaveAccessibleName('Presupuesto de Ocio en diciembre')
    await expect(months.last()).toBeInViewport({ ratio: 1 })
  })
})

test('a 320 px con la letra al doble, los accesos del mes no se pisan ni se salen', async ({
  page,
  tracker,
}) => {
  await tracker.openBudget()
  await useLargeText(page)
  await expectNotCut(
    section(page).getByRole('group', { name: 'Para hacer este mes' }).getByRole('button'),
  )
})

test('a 320 px con la letra al doble, los tipos y las flechas de «El año» quedan en pantalla', async ({
  page,
  tracker,
}) => {
  await tracker.openBudget()
  await section(page).getByRole('button', { name: 'Ver el año' }).click()
  await useLargeText(page)
  await expect(section(page).getByRole('button', { name: 'Mes siguiente' })).toBeVisible()
  await expectOnScreen(section(page).getByRole('button'))

  await section(page).getByRole('listitem').getByRole('button').first().click()
  const plan = page.getByRole('dialog').locator('[id^="budget-plan-ref-"]')
  await expect(plan.filter({ hasText: 'en curso' })).toBeVisible()
  await expectNotCut(plan)
})

test('a 320 px, las cifras de siete dígitos se leen enteras en la categoría, en su plan y en «Revisar»', async ({
  page,
  tracker,
}) => {
  await tracker.goto()
  await seedHistory(page)
  await editScenarioState(page, (state) => {
    const { id: categoryId } = state.categories.find(({ kind }) => kind === 'expense')!
    for (const cell of state.budgetCells)
      if ([2, 3].includes(cell.month) && cell.categoryId === categoryId) cell.amount = 1234567.89
    state.transactions.push({
      ...state.transactions.find((tx) => tx.type === 'expense')!,
      id: 'e2e-obra',
      date: '2026-02-05',
      month: 2,
      categoryId,
      amount: 2345678.9,
    })
  })
  await tracker.openBudget()
  await page.setViewportSize({ width: 320, height: 690 })
  const sheet = page.getByRole('dialog')
  await section(page).locator('[data-budget-category="Comida"]').click()
  const totals = sheet.getByRole('definition')
  await expect(totals.last()).toContainText('2.34')
  await expectNotCut(totals.or(totals.locator('xpath=..')))
  const chart = sheet.getByRole('radiogroup', { name: /^Gasto mensual de Comida/ })
  const limit = await chart.getByText('1.234.567,89').boundingBox()
  const lastBar = await chart.getByRole('radio', { name: 'Diciembre' }).boundingBox()
  expect(lastBar!.x + lastBar!.width).toBeLessThanOrEqual(limit!.x)
  await page.keyboard.press('Escape')

  await section(page).getByRole('button', { name: 'Ver el año' }).click()
  await section(page).getByRole('button', { name: 'Plan de Comida para el año' }).click()
  const planned = sheet.locator('[data-budget-plan-figures]')
  await expect(planned).toContainText('2.47')
  await expectNotCut(planned.or(planned.getByRole('definition')))
  await expectNotCut(sheet.getByRole('textbox', { name: 'Presupuesto de Comida en febrero' }))
  await page.keyboard.press('Escape')

  await section(page).getByRole('button', { name: 'Este mes', exact: true }).click()
  await closingCard(page).getByRole('button', { name: 'Revisar' }).click()
  const figure = section(page).locator('[data-review-figure]')
  await expect(figure).toContainText('1.111.')
  await expectNotCut(figure)
  const total = await section(page).locator('[data-review-total]').boundingBox()
  const apply = await section(page).getByRole('button', { name: 'Aplicar' }).boundingBox()
  expect(total!.x + total!.width <= apply!.x || total!.y + total!.height <= apply!.y).toBe(true)
})
