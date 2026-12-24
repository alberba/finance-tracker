import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'

/** Recorridos de teclado: el foco nunca se pierde y cada control responde a sus teclas. */
test.use({ fixedTime: '2026-03-20T12:00:00Z' })
test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
})

const rows = (page: Page) => page.locator('#transactions [data-tx-ledger] [data-tx-id]')

/** The id of a row, to follow it while the ones around it go. */
async function rowId(page: Page, index: number): Promise<string> {
  return (await rows(page).nth(index).getAttribute('data-tx-id'))!
}
const rowById = (page: Page, id: string) => page.locator(`#transactions [data-tx-id="${id}"]`)

test('abrir desde Inicio, marcar y borrar movimientos no pierde el foco', async ({
  page,
  tracker,
}) => {
  // The movement opens over Movimientos, and the row pressed stayed in Inicio.
  await tracker.dashboardSection
    .getByRole('button', { name: /Ver el movimiento$/ })
    .first()
    .press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(
    tracker.transactionsSection.getByRole('heading', { level: 1, name: 'Movimientos' }),
  ).toBeFocused()

  const [first, second, third, fourth] = await Promise.all([0, 1, 2, 3].map((i) => rowId(page, i)))

  // Marking: the row takes over from its icon's button.
  await rowById(page, second)
    .locator('..')
    .getByRole('button', { name: /^Seleccionar / })
    .press('Enter')
  await expect(rowById(page, second)).toBeFocused()
  await expect(rowById(page, second)).toBeChecked()

  // Ending the selection goes back to the row; marking again takes two.
  const bar = page.getByRole('region', { name: 'Acciones sobre la selección' })
  await bar.getByRole('button', { name: 'Terminar la selección' }).press('Enter')
  await expect(bar).toBeHidden()
  await expect(rowById(page, second)).toBeFocused()
  await rowById(page, second)
    .locator('..')
    .getByRole('button', { name: /^Seleccionar / })
    .press('Enter')
  await rowById(page, first).press('Enter')

  // Deleting them: the question, its answer and the next row.
  await bar.getByRole('button', { name: 'Eliminar', exact: true }).press('Enter')
  await expect(bar.getByRole('button', { name: 'Cancelar' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(bar.getByRole('button', { name: 'Eliminar', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await bar.getByRole('button', { name: 'Eliminar 2 movimientos' }).press('Enter')
  await expect(rowById(page, first)).toHaveCount(0)
  await expect(rowById(page, third)).toBeFocused()

  // Deleting one from its detail.
  const deleted = (await rowById(page, third).getAttribute('aria-label'))!
  await page.keyboard.press('Enter')
  await page.getByRole('dialog').getByRole('button', { name: 'Eliminar' }).press('Enter')
  await expect(rowById(page, third)).toHaveCount(0)
  await expect(rowById(page, fourth)).toBeFocused()

  // Undoing it: the row that is back, a new movement with the same data.
  await page.getByRole('button', { name: 'Deshacer', exact: true }).press('Enter')
  const focused = page.locator('#transactions [data-tx-id]:focus')
  await expect(focused).toHaveAccessibleName(deleted)
  await expect(focused).not.toHaveAttribute('data-tx-id', fourth)
})

test('los menús se recorren con flechas y se cierran al salir con Tab', async ({
  page,
  tracker,
}) => {
  await tracker.openTransactions()
  await page.getByRole('button', { name: 'Tipo: Todos' }).press('Enter')
  const types = page.getByRole('menu', { name: 'Tipo de movimiento' })
  await expect(types.getByRole('menuitemradio', { name: 'Todos' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(types.getByRole('menuitemradio').nth(1)).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(types).toBeHidden()
  await expect(page.getByRole('button', { name: /^Cuenta: / })).toBeFocused()

  await page.getByRole('button', { name: 'Abrir menú de usuario' }).press('Enter')
  const userMenu = page.getByRole('group', { name: 'Menú de usuario' })
  await userMenu.getByRole('button', { name: /Cerrar sesión/ }).focus()
  await page.keyboard.press('Tab')
  await expect(userMenu).toBeHidden()
})

test('en Inicio, las flechas recorren las barras y mueven un widget varias veces', async ({
  page,
  tracker,
}) => {
  const home = tracker.dashboardSection
  const spending = home.getByRole('slider', { name: 'Gastos, últimos seis meses' })
  await expect(spending).toHaveAttribute('aria-valuetext', /^mar: /)
  await spending.press('ArrowLeft')
  await expect(spending).toHaveAttribute('aria-valuetext', /^feb: /)
  const february = (await spending.getAttribute('aria-valuetext'))!.replace('feb: ', '')
  await expect(spending.locator('..')).toContainText(february)

  const shares = home.getByRole('slider', { name: 'Reparto de la cartera' })
  const first = (await shares.getAttribute('aria-valuetext'))!
  await shares.press('ArrowRight')
  await expect(shares).not.toHaveAttribute('aria-valuetext', first)

  await home.getByRole('button', { name: 'Editar distribución', exact: true }).click()
  const widget = home.getByRole('group', { name: /^Te quedan\. Flechas/ })
  await widget.focus()
  const top = () => home.locator('[data-widget="month"]').boundingBox()
  for (let press = 0; press < 2; press += 1) {
    const before = (await top())!.y
    await page.keyboard.press('ArrowDown')
    await expect.poll(async () => (await top())!.y).toBeGreaterThan(before)
    await expect(widget).toBeFocused()
  }
})
