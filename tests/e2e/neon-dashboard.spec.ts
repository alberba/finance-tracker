import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { expectSyncCommand } from './pages/sync'
import { editScenarioState, readScenarioState } from './seed-sync'
import type { RecurringRule } from '../../src/scripts/types'

/**
 * Recorridos del dashboard (#429). Las cifras y estados del bloque los prueba el
 * unit del view-model; aquí, lo que hace el usuario y lo que obtiene.
 */
test.use({ fixedTime: '2026-07-10T10:00:00' })
test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
})

const dashboard = (page: Page) => page.locator('#dashboard')
const card = (page: Page, name: string) =>
  dashboard(page).getByRole('region', { name, exact: true })

/** «1.233,55 €» → 1233.55 */
function amountOf(text: string): number {
  return Number(
    text
      .replace(/[^\d,−-]/g, '')
      .replace('−', '-')
      .replace(',', '.'),
  )
}

test('apuntar un gasto desde «Apuntar» baja «Te quedan» ese importe', async ({ page, tracker }) => {
  const left = dashboard(page).locator('[data-dashboard-left]')
  const before = amountOf(await left.innerText())

  await dashboard(page).getByRole('button', { name: 'Apuntar', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Nuevo movimiento' })
  await sheet.getByRole('textbox', { name: 'Importe' }).fill('12,34')
  await sheet.getByLabel('Nota').fill('Café del dashboard')
  const created = expectSyncCommand(
    page,
    (command) => command.action === 'create' && command.entityType === 'transaction',
  )
  await tracker.entrySaveButton.click()
  await created

  await expect.poll(async () => amountOf(await left.innerText())).toBeCloseTo(before - 12.34, 2)
  await expect(card(page, 'Movimientos').getByText('Café del dashboard')).toBeVisible()

  await tracker.reload()
  await expect.poll(async () => amountOf(await left.innerText())).toBeCloseTo(before - 12.34, 2)
})

test('confirma un pendiente uno a uno y luego todos a la vez', async ({ page, tracker }) => {
  await editScenarioState(page, (state) => {
    const rule = (id: string, description: string, amount: number, day: string): RecurringRule => ({
      id,
      type: 'expense',
      accountId: state.accounts[0].id,
      categoryId: state.categories.find((c) => c.kind === 'expense')!.id,
      description,
      amount,
      frequency: 'monthly',
      interval: 1,
      startDate: `2026-07-${day}`,
      endDate: null,
      active: true,
      lastExecutionDate: null,
      nextOccurrenceDate: `2026-07-${day}`,
    })
    state.recurringRules.push(
      rule('rent-rule', 'Alquiler', 900, '01'),
      rule('gym-rule', 'Gimnasio', 39.9, '03'),
      rule('music-rule', 'Música', 9.99, '05'),
    )
  })
  await tracker.reload()

  const pending = card(page, 'Por confirmar')
  await expect(pending.getByRole('listitem').first()).toBeVisible()

  const isConfirmation = (command: Parameters<Parameters<typeof expectSyncCommand>[1]>[0]) =>
    command.action === 'update' &&
    command.entityType === 'pendingMovement' &&
    command.patch.status === 'confirmed'

  // The compact card only displays rows that fit. Confirm one visible item
  // before checking that the bulk action also handles items outside the list.
  const confirmFirst = pending.getByRole('button', { name: /^Confirmar (?!todo$)/ }).first()
  const confirmedLabel = await confirmFirst.getAttribute('aria-label')
  const one = expectSyncCommand(page, isConfirmation)
  await confirmFirst.click()
  await one
  await expect(pending.getByRole('button', { name: confirmedLabel!, exact: true })).toHaveCount(0)

  const rest = expectSyncCommand(page, isConfirmation, 2)
  await pending.getByRole('button', { name: 'Confirmar todo' }).click()
  await rest
  await expect(pending.getByText('Nada por confirmar.', { exact: false })).toBeVisible()

  await tracker.reload()
  await expect(
    card(page, 'Por confirmar').getByText('Nada por confirmar.', { exact: false }),
  ).toBeVisible()
  const state = await readScenarioState(page)
  // Our pendings hang off the rules added above, by their server ids (#613).
  const ourRuleIds = new Set(
    state.recurringRules
      .filter((rule) => ['Alquiler', 'Gimnasio', 'Música'].includes(rule.description))
      .map((rule) => rule.id),
  )
  const ours = state.pendingMovements.filter((item) => ourRuleIds.has(item.ruleId))
  expect(ours.map((item) => item.status)).toEqual(['confirmed', 'confirmed', 'confirmed'])
  const created = new Set(ours.map((item) => item.transactionId))
  expect(state.transactions.filter((tx) => created.has(tx.id))).toHaveLength(3)
})

test('el ritmo de gasto cuenta un gasto del mes fechado a finales del anterior', async ({
  page,
  tracker,
}) => {
  await editScenarioState(page, (state) => {
    const expense = state.transactions.find((tx) => tx.type === 'expense')!
    const add = (id: string, date: string, month: 6 | 7, amount: number) =>
      state.transactions.push({ ...expense, id, date, month, amount })
    add('june', '2026-06-05', 6, 500)
    add('july-early', '2026-06-28', 7, 800)
    add('july', '2026-07-05', 7, 100)
  })
  await tracker.reload()

  await expect(dashboard(page).locator('[data-dashboard-pace]')).toHaveText(
    'Llevas un 80,0 % más de gasto que a estas alturas de junio.',
  )
})
