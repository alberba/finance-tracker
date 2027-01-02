import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { ISSUE_URL, mockReportsApi, reportEntry } from './pages/reports-api'

/**
 * «Tus reportes» in the mobile frame (#449), in the mobile
 * project. GitHub is never called:
 * `/api/reports` is faked. Wording and counts are the view-model's unit tests';
 * here, what the person does and what they get.
 */

const section = (page: Page) => page.locator('#reports')
const moreTrigger = (page: Page) => page.getByRole('button', { name: 'Más secciones' })
const moreSheet = (page: Page) => page.getByRole('dialog', { name: 'Más secciones' })

test(
  'abre Tus reportes desde «Más» y ve el aviso de novedades',
  { tag: '@smoke' },
  async ({ page, tracker }) => {
    await mockReportsApi(page, {
      list: () => [
        reportEntry({ hasUpdates: true }),
        reportEntry({ number: 902, title: 'La hoja «Más» tapa el botón', hasUpdates: false }),
      ],
    })

    await tracker.goto()
    await expect(moreTrigger(page).locator('[data-reports-badge-dot]')).toBeVisible()
    await expect(moreTrigger(page)).toHaveAccessibleDescription('1 reporte con novedades')

    await moreTrigger(page).click()
    const mine = moreSheet(page).getByRole('button', { name: /Tus reportes/ })
    await expect(mine.locator('[data-reports-count-badge]')).toHaveText(/^1/)
    await mine.click()

    await expect(moreSheet(page)).toBeHidden()
    await expect(page).toHaveURL(/\/reportes$/)
    await expect(
      section(page).getByRole('heading', { name: 'Tus reportes', level: 1 }),
    ).toBeVisible()
    await expect(section(page).locator('[data-report-entry]')).toHaveCount(2)
    await expect(section(page).locator('[data-report-entry="901"] [data-report-new]')).toBeVisible()
    await expect(section(page).locator('[data-report-new]')).toHaveCount(1)
    // «/reportes» is not a section: no entry of the bar, not even «Más», is current.
    await expect(moreTrigger(page)).toHaveAttribute('data-active', 'false')
  },
)

test('señala un bloque con el dedo y lo reporta sin usarlo', async ({ page, tracker }) => {
  let sent: Record<string, unknown> = {}
  await mockReportsApi(page)
  await page.route('**/api/issues/report', (route) => {
    sent = route.request().postDataJSON()
    return route.fulfill({
      status: 201,
      json: { ok: true, issueNumber: 901, issueUrl: `${ISSUE_URL}/901`, tracked: true },
    })
  })

  await tracker.openBudget()
  await tracker.startReport()
  // A press on the block chooses it: its own link or button does nothing.
  await page.getByRole('region', { name: 'Por categoría' }).getByRole('button').first().tap()
  await expect(tracker.issueReportDialog).toContainText('En Presupuesto › Por categoría')
  await expect(page).toHaveURL(/\/presupuesto$/)
  await expect(page.getByRole('dialog')).toHaveCount(1)

  await tracker.issueReportDialog.getByRole('textbox').fill('No cuadra la suma.')
  await tracker.issueReportDialog.getByRole('button', { name: 'Enviar' }).click()
  await expect(tracker.issueReportStatus()).toContainText('Reporte enviado')
  expect(sent).toMatchObject({ section: 'budget', block: 'budget-categories' })
})
