import { expect, type Locator, type Page } from '@playwright/test'

/** ToggleSwitch draws a track over a hidden input; hit its visible label. */
export async function setSwitch(control: Locator, checked: boolean): Promise<void> {
  if ((await control.isChecked()) !== checked) {
    await control.locator('xpath=ancestor::label[1]').click()
  }
  await expect(control).toBeChecked({ checked })
}

/**
 * On a phone, the figures of a form open large in their own sheet: opens the one
 * of `label`, types it and closes.
 */
export async function fillFigure(form: Locator, label: string, text: string): Promise<void> {
  await form.getByRole('button', { name: new RegExp(`^${label}: `) }).click()
  const sheet = form.getByRole('dialog', { name: label })
  await sheet.getByRole('textbox', { name: label }).fill(text)
  await sheet.getByRole('button', { name: 'Cerrar' }).click()
  await expect(sheet).toBeHidden()
}

/** The figure of a field is read whole: its text does not go past the box, nor the page past the screen. */
export async function expectWholeFigure(field: Locator): Promise<void> {
  await expect
    .poll(() =>
      field.evaluate((element) => ({
        field: element.scrollWidth - element.clientWidth,
        page: document.documentElement.scrollWidth - window.innerWidth,
      })),
    )
    .toEqual({ field: 0, page: 0 })
}

/** With the browser's text enlarged on a phone: at double size and 320 px wide unless told otherwise. */
export async function useLargeText(page: Page, percent = 200, width = 320): Promise<void> {
  await page.setViewportSize({ width, height: 690 })
  await page.addStyleTag({ content: `html { font-size: ${percent}% !important }` })
}

/** Every item is read whole: its text stays inside its group, on screen, and off the other items. */
export async function expectItemsFit(group: Locator, count: number): Promise<void> {
  await expect
    .poll(() =>
      group.evaluate((element) => {
        const box = element.getBoundingClientRect()
        const texts = [...element.children].map((item) => {
          const range = document.createRange()
          range.selectNodeContents(item)
          return { name: item.textContent.trim(), rect: range.getBoundingClientRect(), item }
        })
        const cut = texts.filter(({ rect, item }) => {
          const own = item.getBoundingClientRect()
          return (
            rect.left < Math.max(box.left, own.left, 0) - 1 ||
            rect.right > Math.min(box.right, own.right, innerWidth) + 1
          )
        })
        return { count: texts.length, cut: cut.map(({ name }) => name) }
      }),
    )
    .toEqual({ count, cut: [] })
}

/** What each element holds fits its own box: no name ends in «…» and nothing sticks out. */
export async function expectNotCut(items: Locator): Promise<void> {
  await expect(items).not.toHaveCount(0)
  await expect
    .poll(() =>
      items.evaluateAll((elements) =>
        elements
          .filter((element) => element.scrollWidth > element.clientWidth)
          .map((element) => element.textContent?.trim()),
      ),
    )
    .toEqual([])
}

/** Every element is whole between the two sides of the screen, so it can be read and pressed. */
export async function expectOnScreen(items: Locator): Promise<void> {
  await expect(items).not.toHaveCount(0)
  await expect
    .poll(() =>
      items.evaluateAll((elements) =>
        elements
          .filter((element) => {
            const { left, right } = element.getBoundingClientRect()
            return left < -1 || right > window.innerWidth + 1
          })
          .map((element) => element.getAttribute('aria-label') ?? element.textContent?.trim()),
      ),
    )
    .toEqual([])
}
