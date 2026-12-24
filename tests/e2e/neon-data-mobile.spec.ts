import { test, expect } from './fixtures'

/** Datos in the mobile frame: what the desktop spec (`neon-data.spec.ts`) can't see. */
test('nada tapa los botones de empezar de cero, en ninguno de los dos pasos', async ({
  page,
  tracker,
}) => {
  await tracker.openData()
  const start = page.locator('#data').getByRole('button', { name: 'Empezar de cero' })
  // The button just above the bar: the confirmation, taller, opens under it.
  await start.evaluate((button) => {
    const bar = document.querySelector('[data-bottom-bar]')!.getBoundingClientRect()
    window.scrollBy({ top: button.getBoundingClientRect().bottom - bar.top, behavior: 'instant' })
  })
  await start.click()

  // Measured, not clicked: Playwright's own click scrolls first, and would hide it.
  const clearOfBar = (name: string) =>
    page
      .getByRole('alertdialog', { name: '¿Empezar de cero?' })
      .getByRole('button', { name })
      .evaluate((button) => {
        const bar = document.querySelector('[data-bottom-bar]')!.getBoundingClientRect()
        const { top, bottom } = button.getBoundingClientRect()
        return top >= 0 && bottom <= bar.top
      })
  await expect.poll(() => clearOfBar('Descargar copia')).toBe(true)

  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Descargar copia' }).click()
  await download
  await expect.poll(() => clearOfBar('Ya la tengo, borrar')).toBe(true)
  await expect(tracker.toast).toBeHidden({ timeout: 1 })
})
