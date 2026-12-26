import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { expectWholeFigure } from './pages/controls'
import { expectSyncCommand } from './pages/sync'

/**
 * Objetivos in the mobile frame (#442), in the mobile
 * project. The clock sits on 20
 * March 2026; the seed has no savings goals. Figures are the view-model's unit
 * tests'; here, what the user does and what they get.
 */
test.use({ fixedTime: '2026-03-20T12:00:00Z' })

const section = (page: Page) => page.locator('#goals')
const goalPanel = (page: Page) => page.getByRole('dialog', { name: 'Nuevo objetivo' })

test.beforeEach(async ({ tracker }) => {
  await tracker.openGoals()
})

/** Creates a goal from the «Nuevo objetivo» sheet and waits for it to sync. */
async function createGoal(page: Page, name: string, amount: string, when: string): Promise<void> {
  await section(page).getByRole('button', { name: 'Nuevo objetivo' }).click()
  const panel = goalPanel(page)
  await expect(panel).toBeVisible()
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

test('reparte el ahorro entre los objetivos desde la hoja', async ({ page }) => {
  await createGoal(page, 'Colchón', '1.000', '1 año')
  // With one goal there is nothing to share.
  await expect(section(page).getByRole('button', { name: 'Repartir el ahorro' })).toBeHidden()
  await createGoal(page, 'Coche', '6.000', '2 años')

  await section(page).getByRole('button', { name: 'Repartir el ahorro' }).click()
  const panel = page.getByRole('dialog', { name: 'Repartir el ahorro' })
  await expect(panel).toBeVisible()
  const share = panel.getByRole('textbox', { name: 'Al mes para Colchón' })
  const before = Number((await share.inputValue()).replace(/\D/g, ''))
  await panel.getByRole('button', { name: 'Sumar 10 € a Colchón' }).click()
  await expect(share).toHaveValue(String(before + 10))

  await share.fill('12.345,67')
  await expectWholeFigure(share)

  const total = panel.getByRole('textbox', { name: 'Ahorras al mes' })
  const saving = await total.inputValue()
  await total.fill('abc')
  await panel.getByRole('button', { name: 'Guardar reparto' }).click()
  await expect(panel.getByRole('alert')).toHaveText('Escribe un importe de 0 o más.')
  await expect(total).toBeFocused()
  await expect(total).toHaveValue('abc')
  await total.fill(saving)
  await expect(panel.getByRole('alert')).toBeHidden()

  // What is no amount is refused where it was typed, and nothing is saved.
  await share.fill('1.2.3')
  await panel.getByRole('button', { name: 'Guardar reparto' }).click()
  await expect(panel.getByRole('alert')).toHaveText('Escribe un importe de 0 o más.')
  await expect(share).toBeFocused()
  await expect(share).toHaveValue('1.2.3')

  await share.fill('99,75')
  await expect(panel.getByRole('alert')).toBeHidden()
  const saved = expectSyncCommand(
    page,
    (command) =>
      command.action === 'update' &&
      command.entityType === 'goal' &&
      command.patch.monthlyAmount === 99.75,
  )
  await panel.getByRole('button', { name: 'Guardar reparto' }).click()
  await expect(panel).toBeHidden()
  await saved

  await section(page).getByRole('button', { name: 'Repartir el ahorro' }).click()
  await expect(share).toHaveValue('99,75')

  // Left empty, a goal gets nothing.
  await share.fill('')
  const emptied = expectSyncCommand(
    page,
    (command) =>
      command.action === 'update' &&
      command.entityType === 'goal' &&
      command.patch.monthlyAmount === 0,
  )
  await panel.getByRole('button', { name: 'Guardar reparto' }).click()
  await expect(panel).toBeHidden()
  await emptied
})
