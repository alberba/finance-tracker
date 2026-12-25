import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { expectSyncCommand } from './pages/sync'

/**
 * Objetivos (#441), desktop. The clock sits on 20 March 2026; the seed has no savings goals.
 */
test.use({ fixedTime: '2026-03-20T12:00:00Z' })

const section = (page: Page) => page.locator('#goals')
const column = (page: Page, name: string) => section(page).locator(`[data-goal-column="${name}"]`)
const goalPanel = (page: Page) => page.getByRole('dialog', { name: 'Nuevo objetivo' })

/** Creates a goal from «Nuevo objetivo» with a category of its own, and waits for it to sync. */
async function createGoal(page: Page, name: string, amount: string, when: string): Promise<void> {
  await section(page).getByRole('button', { name: 'Nuevo objetivo' }).click()
  const panel = goalPanel(page)
  await panel.getByLabel('Nombre').fill(name)
  await panel.getByLabel('Cuánto necesitas').fill(amount)
  await panel.getByRole('button', { name: when }).click()
  const created = expectSyncCommand(
    page,
    (command) =>
      command.action === 'create' && command.entityType === 'goal' && command.data.name === name,
  )
  await panel.getByRole('button', { name: 'Crear objetivo' }).click()
  await expect(panel).toBeHidden()
  await created
}

test.describe('Objetivos', () => {
  test('crea un objetivo y ve su progreso', { tag: '@smoke' }, async ({ page, tracker }) => {
    await tracker.openGoals()
    await expect(section(page).getByRole('heading', { name: 'Objetivos', level: 1 })).toBeVisible()
    await expect(section(page).locator('[data-empty-state]')).toBeVisible()

    await section(page).getByRole('button', { name: 'Nuevo objetivo' }).click()
    const panel = goalPanel(page)
    await panel.getByLabel('Nombre').fill('Viaje a Islandia')
    await panel.getByLabel('Cuánto necesitas').fill('3.600')
    await panel.getByRole('button', { name: '18 meses' }).click()
    // 3.600 € over 18 months.
    await expect(panel.getByText(/Apartar\s+200\s€\sal mes/)).toBeVisible()
    await panel.getByRole('button', { name: 'Cancelar' }).click()
    await expect(panel).toBeHidden()

    await createGoal(page, 'Viaje a Islandia', '3.600', '18 meses')
    const islandia = column(page, 'Viaje a Islandia')
    await expect(islandia.locator('[data-goal-percent]')).toHaveText('0 %')
    // 200 € a month from March 2026 arrives in September 2027, its deadline.
    await expect(islandia).toContainText('sep 2027')
    await expect(islandia.locator('[data-goal-verdict]')).toHaveText('Justo a tiempo')

    await tracker.reload()
    await tracker.openGoals()
    await expect(column(page, 'Viaje a Islandia').locator('[data-goal-verdict]')).toHaveText(
      'Justo a tiempo',
    )
    await expect(
      section(page).getByRole('region', { name: 'Objetivo seleccionado' }),
    ).toContainText('Viaje a Islandia')
  })

  test('aporta a un objetivo y ve el progreso al recargar', async ({ page, tracker }) => {
    await tracker.openGoals()
    await createGoal(page, 'Colchón', '1.000', '1 año')
    await expect(column(page, 'Colchón').locator('[data-goal-percent]')).toHaveText('0 %')

    // A saving in the goal's category is what it adds up.
    await tracker.openDashboard()
    await page.locator('#dashboard').getByRole('button', { name: 'Apuntar', exact: true }).click()
    const sheet = page.getByRole('dialog', { name: 'Nuevo movimiento' })
    await sheet.getByRole('radio', { name: 'Ahorro' }).click()
    await sheet.getByRole('textbox', { name: 'Importe' }).fill('250')
    await sheet.getByRole('button', { name: 'Categoría', exact: true }).click()
    const categories = sheet.getByRole('dialog', { name: 'Categoría', exact: true })
    const search = categories.getByRole('searchbox', { name: 'Buscar categoría' })
    await search.fill('zzzz')
    await expect(categories.getByRole('status')).toHaveText('No hay categorías que coincidan.')
    await search.fill('colchon')
    await search.press('ArrowDown')
    const option = categories.getByRole('button', { name: 'Colchón', exact: true })
    await expect(option).toBeFocused()
    await option.press('Enter')
    await expect(categories).toBeHidden()
    await sheet.getByLabel('Nota').fill('e2e-aportacion')
    const saved = expectSyncCommand(
      page,
      (command) =>
        command.action === 'create' &&
        command.entityType === 'transaction' &&
        command.data.description === 'e2e-aportacion',
    )
    await tracker.entrySaveButton.click()
    await expect(sheet).toBeHidden()
    await saved
    await tracker.openGoals()

    await expect(column(page, 'Colchón').locator('[data-goal-percent]')).toHaveText('25 %')
    await tracker.reload()
    await tracker.openGoals()
    await expect(column(page, 'Colchón').locator('[data-goal-percent]')).toHaveText('25 %')

    await tracker.openDashboard()
    await expect(page.locator('[data-dashboard-goals]')).toContainText(/Colchón\s*25\s%/)
    await page.locator('#dashboard').getByRole('button', { name: 'Apuntar', exact: true }).click()
    await sheet.getByRole('radio', { name: 'Ahorro' }).click()
    await sheet.getByRole('button', { name: 'Categoría', exact: true }).click()
    const recent = categories.getByRole('region', { name: 'Usadas recientemente' })
    await expect(recent.getByRole('button', { name: 'Colchón', exact: true })).toBeVisible()
  })

  test('una aportación con céntimos se lee como se guardó y no se ofrece quitarlos', async ({
    page,
    tracker,
  }) => {
    await tracker.openGoals()
    await createGoal(page, 'Colchón', '1.200', '1 año')
    const selected = section(page).getByRole('region', { name: 'Objetivo seleccionado' })
    await selected.getByRole('button', { name: 'Editar' }).click()
    await page.locator('input[name="goalMonthly"]').fill('100,50')
    const saved = expectSyncCommand(
      page,
      (command) =>
        command.action === 'update' &&
        command.entityType === 'goal' &&
        command.patch.monthlyAmount === 100.5,
    )
    await page.getByRole('button', { name: 'Guardar objetivo' }).click()
    await saved

    await expect(selected).toContainText(/100,50\s€/)
    await expect(selected.getByRole('button', { name: /^(Subir|Bajar) a/ })).toHaveCount(0)
  })

  test('ajusta la aportación con el teclado sin perder el foco al reordenarse', async ({
    page,
    tracker,
  }) => {
    await tracker.openGoals()
    await createGoal(page, 'Colchón', '1.200', '1 año')
    await createGoal(page, 'Coche', '1.200', '1 año')
    const goals = section(page).locator('[data-goal-column]')
    await expect(goals.first()).toContainText('Colchón')

    const slider = section(page).getByRole('slider', { name: 'Aportas al mes' })
    await slider.press('ArrowLeft')
    // Late now, it goes first and takes its panel along.
    await expect(goals.first()).toContainText('Coche')
    await expect(slider).toBeFocused()
  })
})

// The server dates the goal by its own clock: the page's is far ahead, so the goal is always older.
test.describe('Objetivos al pasar los meses', () => {
  test.use({ fixedTime: '2060-03-20T12:00:00Z' })

  test('el día 1 el mes aún cuenta, y pasado entero sin aportar sale tarde', async ({
    page,
    tracker,
  }) => {
    await tracker.openGoals()
    await createGoal(page, 'Colchón', '1.200', '1 año')
    const verdict = column(page, 'Colchón').locator('[data-goal-verdict]')

    await page.clock.setFixedTime(new Date('2060-04-01T12:00:00Z'))
    await tracker.reload()
    await tracker.openGoals()
    await expect(verdict).toHaveText('Justo a tiempo')

    await page.clock.setFixedTime(new Date('2060-05-01T12:00:00Z'))
    await tracker.reload()
    await tracker.openGoals()
    await expect(verdict).toHaveText('1 mes tarde')
  })

  test('en su mes límite ofrece la aportación que falta y, ya puesta, no la vuelve a ofrecer', async ({
    page,
    tracker,
  }) => {
    await tracker.openGoals()
    await createGoal(page, 'Colchón', '1.200', '1 año')

    await page.clock.setFixedTime(new Date('2061-03-10T12:00:00Z'))
    await tracker.reload()
    await tracker.openGoals()
    const selected = section(page).getByRole('region', { name: 'Objetivo seleccionado' })
    const saved = expectSyncCommand(
      page,
      (command) =>
        command.action === 'update' &&
        command.entityType === 'goal' &&
        command.patch.monthlyAmount === 1200,
    )
    await selected.getByRole('button', { name: /^Subir a 1\.200\s€$/ }).click()
    await saved

    // All of it this month arrives on time, with nothing left to change.
    await expect(column(page, 'Colchón').locator('[data-goal-verdict]')).toHaveText(
      'Justo a tiempo',
    )
    await expect(selected.getByRole('button', { name: 'Editar' })).toBeVisible()
    await expect(selected.getByRole('button', { name: /^(Subir|Bajar) a/ })).toHaveCount(0)
  })
})
