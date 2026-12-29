import { editScenarioState, readScenarioState } from './seed-sync'
import type { Page } from '@playwright/test'
import type { RecurringRule } from '../../src/scripts/types'
import { test, expect } from './fixtures'
import { FinanceTrackerPage } from './pages/FinanceTrackerPage'
import { blockSyncApi, expectSyncCommand } from './pages/sync'

/**
 * #492 — an edited recurring confirmation survives a reload and creates exactly
 * one movement.
 *
 * The queue is forced to fail its API requests with `page.route` instead of
 * `context.setOffline`, because an offline context cannot reload (there is no
 * service worker): the app shell loads and the local queue/reservation are the
 * only source of truth, which is exactly the window this ticket closes.
 */

const DUE_DATE = '2026-11-05'
const STAMP = '2026-11-01T00:00:00.000Z'

/** A monthly rent on the 5th with the given calendar and its open pendings. */
async function seedRent(
  page: Page,
  calendar: Partial<RecurringRule>,
  open: Array<{ date: string; description?: string; categoryId?: null }>,
): Promise<void> {
  await editScenarioState(page, (state) => {
    const account = state.accounts[0]
    const categoryId = state.categories.find((c) => c.kind === 'expense')!.id
    const template = {
      type: 'expense' as const,
      accountId: account.id,
      categoryId,
      description: 'Alquiler E2E',
      amount: 900,
    }
    state.recurringRules.push({
      ...template,
      id: 'e2e-confirm-rule',
      frequency: 'monthly',
      interval: 1,
      startDate: '2026-08-05',
      endDate: null,
      active: true,
      lastExecutionDate: null,
      nextOccurrenceDate: null,
      ...calendar,
    })
    for (const { date, description = template.description, ...missing } of open) {
      state.pendingMovements.push({
        ...template,
        ...missing,
        id: `e2e-confirm-pending-${date}`,
        occurrenceKey: `e2e-confirm-rule:${date}`,
        ruleId: 'e2e-confirm-rule',
        occurrenceDate: date,
        description,
        status: 'pending',
        createdAt: STAMP,
        updatedAt: STAMP,
        transactionId: null,
      })
    }
  })
}

test.describe('confirmación recurrente tras recargar (#492)', () => {
  // «Por confirmar» sits in the mobile frame's app bar (the Dashboard card on desktop).
  test.use({ fixedTime: '2026-11-12T10:00:00Z', viewport: { width: 393, height: 780 } })

  test('recupera la confirmación editada y crea un solo movimiento', async ({ page, tracker }) => {
    await seedRent(page, { lastExecutionDate: '2026-10-05', nextOccurrenceDate: DUE_DATE }, [
      { date: DUE_DATE },
    ])
    await expect(tracker.pendingTrigger).toHaveAccessibleName('Por confirmar, 1 pendiente')

    // The sync API is unreachable from now on (`/api/session` stays reachable
    // so the shell can hydrate and reload); navigation still works.
    const reconnect = await blockSyncApi(page)

    await tracker.openPendingEdit('Alquiler E2E')
    const sheet = tracker.pendingEditSheet
    await sheet.getByLabel('Descripción').fill('Alquiler E2E editado')
    await sheet.getByRole('textbox', { name: 'Importe' }).fill('925')
    await sheet.getByRole('button', { name: 'Guardar y confirmar' }).click()
    await expect(sheet).toBeHidden()

    // The optimistic confirmation is shown, backed by the durable reservation:
    // the pending is no longer open and the status does not claim the server
    // confirmed it.
    await expect(tracker.pendingTrigger).toHaveAccessibleName('Por confirmar')
    await expect(tracker.syncStatus).toContainText('pendiente')
    await expect(tracker.syncStatus).not.toContainText('Sincronizado')

    // Reload with the API still failing: the accepted edit and the movement id
    // must be recovered from the queue, without a second movement.
    await tracker.reload()
    await tracker.openTransactions()
    const rows = tracker.transactionRows.filter({ hasText: 'Alquiler E2E editado' })
    await expect(rows).toHaveCount(1)
    await expect(rows.first()).toContainText('925,00')
    await expect(tracker.pendingTrigger).toHaveAccessibleName('Por confirmar')

    // Reconnect: the movement is resent with the same command; the pending link
    // is completed after the movement is acknowledged. The listener exists
    // before the route is lifted, so a fast response cannot arrive first.
    const movementSent = expectSyncCommand(
      page,
      (command) =>
        command.action === 'create' &&
        command.entityType === 'transaction' &&
        command.data.description === 'Alquiler E2E editado',
    )
    await reconnect()
    await movementSent
    await expect(tracker.syncStatus).toContainText('Sincronizado')

    await tracker.reload()
    await tracker.openTransactions()
    await expect(tracker.transactionRows.filter({ hasText: 'Alquiler E2E editado' })).toHaveCount(1)
    await expect(tracker.pendingTrigger).toHaveAccessibleName('Por confirmar')
  })

  test('saltar uno sin categoría lo quita de «Por confirmar», también al recargar', async ({
    page,
    tracker,
  }) => {
    await seedRent(page, { lastExecutionDate: DUE_DATE, nextOccurrenceDate: '2026-12-05' }, [
      { date: DUE_DATE, categoryId: null },
    ])
    await tracker.pendingTrigger.click()
    await tracker.pendingItems.getByRole('button', { name: /^Revisar Alquiler E2E/ }).click()
    await page.getByRole('button', { name: 'Saltar', exact: true }).click()
    await expect(tracker.pendingTrigger).toHaveAccessibleName('Por confirmar')
    await tracker.waitForSync()

    await tracker.reload()
    await expect(tracker.pendingTrigger).toHaveAccessibleName('Por confirmar')
  })

  test('confirmar uno con la fecha de otro deja el otro por confirmar', async ({
    page,
    tracker,
  }) => {
    await seedRent(page, { lastExecutionDate: DUE_DATE, nextOccurrenceDate: '2026-12-05' }, [
      { date: '2026-10-05', description: 'Alquiler de octubre' },
      { date: DUE_DATE },
    ])
    await expect(tracker.pendingTrigger).toHaveAccessibleName('Por confirmar, 2 pendientes')

    await tracker.openPendingEdit('Alquiler de octubre')
    const sheet = tracker.pendingEditSheet
    await sheet.getByRole('button', { name: /^Calendario/ }).click()
    const typedDate = sheet.getByRole('textbox', { name: 'Fecha', exact: true })
    await typedDate.fill('05/11/2026')
    await typedDate.press('Enter')
    await sheet.getByRole('button', { name: 'Guardar y confirmar' }).click()
    await expect(sheet).toBeHidden()

    await tracker.waitForSync()
    await tracker.reload()
    await expect(tracker.pendingTrigger).toHaveAccessibleName('Por confirmar, 1 pendiente')
    const state = await readScenarioState(page)
    expect(
      state.pendingMovements.map((item) => [item.occurrenceDate, item.status]).toSorted(),
    ).toEqual([
      ['2026-10-05', 'confirmed'],
      [DUE_DATE, 'pending'],
    ])
  })
})

test.describe('compra recurrente por importe', () => {
  test.use({ fixedTime: '2026-11-17T10:00:00Z', viewport: { width: 393, height: 780 } })

  test('con los títulos tecleados queda apuntada con su precio', async ({ page, tracker }) => {
    await editScenarioState(page, (state) => {
      state.recurringRules.push({
        id: 'e2e-plan',
        type: 'investment',
        side: 'buy',
        accountId: state.accounts.find(({ kind }) => kind === 'cash')!.id,
        destinationAccountId: state.accounts.find(({ kind }) => kind === 'investment')!.id,
        categoryId: state.categories.find(({ kind }) => kind === 'investment')!.id,
        instrumentId: state.instruments.find(({ symbol }) => symbol === 'FNDX')!.id,
        description: 'Plan E2E',
        amount: 55,
        frequency: 'monthly',
        interval: 1,
        startDate: '2026-11-16',
        endDate: null,
        active: true,
        lastExecutionDate: null,
        nextOccurrenceDate: '2026-11-16',
      })
    })
    await tracker.pendingTrigger.click()
    const row = tracker.pendingItems.filter({ hasText: 'Plan E2E' })
    await row.getByRole('button', { name: /^Revisar Plan E2E/ }).click()
    const review = page.getByRole('dialog', { name: 'Plan E2E' })
    const confirm = review.getByRole('button', { name: 'Confirmar' })
    await expect(confirm).toBeDisabled()
    const keypad = review.getByRole('group', { name: 'Teclado de los títulos' })
    for (const key of ['5', 'Coma decimal', '8', '6', '3', '5', '3', '9'])
      await keypad.getByRole('button', { name: key }).click()
    await expect(review.getByRole('textbox', { name: 'Títulos de Plan E2E' })).toHaveValue(
      '5,863539',
    )
    await expect(review).toContainText('9,38')
    await confirm.click()
    await expect(row).toHaveCount(0)
    await tracker.waitForSync()

    const saved = (await readScenarioState(page)).transactions.filter(
      ({ description }) => description === 'Plan E2E',
    )
    expect(saved).toMatchObject([
      { date: '2026-11-16', amount: 55, units: 5.863539, unitPrice: 9.38 },
    ])
  })
})

test.describe('reanudar una regla en pausa', () => {
  test.use({ fixedTime: '2026-11-12T10:00:00Z' })

  test('no crea los vencimientos que pasaron durante la pausa', async ({ page, tracker }) => {
    await seedRent(
      page,
      { active: false, lastExecutionDate: '2026-08-05', nextOccurrenceDate: '2026-09-05' },
      [],
    )
    await tracker.openSettings('Recurrentes')
    const row = tracker.recurringRuleRows.filter({ hasText: 'Alquiler E2E' })
    await row.getByRole('switch', { name: 'Regla Alquiler E2E activa' }).click()
    await expect(row).toContainText('5 dic')
    await tracker.waitForSync()

    await tracker.reload()
    await tracker.openSettings('Recurrentes')
    await expect(row.getByRole('switch')).toBeChecked()
    await expect(row).toContainText('5 dic')
    expect((await readScenarioState(page)).pendingMovements).toEqual([])
  })
})

test.describe('una regla que vence con la app abierta', () => {
  test.use({ fixedTime: '2026-11-04T10:00:00Z' })

  test('sale en «Por confirmar» sin recargar, una sola vez con dos pestañas', async ({
    page,
    context,
    tracker,
  }) => {
    await seedRent(page, { lastExecutionDate: '2026-10-05', nextOccurrenceDate: DUE_DATE }, [])
    const otherPage = await context.newPage()
    await otherPage.clock.setFixedTime(new Date('2026-11-04T10:00:00Z'))
    const other = new FinanceTrackerPage(otherPage)
    await other.goto()
    const tabs = [
      { tab: page, dashboard: tracker },
      { tab: otherPage, dashboard: other },
    ]
    for (const { dashboard } of tabs) {
      await expect(dashboard.dashboardPendingCard).not.toContainText('Alquiler E2E')
    }

    await Promise.all(
      tabs.map(async ({ tab }) => {
        await tab.clock.setFixedTime(new Date('2026-11-06T10:00:00Z'))
        await tab.evaluate(() => window.dispatchEvent(new Event('focus')))
      }),
    )
    for (const { dashboard } of tabs) {
      await expect(dashboard.dashboardPendingCard).toContainText('Alquiler E2E')
    }
    for (const { dashboard } of tabs) await dashboard.waitForSync()
    for (const { dashboard } of tabs) {
      await dashboard.reload()
      await expect(dashboard.dashboardPendingCard.getByText('Alquiler E2E')).toHaveCount(1)
    }
    const { pendingMovements } = await readScenarioState(page)
    expect(pendingMovements.map(({ occurrenceDate }) => occurrenceDate)).toEqual([DUE_DATE])
  })
})
