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

test('«Te quedan» solo cuenta los pendientes de este mes', async ({ page, tracker }) => {
  await editScenarioState(page, (state) => {
    state.recurringRules.push({
      id: 'rent-rule',
      type: 'expense',
      accountId: state.accounts[0].id,
      categoryId: state.categories.find((c) => c.kind === 'expense')!.id,
      description: 'Alquiler',
      amount: 900,
      frequency: 'monthly',
      interval: 1,
      startDate: '2026-06-05',
      endDate: null,
      active: true,
      lastExecutionDate: null,
      nextOccurrenceDate: '2026-06-05',
    })
  })
  await tracker.reload()

  await expect(card(page, 'Por confirmar')).toContainText('vence el 5 jun')
  await expect(card(page, 'Por confirmar')).toContainText('vence el 5 jul')
  await expect(card(page, 'Te quedan')).toContainText('−900,00 € por confirmar')
})

test('«Ver los N pendientes» abre el panel con todos sin salir del Dashboard', async ({
  page,
  tracker,
}) => {
  await editScenarioState(page, (state) => {
    const ruleId = 'e2e-many-pending-rule'
    const accountId = state.accounts[0].id
    const categoryId = state.categories.find((category) => category.kind === 'expense')!.id
    state.recurringRules.push({
      id: ruleId,
      type: 'expense',
      accountId,
      categoryId,
      description: 'Pendientes E2E',
      amount: 10,
      frequency: 'monthly',
      interval: 1,
      startDate: '2026-07-01',
      endDate: null,
      active: true,
      lastExecutionDate: null,
      nextOccurrenceDate: '2026-07-01',
    })
    for (let day = 1; day <= 13; day++) {
      const occurrenceDate = `2026-07-${String(day).padStart(2, '0')}`
      state.pendingMovements.push({
        id: `e2e-many-pending-${day}`,
        occurrenceKey: `${ruleId}:${occurrenceDate}`,
        ruleId,
        occurrenceDate,
        type: 'expense',
        accountId,
        categoryId,
        description: `Pendiente ${day}`,
        amount: 10 + day,
        status: 'pending',
        createdAt: '2026-07-01T00:00:00.000Z',
        updatedAt: '2026-07-01T00:00:00.000Z',
        transactionId: null,
      })
    }
  })

  const pending = card(page, 'Por confirmar')
  await pending.getByText('Ver los 13 pendientes', { exact: true }).click()

  await expect(page.getByRole('dialog', { name: 'Por confirmar' })).toBeVisible()
  await expect(tracker.pendingItems).toHaveCount(13)
  await expect(page.getByRole('dialog', { name: 'Por confirmar' })).toContainText('Pendiente 13')
  await expect(page).toHaveURL(/\/$/)
})

test('busca un movimiento desde la cabecera y llega a Movimientos con la búsqueda aplicada', async ({
  page,
  tracker,
}) => {
  await dashboard(page)
    .getByRole('searchbox', { name: 'Buscar movimientos' })
    .fill('Compra semanal')
  await dashboard(page).getByRole('searchbox', { name: 'Buscar movimientos' }).press('Enter')

  await expect(page).toHaveURL(/\/movimientos$/)
  await expect(
    tracker.transactionsSection.getByRole('searchbox', { name: 'Buscar movimientos' }),
  ).toHaveValue('Compra semanal')
  await expect(tracker.transactionsSection.getByText('Nómina mensual')).toHaveCount(0)
})

test('aplica una fecha de inicio de otro año y la conserva al volver al Dashboard', async ({
  page,
  tracker,
}) => {
  await editScenarioState(page, (state) => {
    state.transactions.push({
      ...state.transactions[0],
      id: 'previous-year-movement',
      date: '2025-05-10',
      month: 5,
    })
  })

  const trigger = dashboard(page).getByRole('button', { name: /^Periodo de los gráficos:/ })
  const picker = dashboard(page).getByRole('dialog', { name: 'Periodo de los gráficos' })
  const start = picker.getByRole('textbox', { name: 'Desde', exact: true })

  await trigger.click()
  await start.fill('13/2025')
  await start.press('Enter')
  await expect(start).toHaveAttribute('aria-invalid', 'true')

  await start.fill('05/2025')
  await start.press('Enter')
  await expect(picker).toBeHidden()
  await expect(trigger).toHaveAccessibleName('Periodo de los gráficos: desde mayo 2025')
  await expect(trigger).toBeFocused()
  await expect(card(page, 'Patrimonio').getByRole('slider')).toHaveAccessibleName(/mayo 2025/)
  await expect(card(page, 'Inversiones').getByRole('slider')).toHaveAccessibleName(/mayo 2025/)

  await tracker.openBudget()
  await tracker.openDashboard()
  await trigger.click()
  await expect(start).toHaveValue('05/2025')

  await start.fill('2025')
  await picker.getByRole('button', { name: 'Aplicar' }).click()
  await expect(trigger).toHaveAccessibleName('Periodo de los gráficos: desde enero 2025')
})

test.describe('a principios de año', () => {
  test.use({ fixedTime: '2027-01-02T10:00:00' })

  test('los atajos de periodo dibujan también los meses del año anterior', async ({
    page,
    tracker,
  }) => {
    await expect(tracker.dashboardSection).toBeVisible()
    const charts = ['Patrimonio', 'Inversiones'].map((name) => card(page, name).getByRole('slider'))
    for (const chart of charts)
      await expect(chart).toHaveAccessibleName(/de enero 2026 a enero 2027/)
    await expect(card(page, 'Patrimonio').getByText('este mes')).toBeVisible()
    await expect(card(page, 'Patrimonio').getByText('en 12 meses')).toBeVisible()

    await dashboard(page)
      .getByRole('button', { name: /^Periodo de los gráficos:/ })
      .click()
    await dashboard(page)
      .getByRole('dialog', { name: 'Periodo de los gráficos' })
      .getByRole('button', { name: /^Últimos 3 meses/ })
      .click()
    for (const chart of charts)
      await expect(chart).toHaveAccessibleName(/de octubre 2026 a enero 2027/)
  })
})

test('va a una sección desde el enlace de un bloque y vuelve con atrás', async ({
  page,
  tracker,
}) => {
  await card(page, 'Gasto por categoría').getByRole('link', { name: 'Ir a Presupuesto' }).click()
  await expect(page).toHaveURL(/\/presupuesto$/)
  await expect(page.locator('#budget')).toBeVisible()

  await page.goBack()
  await expect(page).toHaveURL(/\/$/)
  await expect(
    tracker.dashboardSection.getByRole('heading', { level: 1, name: 'Dashboard' }),
  ).toBeVisible()
})

test('guarda el tamaño y los widgets del inicio y permite restablecerlos tras recargar', async ({
  page,
  tracker,
}) => {
  await dashboard(page).getByRole('button', { name: 'Editar distribución', exact: true }).click()
  const resized = expectSyncCommand(
    page,
    (command) =>
      command.action === 'settingsUpdate' &&
      command.patch.dashboardLayout?.items.some((item) => item.id === 'month' && item.w === 3) ===
        true,
  )
  await dashboard(page)
    .getByRole('group', { name: /^Te quedan\. Flechas/ })
    .press('Shift+ArrowRight')
  await resized

  const saved = expectSyncCommand(
    page,
    (command) =>
      command.action === 'settingsUpdate' &&
      command.patch.dashboardLayout?.items.every((item) => item.id !== 'goals') === true,
  )
  await dashboard(page)
    .getByRole('button', { name: 'Quitar Objetivos del inicio', exact: true })
    .click()
  await saved
  await tracker.reload()
  await expect(card(page, 'Objetivos')).toHaveCount(0)
  const monthWidget = dashboard(page).locator('[data-widget="month"]')
  await expect(monthWidget).toHaveCSS('--w', '3')
  await dashboard(page).getByRole('button', { name: 'Editar distribución', exact: true }).click()
  const bar = dashboard(page).getByRole('region', { name: 'Edición del inicio' })
  await bar.getByRole('button', { name: 'Restablecer', exact: true }).click()
  const reset = expectSyncCommand(
    page,
    (command) => command.action === 'settingsUpdate' && command.patch.dashboardLayout === null,
  )
  await bar.getByRole('button', { name: 'Restablecer', exact: true }).click()
  await reset
  await tracker.reload()
  await expect(card(page, 'Objetivos')).toBeVisible()
  await expect(monthWidget).toHaveCSS('--w', '2')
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

test.describe('pasada la medianoche en Madrid, aún el día anterior en UTC', () => {
  test.use({ timezoneId: 'Europe/Madrid', fixedTime: '2026-06-30T22:30:00Z' })

  test('Inicio ya está en el mes nuevo', async ({ page, tracker }) => {
    await expect(tracker.dashboardSection).toBeVisible()
    await expect(
      card(page, 'Te quedan')
        .getByRole('group', { name: 'Gastos, últimos seis meses' })
        .getByRole('button')
        .last(),
    ).toHaveAccessibleName(/^jul: /)
  })
})
