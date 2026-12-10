import { test, expect } from './fixtures'
import type { Page } from '@playwright/test'
import type { FinanceTrackerPage } from './pages/FinanceTrackerPage'

type BackupRow = Record<string, unknown>

async function replaceBackup(
  page: Page,
  tracker: FinanceTrackerPage,
  collections: Record<string, unknown[]>,
) {
  const exported = await page.request.get('/api/data/export')
  expect(exported.ok()).toBe(true)
  const backup = (await exported.json()) as BackupRow
  for (const [key, value] of Object.entries(backup)) {
    if (Array.isArray(value)) backup[key] = []
  }
  Object.assign(backup, collections)

  const imported = await page.request.post('/api/data/import?mode=replace', { data: backup })
  expect(imported.ok()).toBe(true)
  const result = (await imported.json()) as { skipped?: Record<string, number> }
  expect(result.skipped ?? {}).toEqual({})
  await tracker.reload()
}

function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

/** «24 nov», as the detail panel writes the next charge. */
function dayMonth(isoDate: string): string {
  return new Intl.DateTimeFormat('es-ES', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${isoDate}T00:00:00Z`))
}

// The browser runs with timezoneId UTC (playwright.shared.ts), so "today" is the UTC date.
function todayLocal(): string {
  return new Date().toISOString().slice(0, 10)
}

const list = (page: Page) => page.locator('#transactions [data-subscription-list]')
const row = (page: Page, name: string) =>
  list(page).locator('[data-subscription-id]').filter({ hasText: name })

async function registryRows(tracker: FinanceTrackerPage, name: string) {
  await tracker.transactionsSection.getByRole('tab', { name: /^Registro/ }).click()
  await tracker.revealOlderTransactions()
  return tracker.transactionRows.filter({ hasText: name })
}

test.describe('suscripciones de gastos', () => {
  test(
    'presenta las suscripciones vacías y abre el alta con sus campos',
    { tag: '@smoke' },
    async ({ tracker }) => {
      await tracker.openSubscriptionsTab()
      await expect(
        tracker.transactionsSection.getByText('Aún no tienes suscripciones.'),
      ).toBeVisible()

      await tracker.openNewSubscriptionPanel()
      const panel = tracker.subscriptionPanel('Nueva suscripción')
      await expect(panel.getByLabel('Nombre')).toHaveValue('')
      await expect(panel.getByLabel('Frecuencia')).toHaveValue('monthly')
      await expect(panel.getByLabel('Primer cobro')).toHaveValue(todayLocal())
      await panel.getByRole('button', { name: 'Descartar' }).click()
      await expect(panel).toBeHidden()
    },
  )

  test('crea un gasto en su primer cobro, se conserva al recargar y no se duplica', async ({
    page,
    tracker,
  }) => {
    await tracker.addSubscription({
      name: 'E2E Streaming',
      amount: 14.99,
      categoryLabel: 'Comida',
      frequency: 'monthly',
      firstChargeDate: todayLocal(),
    })

    await expect(page.locator('#toast')).toContainText('1 gasto generado')

    await expect(await registryRows(tracker, 'E2E Streaming')).toHaveCount(1)
    await tracker.reload()
    await tracker.openTransactions()
    await expect(await registryRows(tracker, 'E2E Streaming')).toHaveCount(1)
  })

  test('permite pausar y eliminar una suscripción sin borrar su gasto', async ({
    page,
    tracker,
  }) => {
    await tracker.addSubscription({
      name: 'E2E Pausable',
      amount: 8,
      categoryLabel: 'Comida',
      frequency: 'weekly',
      firstChargeDate: todayLocal(),
    })

    await row(page, 'E2E Pausable').click()
    const panel = tracker.subscriptionPanel('E2E Pausable')
    await expect(panel).toContainText('Activa: genera un gasto en cada cobro.')
    await panel.getByRole('button', { name: 'Pausar' }).click()
    await expect(page.locator('#toast')).toContainText('Suscripción pausada.')
    await expect(panel).toContainText('En pausa: no genera gastos.')

    await panel.getByRole('button', { name: 'Eliminar', exact: true }).click()
    await expect(panel.getByRole('alert')).toContainText('¿Eliminar E2E Pausable?')
    await panel.getByRole('button', { name: 'Cancelar' }).click()
    await expect(panel.getByRole('alert')).toBeHidden()
    await panel.getByRole('button', { name: 'Eliminar', exact: true }).click()
    await panel.getByRole('button', { name: 'Eliminar suscripción' }).click()
    await expect(page.locator('#toast')).toContainText('gastos ya creados se conservan')
    await expect(panel).toBeHidden()
    await expect(row(page, 'E2E Pausable')).toHaveCount(0)

    await expect(await registryRows(tracker, 'E2E Pausable')).toHaveCount(1)
  })

  test('editar el próximo cobro lo muestra en el detalle, la lista y los próximos cobros y persiste al recargar', async ({
    page,
    tracker,
  }) => {
    const today = todayLocal()
    const initial = addDays(today, 10)
    const edited = addDays(today, 20)

    await tracker.addSubscription({
      name: 'E2E Editable',
      amount: 9,
      categoryLabel: 'Comida',
      frequency: 'monthly',
      firstChargeDate: initial,
    })

    await row(page, 'E2E Editable').click()
    const panel = tracker.subscriptionPanel('E2E Editable')
    await expect(panel).toContainText(`Próximo cobro${dayMonth(initial)}`)

    await panel.getByRole('button', { name: 'Editar' }).click()
    const editPanel = tracker.subscriptionPanel('Editar suscripción')
    await expect(editPanel.getByLabel('Próximo cobro')).toHaveValue(initial)

    await editPanel.getByLabel('Próximo cobro').fill('')
    await editPanel.getByRole('button', { name: 'Guardar' }).click()
    await expect(tracker.toast).toContainText('fecha')
    await expect(editPanel).toBeVisible()

    await editPanel.getByLabel('Próximo cobro').fill(edited)
    await editPanel.getByRole('button', { name: 'Guardar' }).click()
    await expect(panel).toContainText(`Próximo cobro${dayMonth(edited)}`)
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()

    await tracker.reload()
    await tracker.openSubscriptionsTab()
    await expect(row(page, 'E2E Editable')).toContainText(dayMonth(edited))
    await expect(tracker.transactionsSection).toContainText(dayMonth(edited))
  })

  test('editar a una fecha pasada muestra el primer cobro futuro semanal sin generar gastos retroactivos', async ({
    page,
    tracker,
  }) => {
    const today = todayLocal()

    await tracker.addSubscription({
      name: 'E2E Pasada',
      amount: 9,
      categoryLabel: 'Comida',
      frequency: 'monthly',
      firstChargeDate: addDays(today, 10),
    })

    await row(page, 'E2E Pasada').click()
    const panel = tracker.subscriptionPanel('E2E Pasada')
    await panel.getByRole('button', { name: 'Editar' }).click()
    const editPanel = tracker.subscriptionPanel('Editar suscripción')
    await editPanel.getByLabel('Frecuencia').selectOption('weekly')
    await editPanel.getByLabel('Próximo cobro').fill(addDays(today, -10))
    await editPanel.getByRole('button', { name: 'Guardar' }).click()

    await expect(panel).toContainText(`Próximo cobro${dayMonth(addDays(today, 4))}`)

    await tracker.reload()
    await tracker.openSubscriptionsTab()
    await expect(await registryRows(tracker, 'E2E Pasada')).toHaveCount(0)
  })

  test('una suscripción en pausa puede editar su próximo cobro y sigue en pausa', async ({
    page,
    tracker,
  }) => {
    const today = todayLocal()
    const initial = addDays(today, 10)
    const edited = addDays(today, 20)

    await tracker.addSubscription({
      name: 'E2E Pausable Editable',
      amount: 9,
      categoryLabel: 'Comida',
      frequency: 'monthly',
      firstChargeDate: initial,
    })

    await row(page, 'E2E Pausable Editable').click()
    const panel = tracker.subscriptionPanel('E2E Pausable Editable')
    await panel.getByRole('button', { name: 'Pausar' }).click()
    await expect(panel).toContainText('En pausa: no genera gastos.')

    await panel.getByRole('button', { name: 'Editar' }).click()
    const editPanel = tracker.subscriptionPanel('Editar suscripción')
    await expect(editPanel.getByLabel('Próximo cobro')).toHaveValue(initial)
    await editPanel.getByLabel('Próximo cobro').fill(edited)
    await editPanel.getByRole('button', { name: 'Guardar' }).click()

    await expect(panel).toContainText('En pausa: no genera gastos.')
    await expect(panel).toContainText('Próximo cobro—')

    await panel.getByRole('button', { name: 'Editar' }).click()
    await expect(
      tracker.subscriptionPanel('Editar suscripción').getByLabel('Próximo cobro'),
    ).toHaveValue(edited)
  })

  test('al reactivar una suscripción descarta el periodo pausado', async ({ page, tracker }) => {
    const today = todayLocal()
    const pausedDate = addDays(today, -10)
    const nextChargeDate = addDays(pausedDate, 14)

    await replaceBackup(page, tracker, {
      accounts: [
        { id: 'revolut', name: 'Revolut', kind: 'cash', currency: 'EUR', openingBalance: 0 },
      ],
      categories: [{ id: 'comida', name: 'Comida', kind: 'expense' }],
      subscriptions: [
        {
          id: 'reactivated',
          name: 'E2E Reactivada',
          amount: 8,
          accountId: 'revolut',
          categoryId: 'comida',
          frequency: 'weekly',
          startDate: today,
          nextChargeDate: pausedDate,
          isActive: false,
        },
      ],
      transactions: [],
    })
    await tracker.openSubscriptionsTab()
    await row(page, 'E2E Reactivada').click()
    const panel = tracker.subscriptionPanel('E2E Reactivada')
    await panel.getByRole('button', { name: 'Reactivar' }).click()
    await expect(page.locator('#toast')).toContainText('Suscripción reactivada.')
    await expect(panel).toContainText(`Próximo cobro${dayMonth(nextChargeDate)}`)

    await tracker.reload()
    await tracker.openTransactions()
    await tracker.revealOlderTransactions()
    await expect(tracker.transactionRows.filter({ hasText: 'E2E Reactivada' })).toHaveCount(0)
  })
})
