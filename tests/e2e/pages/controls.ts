import { expect, type Locator } from '@playwright/test'

/** ToggleSwitch draws a track over a hidden input; hit its visible label. */
export async function setSwitch(control: Locator, checked: boolean): Promise<void> {
  if ((await control.isChecked()) !== checked) {
    await control.locator('xpath=ancestor::label[1]').click()
  }
  await expect(control).toBeChecked({ checked })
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
