import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { expectItemsFit, expectNotCut, expectOnScreen, useLargeText } from './pages/controls'
import { expectSyncCommand } from './pages/sync'
import { editScenarioState, readScenarioState } from './seed-sync'
import type { RecurringRule } from '../../src/scripts/types'

/**
 * Recorridos del dashboard en el marco móvil (#430), en el proyecto
 * móvil. Las cifras las
 * prueba el unit del view-model; aquí, lo que hace el usuario y lo que obtiene.
 */
test.use({ fixedTime: '2026-07-10T10:00:00' })

const dashboard = (page: Page) => page.locator('#dashboard')
const left = (page: Page) => dashboard(page).locator('[data-dashboard-left]')
const pendingSheet = (page: Page) => page.getByRole('dialog', { name: 'Por confirmar' })

/** «1.233,55 €» → 1233.55 */
function amountOf(text: string): number {
  return Number(
    text
      .replace(/[^\d,−-]/g, '')
      .replace('−', '-')
      .replace(',', '.'),
  )
}

async function addMonthlyRules(page: Page, rules: Array<[string, string, number]>): Promise<void> {
  await editScenarioState(page, (state) => {
    for (const [id, description, amount] of rules) {
      state.recurringRules.push({
        id,
        type: 'expense',
        accountId: state.accounts[0].id,
        categoryId: state.categories.find((c) => c.kind === 'expense')!.id,
        description,
        amount,
        frequency: 'monthly',
        interval: 1,
        startDate: '2026-07-01',
        endDate: null,
        active: true,
        lastExecutionDate: null,
        nextOccurrenceDate: '2026-07-01',
      } satisfies RecurringRule)
    }
  })
}

test('confirma un pendiente desde la hoja «Por confirmar» de la cifra', async ({
  page,
  tracker,
}) => {
  await addMonthlyRules(page, [
    ['rent-rule', 'Alquiler', 900],
    ['gym-rule', 'Gimnasio', 39.9],
  ])
  await tracker.reload()
  const before = amountOf(await left(page).innerText())

  await dashboard(page)
    .getByRole('button', { name: /por confirmar$/ })
    .click()
  await expect(pendingSheet(page).locator('[data-pending-item]')).toHaveCount(2)

  const confirmed = expectSyncCommand(
    page,
    (command) =>
      command.action === 'update' &&
      command.entityType === 'pendingMovement' &&
      command.patch.status === 'confirmed',
  )
  await pendingSheet(page)
    .getByRole('button', { name: /^Revisar Alquiler/ })
    .click()
  await page
    .getByRole('dialog', { name: 'Alquiler' })
    .getByRole('button', { name: 'Confirmar' })
    .click()
  await confirmed

  await expect(pendingSheet(page).locator('[data-pending-item]')).toHaveCount(1)
  await expect(page.locator('[data-pending-trigger]')).toHaveAccessibleName(
    'Por confirmar, 1 pendiente',
  )
  await expect.poll(async () => amountOf(await left(page).innerText())).toBeCloseTo(before - 900, 2)

  await tracker.reload()
  const state = await readScenarioState(page)
  const statusOf = (description: string) =>
    state.pendingMovements.find((item) => item.description === description)?.status
  expect(statusOf('Alquiler')).toBe('confirmed')
  expect(statusOf('Gimnasio')).toBe('pending')
})

test('deslizar un pendiente lo salta, «Deshacer» lo recupera, y flojo deja el botón de confirmar', async ({
  page,
  tracker,
}) => {
  await addMonthlyRules(page, [
    ['rent-rule', 'Alquiler', 900],
    ['gym-rule', 'Gimnasio', 39.9],
  ])
  await tracker.reload()
  await tracker.pendingTrigger.click()

  await tracker.swipePending('Alquiler', 'left', 'long')
  await expect(tracker.pendingItems).toHaveCount(1)
  await tracker.pendingSheet.getByRole('button', { name: 'Deshacer' }).click()
  await expect(tracker.pendingItems).toHaveCount(2)

  await tracker.swipePending('Gimnasio', 'right', 'soft')
  await tracker.pendingItems.getByRole('button', { name: 'Confirmar Gimnasio' }).click()
  await expect(tracker.pendingItems).toHaveCount(1)
  await tracker.waitForSync()

  await tracker.reload()
  const { pendingMovements } = await readScenarioState(page)
  expect(
    Object.fromEntries(pendingMovements.map((item) => [item.description, item.status])),
  ).toEqual({ Alquiler: 'pending', Gimnasio: 'confirmed' })
})

test('con la letra ampliada, las pestañas, los totales del mes, los movimientos y la barra inferior caben', async ({
  page,
  tracker,
}) => {
  await editScenarioState(page, (state) => {
    state.transactions.push({
      id: 'market',
      date: '2026-07-08',
      month: 7,
      type: 'expense',
      accountId: state.accounts[0].id,
      categoryId: state.categories.find((c) => c.kind === 'expense')!.id,
      description: 'Supermercado Norte',
      amount: 1240.85,
    })
  })
  await tracker.openDashboard()
  await useLargeText(page)
  await expectItemsFit(dashboard(page).getByRole('navigation', { name: 'Cifras del inicio' }), 3)
  await expectItemsFit(dashboard(page).getByRole('list', { name: 'Entradas y salidas del mes' }), 3)
  const lists = dashboard(page).getByRole('tablist', { name: 'Listas del inicio' })
  await expectItemsFit(lists, 3)
  await expectNotCut(
    dashboard(page)
      .getByRole('list', { name: 'Movimientos recientes' })
      .locator('[data-recent-name]'),
  )
  const sections = page.getByRole('navigation', { name: 'Navegación principal' })
  const widths = await sections
    .getByRole('button')
    .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().width))
  expect(widths).toHaveLength(4)
  expect(Math.min(...widths)).toBeGreaterThanOrEqual(44)
  // Scrolled, the bar's figure stays clear of its buttons.
  await page.evaluate(() => window.scrollTo(0, 400))
  await expect(page.locator('[data-bar-figure="shown"]')).toBeVisible()
  const pending = await page.locator('[data-pending-trigger]').boundingBox()
  const figure = await page.locator('[data-bar-left]').boundingBox()
  expect(figure!.x + figure!.width).toBeLessThanOrEqual(pending!.x)
  await useLargeText(page, 130, 390)
  await expectItemsFit(lists, 3)
})

test('a 320 px, las entradas y salidas de siete cifras quedan en pantalla', async ({
  page,
  tracker,
}) => {
  await editScenarioState(page, (state) => {
    for (const type of ['income', 'expense', 'investment'] as const) {
      const tx = state.transactions.find((candidate) => candidate.type === type)!
      Object.assign(tx, { date: '2026-07-08', month: 7, amount: 1234567.89 })
    }
  })
  await page.setViewportSize({ width: 320, height: 690 })
  await tracker.openDashboard()
  const flows = dashboard(page).getByRole('list', { name: 'Entradas y salidas del mes' })
  await expect(flows.getByText('1.234.567,89 €')).toHaveCount(3)
  await expectOnScreen(flows.getByRole('listitem'))
})
