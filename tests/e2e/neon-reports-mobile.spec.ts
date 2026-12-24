import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { mockReportsApi, reportEntry } from './pages/reports-api'

/**
 * «Mis reportes» in the mobile frame (#449), in the mobile
 * project. GitHub is never called:
 * `/api/reports` is faked. Wording and counts are the view-model's unit tests';
 * here, what the person does and what they get.
 */

const section = (page: Page) => page.locator('#reports')
const moreTrigger = (page: Page) => page.getByRole('button', { name: 'Más secciones' })
const moreSheet = (page: Page) => page.getByRole('dialog', { name: 'Más secciones' })

test(
  'abre Mis reportes desde «Más» y ve el aviso de novedades',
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
    const mine = moreSheet(page).getByRole('button', { name: /Mis reportes/ })
    await expect(mine.locator('[data-reports-count-badge]')).toHaveText(/^1/)
    await mine.click()

    await expect(moreSheet(page)).toBeHidden()
    await expect(page).toHaveURL(/\/reportes$/)
    await expect(
      section(page).getByRole('heading', { name: 'Mis reportes', level: 1 }),
    ).toBeVisible()
    await expect(section(page).locator('[data-report-entry]')).toHaveCount(2)
    await expect(section(page).locator('[data-report-entry="901"] [data-report-new]')).toBeVisible()
    await expect(section(page).locator('[data-report-new]')).toHaveCount(1)
    // «/reportes» is not a section: no entry of the bar, not even «Más», is current.
    await expect(moreTrigger(page)).toHaveAttribute('data-active', 'false')
  },
)

test('un reporte abierto ocupa la página y se vuelve a la lista desde él', async ({
  page,
  tracker,
}) => {
  await mockReportsApi(page)
  await tracker.openReports()
  const create = section(page).getByRole('button', { name: 'Crear reporte' })
  await expect(create).toBeVisible()

  await section(page).locator('[data-report-entry="901"]').click()
  await expect(
    section(page).getByRole('heading', { name: reportEntry().title, level: 2 }),
  ).toBeVisible()
  await expect(create).toBeHidden()

  await section(page).getByRole('button', { name: '← Mis reportes' }).click()
  await expect(section(page).locator('[data-report-entry="901"]')).toBeFocused()
  await expect(create).toBeVisible()
})

test('atribuye al marco móvil el diagnóstico que se abre desde Más', async ({ tracker }) => {
  await tracker.openReports()
  await tracker.openGlobalReportDialog()
  const diagnostic = await tracker.reviewDiagnostic()
  await expect(diagnostic).toContainText('Mis reportes · list')
  await expect(diagnostic).toContainText('Móvil')
})
