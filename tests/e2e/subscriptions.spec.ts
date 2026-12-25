import { test, expect } from './fixtures'
import type { Page } from '@playwright/test'
import type { FinanceTrackerPage } from './pages/FinanceTrackerPage'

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

  test('si no cabe el gasto del primer cobro, la suscripción lo apunta al volver a abrir', async ({
    page,
    tracker,
  }) => {
    await tracker.openSubscriptionsTab()
    await page.evaluate(() => {
      const { add } = IDBObjectStore.prototype
      IDBObjectStore.prototype.add = function (value, key) {
        if (value.command?.entityType === 'transaction')
          throw new DOMException('Sin espacio', 'QuotaExceededError')
        return add.call(this, value, key)
      }
    })
    await tracker.addSubscription({
      name: 'E2E Sin espacio',
      amount: 9,
      categoryLabel: 'Comida',
      frequency: 'monthly',
      firstChargeDate: todayLocal(),
    })
    await expect(page.locator('#toast')).toContainText('se reintentará al abrir la app')
    await expect(row(page, 'E2E Sin espacio')).toHaveCount(1)
    await tracker.waitForSync()

    await tracker.reload()
    await tracker.openTransactions()
    await expect(await registryRows(tracker, 'E2E Sin espacio')).toHaveCount(1)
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
    await expect(panel).not.toContainText('En pausa')
    await panel.getByRole('button', { name: 'Pausar' }).click()
    await expect(page.locator('#toast')).toContainText('Suscripción pausada.')
    await expect(panel).toContainText('En pausa')

    await panel.getByRole('button', { name: 'Eliminar', exact: true }).click()
    await expect(panel.getByRole('alert')).toContainText('¿Eliminar E2E Pausable?')
    await panel.getByRole('button', { name: 'Cancelar' }).click()
    await expect(panel.getByRole('alert')).toBeHidden()
    await panel.getByRole('button', { name: 'Eliminar', exact: true }).click()
    await panel.getByRole('button', { name: 'Eliminar suscripción' }).click()
    await expect(page.locator('#toast')).toContainText('Suscripción eliminada.')
    await expect(panel).toBeHidden()
    await expect(row(page, 'E2E Pausable')).toHaveCount(0)

    await expect(await registryRows(tracker, 'E2E Pausable')).toHaveCount(1)
  })

  test('editar el próximo cobro lo muestra en el detalle y la lista y persiste al recargar', async ({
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

    // Una fecha pasada también se guarda: rige su primer avance futuro semanal.
    await row(page, 'E2E Editable').click()
    await panel.getByRole('button', { name: 'Editar' }).click()
    await editPanel.getByLabel('Frecuencia').selectOption('weekly')
    await editPanel.getByLabel('Próximo cobro').fill(addDays(today, -10))
    await editPanel.getByRole('button', { name: 'Guardar' }).click()
    await expect(panel).toContainText(`Próximo cobro${dayMonth(addDays(today, 4))}`)

    await tracker.reload()
    await tracker.openSubscriptionsTab()
    await expect(await registryRows(tracker, 'E2E Editable')).toHaveCount(0)
  })
})

test.describe('a mediados de febrero', () => {
  test.use({ fixedTime: '2027-02-10T10:00:00Z' })

  test('una suscripción del día 31 anuncia su próximo cobro a fin de mes', async ({
    page,
    tracker,
  }) => {
    await tracker.addSubscription({
      name: 'E2E Fin de mes',
      amount: 9,
      categoryLabel: 'Comida',
      frequency: 'monthly',
      firstChargeDate: '2027-01-31',
    })

    await expect(row(page, 'E2E Fin de mes')).toContainText('28 feb')
  })

  test('eliminar una suscripción con un cobro vencido sin apuntar conserva ese gasto', async ({
    page,
    context,
    tracker,
  }) => {
    await tracker.addSubscription({
      name: 'E2E Vencida',
      amount: 9,
      categoryLabel: 'Comida',
      frequency: 'monthly',
      firstChargeDate: '2027-02-11',
    })
    await row(page, 'E2E Vencida').click()

    // Offline, the app does not make the charge by itself when its day comes.
    await context.setOffline(true)
    await page.clock.setFixedTime(new Date('2027-02-12T10:00:00Z'))
    const panel = tracker.subscriptionPanel('E2E Vencida')
    await panel.getByRole('button', { name: 'Eliminar', exact: true }).click()
    await panel.getByRole('button', { name: 'Eliminar suscripción' }).click()
    await expect(tracker.toast).toContainText('Suscripción eliminada y 1 gasto generado.')

    await context.setOffline(false)
    await tracker.reload()
    await tracker.openSubscriptionsTab()
    await expect(row(page, 'E2E Vencida')).toHaveCount(0)
    await expect(await registryRows(tracker, 'E2E Vencida')).toHaveCount(1)
  })

  test('cambiar la frecuencia mientras se hace su cobro cuenta desde ese cobro y no lo repite', async ({
    page,
    tracker,
  }) => {
    await tracker.addSubscription({
      name: 'E2E Frecuencia',
      amount: 9,
      categoryLabel: 'Comida',
      frequency: 'monthly',
      firstChargeDate: '2027-02-11',
    })
    await row(page, 'E2E Frecuencia').click()
    const panel = tracker.subscriptionPanel('E2E Frecuencia')
    await panel.getByRole('button', { name: 'Editar' }).click()
    const editPanel = tracker.subscriptionPanel('Editar suscripción')
    await editPanel.getByLabel('Frecuencia').selectOption('quarterly')

    await page.clock.setFixedTime(new Date('2027-02-11T10:00:00Z'))
    await expect(row(page, 'E2E Frecuencia')).toContainText('11 mar', { timeout: 15000 })
    await editPanel.getByRole('button', { name: 'Guardar' }).click()
    await expect(panel).toContainText('Próximo cobro11 may')
    await page.keyboard.press('Escape')

    await tracker.reload()
    await tracker.openSubscriptionsTab()
    await expect(row(page, 'E2E Frecuencia')).toContainText('11 may')
    await expect(await registryRows(tracker, 'E2E Frecuencia')).toHaveCount(1)
  })
})
