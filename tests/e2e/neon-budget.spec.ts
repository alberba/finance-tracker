import type { Page } from '@playwright/test'
import { ALL_MONTHS, type Month } from '../../src/lib/month'
import { seedHistory } from './budget-review'
import { test, expect } from './fixtures'
import type { FinanceTrackerPage } from './pages/FinanceTrackerPage'
import { blockSyncApi, breakLocalWrites, expectSyncCommand } from './pages/sync'
import { editScenarioState, readScenarioState, syncTestHeaders } from './seed-sync'

/**
 * Presupuesto (#433), desktop. The clock sits on 20 March 2026, the newest month of the seed.
 */
test.use({ fixedTime: '2026-03-20T12:00:00Z' })

const section = (page: Page) => page.locator('#budget')
const card = (page: Page, category: string) =>
  section(page).locator(`[data-budget-category="${category}"]`)
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Nuevo movimiento' })

/** Leaves one category with no budget and a single March expense. */
async function resetCategory(
  page: Page,
  tracker: FinanceTrackerPage,
  category: string,
  { plan = 0, spent = 0 }: { plan?: number; spent?: number },
): Promise<void> {
  await tracker.goto()
  await editScenarioState(page, (state) => {
    const categoryId =
      state.categories.find((c) => c.kind === 'expense' && c.name === category)?.id ?? null
    if (categoryId) {
      state.budgetCells = [
        ...state.budgetCells.filter((cell) => cell.categoryId !== categoryId),
        ...Array.from({ length: 12 }, (_, index) => ({
          categoryId,
          year: state.year,
          month: (index + 1) as Month,
          amount: plan,
        })),
      ]
    }
    state.transactions = state.transactions.filter(
      (tx) => !(tx.type === 'expense' && tx.categoryId === categoryId),
    )
    if (spent) {
      state.transactions.push({
        id: `e2e-${category}`,
        date: '2026-03-05',
        month: 3 as Month,
        type: 'expense',
        accountId: state.accounts[0].id,
        categoryId,
        description: `e2e ${category}`,
        amount: spent,
      })
    }
  })
  await tracker.openBudget()
}

test.describe('Presupuesto', () => {
  test(
    'fija el límite de una categoría y ve su progreso y lo que queda',
    { tag: '@smoke' },
    async ({ page, tracker }) => {
      await resetCategory(page, tracker, 'Salud', { spent: 30 })
      await expect(card(page, 'Salud')).toHaveCount(0)
      await expect(section(page).getByText('Sin presupuesto este mes: Salud')).toBeVisible()

      await section(page).getByRole('button', { name: 'Ver el año' }).click()
      await expect(section(page).getByRole('heading', { name: 'El año', level: 1 })).toBeVisible()
      await setLimit(page, 'Salud', 'marzo', '1.250')

      await section(page)
        .getByRole('button', { name: /Este mes/ })
        .click()
      await expect(card(page, 'Salud').locator('[data-budget-left]')).toHaveText('1.220,00 €')
      // A category on track carries no status: only what goes off it does.
      await expect(card(page, 'Salud').locator('[data-budget-status]')).toHaveCount(0)

      await tracker.reload()
      await tracker.openBudget()
      await expect(card(page, 'Salud').locator('[data-budget-left]')).toHaveText('1.220,00 €')

      await card(page, 'Salud').click()
      const detail = page.getByRole('dialog', { name: 'Salud' })
      await expect(detail.getByText('Marzo')).toBeVisible()
      await expect(detail.getByText('quedan 1.220,00 €')).toBeVisible()
    },
  )

  test('ve una categoría pasada de límite tras apuntar un gasto', async ({ page, tracker }) => {
    await resetCategory(page, tracker, 'Regalo', { plan: 20 })
    await expect(card(page, 'Regalo').locator('[data-budget-left]')).toHaveText('20,00 €')

    await tracker.openDashboard()
    await page.locator('#dashboard').getByRole('button', { name: 'Apuntar', exact: true }).click()
    await expect(sheet(page)).toBeVisible()
    await sheet(page).getByRole('textbox', { name: 'Importe' }).fill('25')
    await sheet(page).getByRole('button', { name: 'Categoría', exact: true }).click()
    await sheet(page)
      .getByRole('dialog', { name: 'Categoría', exact: true })
      .getByRole('button', { name: 'Regalo', exact: true })
      .click()
    await sheet(page).getByLabel('Nota').fill('Regalo de cumpleaños')
    const saved = expectSyncCommand(
      page,
      (command) =>
        'entityType' in command &&
        command.entityType === 'transaction' &&
        command.action === 'create',
    )
    await tracker.entrySaveButton.click()
    await saved
    await tracker.openBudget()

    await expect(card(page, 'Regalo').locator('[data-budget-status]')).toHaveText('Pasado')
    await expect(card(page, 'Regalo').locator('[data-budget-left]')).toHaveText('−5,00 €')
  })

  test('deshacer la revisión respeta el límite cambiado después a mano', async ({
    page,
    tracker,
  }) => {
    await resetCategory(page, tracker, 'Regalo', { plan: 100 })
    await seedHistory(page)
    await tracker.openBudget()
    await section(page)
      .getByRole('button', { name: /Revisar febrero$/ })
      .click()
    await section(page)
      .getByRole('group', { name: 'Qué hacer con el presupuesto de Regalo' })
      .getByRole('button', { name: 'Subir' })
      .click()
    await section(page).getByRole('textbox', { name: 'Nuevo presupuesto' }).fill('160')
    const isBudgetEntry = (command: object) =>
      'entityType' in command && command.entityType === 'budgetEntry'
    const applied = expectSyncCommand(page, isBudgetEntry, 10)
    await section(page).getByRole('button', { name: 'Aplicar cambios' }).click()
    await applied

    await section(page).getByRole('button', { name: 'Este mes' }).click()
    await section(page).getByRole('button', { name: 'Ver el año' }).click()
    await setLimit(page, 'Regalo', 'diciembre', '400')
    await section(page)
      .getByRole('button', { name: /Este mes/ })
      .click()
    const undone = expectSyncCommand(page, isBudgetEntry, 9)
    await section(page).getByRole('button', { name: 'Deshacer la revisión de febrero' }).click()
    await undone

    await tracker.reload()
    await tracker.openBudget()
    await section(page).getByRole('button', { name: 'Ver el año' }).click()
    const limit = (month: string) =>
      section(page).getByRole('button', { name: `Presupuesto de Regalo en ${month}`, exact: true })
    await expect(limit('noviembre')).toContainText('100')
    await expect(limit('diciembre')).toContainText('400')
  })

  test('un importe no válido al revisar no cuenta como decidido y dice por qué', async ({
    page,
    tracker,
  }) => {
    await resetCategory(page, tracker, 'Regalo', { plan: 100 })
    await seedHistory(page)
    await tracker.openBudget()
    await section(page)
      .getByRole('button', { name: /Revisar febrero$/ })
      .click()
    const card = (category: string) =>
      section(page)
        .getByRole('listitem')
        .filter({ has: page.getByRole('heading', { name: category, exact: true }) })
    const summary = section(page).getByRole('complementary')
    await card('Regalo').getByRole('button', { name: 'Subir' }).click()
    const amount = card('Regalo').getByRole('textbox', { name: 'Nuevo presupuesto' })
    await amount.fill('abc')
    await expect(summary.getByText(/^0 de \d+ revisadas/)).toBeVisible()
    await amount.blur()
    await expect(amount).toHaveAccessibleDescription('Escribe un importe de 0 o más.')

    // With another change to apply, it goes back to the field instead of leaving it out.
    await card('Ocio').getByRole('button', { name: 'Subir' }).click()
    await expect(summary.getByText(/^1 de \d+ revisadas/)).toBeVisible()
    await section(page).getByRole('button', { name: 'Aplicar cambios' }).click()
    await expect(amount).toBeFocused()
    await expect(summary.getByRole('status')).toHaveCount(0)
  })

  test('mirar «Este mes» a mitad de preparar no pierde lo escrito', async ({ page, tracker }) => {
    await resetCategory(page, tracker, 'Regalo', { plan: 100 })
    const prepare = section(page).getByRole('button', { name: /Preparar abril$/ })
    await prepare.click()
    const amount = section(page).getByRole('textbox', { name: 'Regalo en abril, en euros' })
    await amount.fill('175')

    await section(page).getByRole('button', { name: 'Este mes' }).click()
    await prepare.click()

    await expect(amount).toHaveValue('175')
  })

  test('un presupuesto que no se pudo guardar no se da por guardado y se puede reintentar', async ({
    page,
    tracker,
  }) => {
    await resetCategory(page, tracker, 'Regalo', { plan: 100 })
    await section(page)
      .getByRole('button', { name: /Preparar abril$/ })
      .click()
    const amount = section(page).getByRole('textbox', { name: 'Regalo en abril, en euros' })
    await amount.fill('175')
    const save = section(page).getByRole('button', { name: 'Guardar presupuesto' })
    const confirmation = section(page).getByText('Guardado para abril.')

    const notice = page.locator('#toast')
    const expectNotSaved = async () => {
      // The text stays after the notice hides: emptied, only a new one fills it again.
      await expect(notice).toHaveText('No se pudo guardar el presupuesto. Inténtalo de nuevo.')
      await notice.evaluate((toast) => (toast.textContent = ''))
    }
    const restore = await breakLocalWrites(page)
    await save.click()
    await expectNotSaved()
    await expect(confirmation).toHaveCount(0)
    await expect(amount).toHaveValue(/^175/)

    await restore()
    const saved = expectSyncCommand(
      page,
      (command) => 'entityType' in command && command.entityType === 'budgetEntry',
    )
    await save.click()
    await saved
    await expect(confirmation).toBeVisible()

    await tracker.reload()
    await tracker.openBudget()
    await section(page).getByRole('button', { name: 'Ver el año' }).click()
    const cell = 'Presupuesto de Regalo en abril'
    const limit = section(page).getByRole('button', { name: cell, exact: true })
    await expect(limit).toContainText('175')

    await breakLocalWrites(page)
    await limit.click()
    const field = section(page).getByRole('textbox', { name: cell, exact: true })
    await field.fill('190')
    await field.press('Enter')
    await expectNotSaved()
    await expect(field).toHaveValue('190')
    await field.press('Escape')
    await expect(limit).toContainText('175')

    await section(page).getByRole('button', { name: 'Plan de Regalo para el año' }).click()
    const panel = page.getByRole('dialog', { name: 'Regalo' })
    const december = panel.getByRole('textbox', { name: 'Presupuesto de Regalo en diciembre' })
    await december.fill('250')
    await panel.getByRole('button', { name: 'Guardar plan' }).click()
    await expectNotSaved()
    await expect(december).toHaveValue('250')
  })

  test('enseña al pasar o enfocar lo que en reposo repite o sobra', async ({ page, tracker }) => {
    await resetCategory(page, tracker, 'Regalo', { plan: 100 })
    await seedHistory(page)
    await tracker.openBudget()
    await section(page)
      .getByRole('button', { name: /Preparar abril$/ })
      .click()
    const useAverage = section(page).getByRole('button', { name: /^Usar la media .* en Regalo$/ })
    await expect(useAverage).toHaveCSS('opacity', '0')
    await section(page).getByRole('textbox', { name: 'Regalo en abril, en euros' }).focus()
    await expect(useAverage).toHaveCSS('opacity', '1')
    // It leaves once used: the focus stays in the row, with its controls in sight.
    await useAverage.press('Enter')
    await expect(useAverage).toHaveCount(0)
    await expect(section(page).getByRole('button', { name: /^Restar .* a Regalo$/ })).toBeFocused()

    await section(page).getByRole('button', { name: 'Este mes' }).click()
    await section(page).getByRole('button', { name: 'Ver el año' }).click()
    await setLimit(page, 'Regalo', 'junio', '1250,55')
    const limit = (month: string) =>
      section(page).getByRole('button', { name: `Presupuesto de Regalo en ${month}`, exact: true })
    for (const month of ['enero', 'junio', 'julio'])
      await expect(limit(month)).toHaveCSS('opacity', '1')
    await expect(limit('mayo')).toHaveCSS('opacity', '0')
    await expect(
      section(page).getByRole('cell', { name: /de 100,00 € presupuestados.*en mayo/ }),
    ).toHaveCount(1)
    await limit('mayo').hover()
    await expect(limit('mayo')).toHaveCSS('opacity', '1')

    await limit('junio').click()
    const field = section(page).getByRole('textbox', { name: 'Presupuesto de Regalo en junio' })
    await expect(field).toHaveValue('1250,55')
    expect(await field.evaluate((input) => input.scrollWidth - input.clientWidth)).toBe(0)
    await field.press('Escape')
    await expect(limit('junio')).toBeFocused()
  })

  test('en «El año», las cifras de siete dígitos no pisan las del mes vecino', async ({
    page,
    tracker,
  }) => {
    // Narrow enough to need both: smaller figures and a grid that scrolls.
    await page.setViewportSize({ width: 1180, height: 945 })
    await tracker.goto()
    await editScenarioState(page, (state) => {
      const { id: categoryId } = state.categories.find(({ name }) => name === 'Comida')!
      for (const cell of state.budgetCells)
        if (cell.categoryId === categoryId) cell.amount = 9876540 + cell.month
      const expense = state.transactions.find((tx) => tx.type === 'expense')!
      for (const month of [1, 2, 3] as const)
        state.transactions.push({
          ...expense,
          id: `e2e-obra-${month}`,
          date: `2026-0${month}-05`,
          month,
          categoryId,
          amount: 8888888,
        })
    })
    await tracker.openBudget()
    await section(page).getByRole('button', { name: 'Ver el año' }).click()
    const row = section(page)
      .getByRole('row')
      .filter({ has: page.getByRole('button', { name: 'Plan de Comida para el año' }) })
    await expect(row).toContainText('8.889.')
    // The amount and its limit as they are drawn: a text may stick out of the cell that holds it.
    const gaps = await row.getByRole('cell').evaluateAll((cells) => {
      const boxes = cells.map((cell) => {
        const amount = document.createRange()
        amount.selectNodeContents(cell.querySelector('span')!)
        const drawn = [amount, ...cell.querySelectorAll('button')].map((item) =>
          item.getBoundingClientRect(),
        )
        return {
          left: Math.min(...drawn.map((box) => box.left)),
          right: Math.max(...drawn.map((box) => box.right)),
        }
      })
      return boxes.slice(1).map((box, index) => box.left - boxes[index].right)
    })
    expect(gaps).toHaveLength(12)
    expect(Math.min(...gaps)).toBeGreaterThan(0)
  })

  test('planifica los doce meses de una categoría desde su panel', async ({ page, tracker }) => {
    await tracker.openBudget()
    await section(page).getByRole('button', { name: 'Ver el año' }).click()

    const legend = section(page).getByRole('button', { name: 'Cómo se lee' })
    await legend.click()
    await expect(section(page).getByRole('dialog', { name: 'Cómo se lee' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(legend).toBeFocused()

    await section(page).getByRole('button', { name: 'Plan de Ocio para el año' }).click()

    const panel = page.getByRole('dialog', { name: 'Ocio' })
    await expect(panel.getByText('Plan de 2026 · Gastos')).toBeVisible()
    await panel.getByRole('textbox', { name: 'Presupuesto de Ocio en diciembre' }).fill('250')
    await panel.getByRole('textbox', { name: 'Presupuesto de Ocio en noviembre' }).fill('abc')
    await expect(panel.getByRole('button', { name: 'Guardar plan' })).toBeDisabled()
    await panel.getByRole('textbox', { name: 'Presupuesto de Ocio en noviembre' }).fill('140,5')
    const saved = expectSyncCommand(
      page,
      (command) => 'entityType' in command && command.entityType === 'budgetEntry',
      2,
    )
    await panel.getByRole('button', { name: 'Guardar plan' }).click()
    await saved
    await expect(panel).toBeHidden()

    await tracker.reload()
    await tracker.openBudget()
    await section(page).getByRole('button', { name: 'Ver el año' }).click()
    await expect(
      section(page).getByRole('button', { name: 'Presupuesto de Ocio en diciembre', exact: true }),
    ).toContainText('250')
  })
})

test.describe('Presupuesto al cambiar de año', () => {
  test.use({ fixedTime: '2027-01-05T12:00:00Z' })

  test('copia sin conexión el plan del año anterior, con su pico en su mes, y se puede deshacer', async ({
    page,
    tracker,
  }) => {
    await tracker.goto()
    await editScenarioState(page, (state) => {
      const ocio = state.categories.find((c) => c.kind === 'expense' && c.name === 'Ocio')!.id
      const december = state.budgetCells.find((c) => c.categoryId === ocio && c.month === 12)!
      december.amount = 321
    })
    const reconnect = await blockSyncApi(page)
    await tracker.openBudget()
    const copy = section(page).getByRole('button', { name: 'Copiar el plan de 2026' })
    await copy.click()
    await expect(card(page, 'Ocio').locator('[data-budget-left]')).toHaveText('50,00 €')

    const undo = section(page).getByRole('button', { name: 'Deshacer' })
    const restore = await breakLocalWrites(page)
    await undo.click()
    await expect(section(page).getByText('No se pudo deshacer la copia')).toBeVisible()
    await expect(card(page, 'Ocio')).toBeVisible()
    await restore()
    await undo.click()
    await expect(card(page, 'Ocio')).toHaveCount(0)
    await copy.click()
    await expect(card(page, 'Ocio')).toBeVisible()

    await reconnect()
    const state = await readScenarioState(page)
    const plan = (year: number, month: number) =>
      Object.fromEntries(
        state.budgetCells
          .filter((cell) => cell.year === year && cell.month === month && cell.amount > 0)
          .map((cell) => [cell.categoryId, cell.amount]),
      )
    expect(Object.values(plan(2027, 12))).toContain(321)
    for (const month of ALL_MONTHS) expect(plan(2027, month)).toEqual(plan(2026, month))

    await tracker.reload()
    await tracker.openBudget()
    await expect(card(page, 'Ocio').locator('[data-budget-left]')).toHaveText('50,00 €')
    await expect(copy).toHaveCount(0)
  })
})

test.describe('Presupuesto en diciembre', () => {
  test.use({ fixedTime: '2026-12-20T12:00:00Z' })

  const seedOcio = (page: Page) =>
    editScenarioState(page, (state) => {
      const ocio = state.categories.find((c) => c.kind === 'expense' && c.name === 'Ocio')!.id
      state.budgetCells = ALL_MONTHS.map((month) => ({
        categoryId: ocio,
        year: 2026,
        month,
        amount: 100,
      }))
    })
  const ocioIn = async (page: Page, year: number) => {
    const { categories, budgetCells } = await readScenarioState(page)
    const ocio = categories.find((c) => c.kind === 'expense' && c.name === 'Ocio')!.id
    return ALL_MONTHS.map(
      (month) =>
        budgetCells.find((c) => c.categoryId === ocio && c.year === year && c.month === month)
          ?.amount ?? 0,
    )
  }
  const prepareJanuary = async (page: Page, amount: string) => {
    await section(page).getByRole('button', { name: 'Preparar enero' }).click()
    await expect(
      section(page).getByRole('heading', { name: 'Presupuesto de enero', level: 1 }),
    ).toBeVisible()
    const field = section(page).getByRole('textbox', { name: 'Ocio en enero, en euros' })
    // It starts from December's plan, not from the average.
    await expect(field).toHaveValue('100')
    await field.fill(amount)
    await section(page).getByRole('button', { name: 'Guardar presupuesto' }).click()
  }

  test('preparar enero no pisa lo que ya puso otro dispositivo', async ({
    page,
    tracker,
    testUserEmail,
  }) => {
    await tracker.goto()
    await seedOcio(page)
    await tracker.openBudget()
    const { categories } = await readScenarioState(page)
    const reconnect = await blockSyncApi(page)
    await prepareJanuary(page, '135')

    const other = await page.request.post('/api/sync', {
      headers: await syncTestHeaders(page.request, testUserEmail),
      data: {
        commands: [
          {
            commandId: 'otro-dispositivo-enero',
            action: 'create',
            entityType: 'budgetEntry',
            data: {
              id: 'otro-enero',
              categoryId: categories.find((c) => c.kind === 'expense' && c.name === 'Ocio')!.id,
              year: 2027,
              month: 1,
              amount: 200,
              currency: 'EUR',
            },
          },
        ],
      },
    })
    expect(other.ok(), await other.text()).toBe(true)
    await reconnect()
    await tracker.reload()

    expect(await ocioIn(page, 2027)).toEqual([200, ...Array(11).fill(0)])
  })
})

async function setLimit(page: Page, category: string, month: string, value: string) {
  const saved = expectSyncCommand(
    page,
    (command) => 'entityType' in command && command.entityType === 'budgetEntry',
  )
  const name = `Presupuesto de ${category} en ${month}`
  await section(page).getByRole('button', { name, exact: true }).click()
  const input = section(page).getByRole('textbox', { name, exact: true })
  await input.fill(value)
  await input.press('Enter')
  await saved
}
