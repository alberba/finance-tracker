import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { expectWholeFigure } from './pages/controls'
import { expectSyncCommand } from './pages/sync'
import {
  editScenarioState,
  holdQuotedAndUnquoted,
  leaveTitlesOut,
  readScenarioState,
  serveMarchCloses,
} from './seed-sync'

/**
 * Patrimonio (#435), desktop. The clock sits on 20 March 2026: the seed closes January and
 * February, and March is still open.
 */
test.use({ fixedTime: '2026-03-20T12:00:00Z' })

const section = (page: Page) => page.locator('#wealth')
const net = (page: Page) => section(page).locator('[data-wealth-net]')
const status = (page: Page) => section(page).locator('[data-wealth-status]')

/** «−1.234,56 €» → -1234.56. */
function money(text: string): number {
  const clean = text
    .replace(/[^\d,−-]/g, '')
    .replace('−', '-')
    .replace(',', '.')
  return Number(clean)
}

test.describe('Patrimonio', () => {
  test('el saldo se calcula en su campo a partir del que enseña', async ({ page, tracker }) => {
    await tracker.openWealth()
    await section(page).getByRole('button', { name: 'Cerrar marzo' }).click()
    const field = section(page).getByRole('textbox', { name: 'Saldo de Revolut en marzo' })
    const footer = section(page).locator('[data-close-status]')
    const untouched = await footer.innerText()
    const calculated = money((await field.getAttribute('placeholder')) ?? '')
    const before = money(await net(page).innerText())

    // It is all selected on entering: an operator goes on from it, a «-» starts a negative one.
    await field.click()
    await page.keyboard.type('+200-45,50')
    await expect(section(page).locator('[data-close-sum]')).toBeVisible()
    await expect.poll(async () => money(await net(page).innerText())).toBeCloseTo(before + 154.5, 2)
    await page.keyboard.press('Enter')
    await expect
      .poll(async () => money(await field.inputValue()))
      .toBeCloseTo(calculated + 154.5, 2)
    await page.keyboard.press('Escape')
    await expect(footer).toHaveText(untouched)
    await page.keyboard.type('-50*2')
    await field.blur()
    await expect(field).toHaveValue('−100,00')
  })

  test(
    'cierra marzo con un saldo apuntado y ve el patrimonio actualizado',
    { tag: '@smoke' },
    async ({ page, tracker }) => {
      await tracker.openWealth()
      await expect(status(page)).toHaveText('Marzo sin cerrar')
      const before = money(await net(page).innerText())

      await section(page).getByRole('button', { name: 'Cerrar marzo' }).click()
      await expect(
        section(page).getByRole('heading', { name: 'Balance por meses', level: 1 }),
      ).toBeVisible()

      const field = section(page).getByRole('textbox', { name: 'Saldo de Revolut en marzo' })
      const calculated = money((await field.getAttribute('placeholder')) ?? '')
      await field.fill('5000')
      const expected = before + (5000 - calculated)
      await expect.poll(async () => money(await net(page).innerText())).toBeCloseTo(expected, 2)
      await expect(section(page).locator('[data-close-status]')).toHaveText(
        '1 saldo editado, 9 inversiones pendientes',
      )

      const saved = expectSyncCommand(
        page,
        (command) => 'entityType' in command && command.entityType === 'wealthSnapshot',
      )
      await section(page).getByRole('button', { name: 'Cerrar marzo' }).click()
      await saved
      await expect(page.getByRole('status').filter({ hasText: 'Marzo cerrado.' })).toBeVisible()
      await expect(status(page)).toHaveText('Marzo cerrado')
      await expect(section(page).getByRole('button', { name: 'Marzo, cerrado' })).toBeVisible()

      await section(page).getByRole('button', { name: 'Patrimonio', exact: true }).click()
      await expect(status(page)).toHaveText('Marzo cerrado')
      await expect.poll(async () => money(await net(page).innerText())).toBeCloseTo(expected, 2)

      await tracker.reload()
      await tracker.openWealth()
      await expect.poll(async () => money(await net(page).innerText())).toBeCloseTo(expected, 2)
      await section(page)
        .getByRole('button', { name: /^Revolut: / })
        .click()
      await expect(
        page.getByRole('dialog', { name: 'Revolut' }).locator('[data-account-value]'),
      ).toHaveText('5.000,00 €')
    },
  )
})

test.describe('El 2 de enero de 2027, sin ningún cierre', () => {
  test.use({ fixedTime: '2027-01-02T12:00:00Z' })

  test('el patrimonio conserva lo de 2026 y Configuración dice de cuándo es el saldo', async ({
    page,
    tracker,
  }) => {
    await editScenarioState(page, (state) => {
      const [bank] = state.accounts
      state.accounts = [{ ...bank, openingBalance: 1000, openingYear: 2026 }]
      state.transactions = [
        {
          id: 'e2e-nomina',
          date: '2026-12-05',
          month: 12,
          type: 'income',
          accountId: bank.id,
          categoryId: null,
          description: 'Nómina',
          amount: 300,
        },
      ]
      state.wealthSnapshots = []
      state.twrLiquidityAccountIds = []
    })
    await tracker.openWealth()
    await expect(net(page)).toHaveText('1.300,00 €')

    await tracker.openSettings()
    const balance = page
      .locator('#settings')
      .getByLabel('Saldo de Revolut a 1 de enero de 2026', { exact: true })
    await balance.fill('1500')
    await balance.press('Enter')
    await expect(balance).toHaveValue(/^1\.500,00/)
    await tracker.openWealth()
    await expect(net(page)).toHaveText('1.800,00 €')
  })
})

/** November is still open in December: the cover offers it first, and the arrows reach the rest. */
test.describe('Cerrar un mes anterior', () => {
  test.use({ fixedTime: '2026-12-05T12:00:00Z' })

  test('la portada ofrece noviembre y las flechas llevan a diciembre', async ({
    page,
    tracker,
  }) => {
    await tracker.openWealth()
    await expect(status(page)).toHaveText('Noviembre sin cerrar')

    await section(page).getByRole('button', { name: 'Cerrar noviembre' }).click()
    await expect(section(page).getByRole('heading', { name: 'Cerrar noviembre' })).toBeVisible()
    await section(page).getByRole('button', { name: 'Mes siguiente' }).click()
    await expect(
      section(page).getByRole('button', { name: 'Cerrar diciembre' }),
    ).toHaveAccessibleDescription(
      'El cierre no incluirá lo que apuntes después en diciembre; podrás corregirlo.',
    )
    const next = section(page).getByRole('button', { name: 'Mes siguiente' })
    await expect(next).toHaveAttribute('aria-disabled', 'true')

    await section(page).getByRole('button', { name: 'Mes anterior' }).click()
    await expect(section(page).getByRole('heading', { name: 'Cerrar noviembre' })).toBeVisible()
    await expect(next).not.toHaveAttribute('aria-disabled', 'true')
    await expect(section(page).getByText('El cierre no incluirá')).toHaveCount(0)

    await section(page).getByRole('textbox', { name: 'Saldo de Revolut en noviembre' }).fill('1')
    await section(page).getByRole('button', { name: 'Descartar' }).click()
    await expect(section(page).getByRole('heading', { name: 'Cerrar noviembre' })).toBeFocused()

    await section(page).getByRole('button', { name: 'Cerrar noviembre' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Noviembre cerrado.' })).toBeVisible()
    await expect(status(page)).toHaveText('Noviembre cerrado')
    // The button is gone once closed: the focus stays in the card.
    await expect(section(page).getByRole('heading', { name: 'Saldos de noviembre' })).toBeFocused()

    await next.click()
    await expect(section(page).getByRole('heading', { name: 'Cerrar diciembre' })).toBeVisible()
  })
})

/** On 1 January, December of the year before is still open: the cover offers it first. */
test.describe('Cerrar diciembre en enero', () => {
  test.use({ fixedTime: '2027-01-01T12:00:00Z' })

  test('la portada ofrece cerrar diciembre de 2026 y, ya cerrado, enero', async ({
    page,
    tracker,
  }) => {
    await tracker.openWealth()
    await expect(status(page)).toHaveText('Diciembre sin cerrar')
    await section(page).getByRole('button', { name: 'Cerrar diciembre' }).click()
    await expect(status(page)).toHaveText('Diciembre 2026 sin cerrar')

    await section(page)
      .getByRole('textbox', { name: 'Saldo de Revolut en diciembre 2026' })
      .fill('5000')
    const saved = expectSyncCommand(
      page,
      (command) => 'entityType' in command && command.entityType === 'wealthSnapshot',
    )
    await section(page).getByRole('button', { name: 'Cerrar diciembre 2026' }).click()
    await saved
    await expect(status(page)).toHaveText('Diciembre 2026 cerrado')

    const { accounts, wealthSnapshots } = await readScenarioState(page)
    const revolut = accounts.find(({ name }) => name === 'Revolut')!.id
    const december = wealthSnapshots.find(({ year, month }) => year === 2026 && month === 12)
    expect(december?.balances[revolut]).toBe(5000)

    await section(page).getByRole('button', { name: 'Mes siguiente' }).click()
    await expect(section(page).getByRole('heading', { name: 'Cerrar enero' })).toBeVisible()
    await expect(
      section(page).locator('[data-ledger-group="cash"]').getByText('5.000,00 €', { exact: true }),
    ).toBeVisible()

    await tracker.reload()
    await tracker.openWealth()
    await expect(section(page).getByRole('button', { name: 'Cerrar enero' })).toBeVisible()
  })
})

/** On 5 April, March is closed late: its prices are those of 31 March, not today's. */
test.describe('Cerrar un mes con inversiones que cotizan', () => {
  test.use({ fixedTime: '2026-04-05T12:00:00Z' })

  test('cierra marzo escribiendo solo la inversión que no cotiza', async ({ page, tracker }) => {
    const asked = await serveMarchCloses(page)
    await holdQuotedAndUnquoted(page)
    await tracker.openWealth()
    await section(page).getByRole('button', { name: 'Cerrar marzo' }).click()

    const field = (name: string) =>
      section(page).getByRole('textbox', { name: `Saldo de ${name} en marzo` })
    const footer = section(page).locator('[data-close-status]')
    await expect(field('Bróker')).toHaveValue('1.200,00')
    await expect(field('Dólares')).toHaveValue('1.170,00')
    await expect(field('Plan')).toHaveValue('')
    await expect(field('Plan')).toHaveAccessibleDescription(
      'Pendiente PLAN no tiene fuente de precio',
    )
    await expect(footer).toHaveText('1 inversión pendiente')

    await field('Plan').fill('1250000')
    await field('Plan').blur()
    await expect(field('Plan')).toHaveValue('1.250.000,00')
    await expectWholeFigure(field('Plan'))
    await field('Plan').fill('1050')
    await expect(footer).toHaveText('1 saldo editado, sin cerrar')
    // Typing asks for nothing: one request per instrument and year.
    expect(asked.toSorted()).toEqual(['AAA', 'BBB'])

    const saved = expectSyncCommand(
      page,
      (command) => 'entityType' in command && command.entityType === 'wealthSnapshot',
    )
    await section(page).getByRole('button', { name: 'Cerrar marzo' }).click()
    await saved
    await expect(status(page)).toHaveText('Marzo cerrado')

    const { accounts, wealthSnapshots } = await readScenarioState(page)
    const march = wealthSnapshots.find(({ year, month }) => year === 2026 && month === 3)!
    const stored = (name: string) =>
      march.balances[accounts.find((account) => account.name === name)!.id]
    expect(['Bróker', 'Dólares', 'Plan'].map(stored)).toEqual([1200, 1170, 1050])

    // February is closed without these accounts: opening it proposes nothing, nor can it be saved.
    await section(page).getByRole('button', { name: 'Febrero, cerrado' }).click()
    const february = section(page).getByRole('textbox', { name: 'Saldo de Bróker en febrero' })
    await expect(february).toHaveValue('')
    await expect(february).toHaveAccessibleDescription('')
    await expect(section(page).getByRole('button', { name: 'Guardar cambios' })).toHaveCount(0)
    await february.fill('10')
    await expect(section(page).getByRole('button', { name: 'Guardar cambios' })).toBeVisible()
  })

  test('cerrar el mes en una cuenta con lo que cotiza y lo que no deja igual el patrimonio', async ({
    page,
    tracker,
  }) => {
    await serveMarchCloses(page)
    await page.route('**/api/market/quotes', (route) =>
      route.fulfill({
        json: {
          quotes: {
            'e2e-aaa': {
              instrumentId: 'e2e-aaa',
              price: 200,
              currency: 'EUR',
              timestamp: '2026-04-05T10:00:00Z',
              fetchedAt: '2026-04-05T10:00:00Z',
              dataType: 'market',
              source: 'mock-provider',
              status: 'fresh',
              isStale: false,
              previousClose: null,
              changePercent: null,
            },
          },
        },
      }),
    )
    await holdQuotedAndUnquoted(page)
    // «Bróker» holds AAA, bought at 100 €, and PLAN, which has no price.
    await editScenarioState(page, (state) => {
      const idOf = (name: string) => state.accounts.find((account) => account.name === name)!.id
      state.transactions = state.transactions.filter(
        ({ description }) => description !== 'Compra BBB',
      )
      state.transactions.find(
        ({ description }) => description === 'Compra PLAN',
      )!.destinationAccountId = idOf('Bróker')
    })
    await tracker.openWealth()
    await section(page).getByRole('button', { name: 'Cerrar marzo' }).click()
    await section(page).getByRole('button', { name: 'Mes siguiente' }).click()
    await expect(
      section(page).getByRole('textbox', { name: 'Saldo de Bróker en abril' }),
    ).toHaveValue('3.000,00')
    const before = await net(page).innerText()

    const saved = expectSyncCommand(
      page,
      (command) => 'entityType' in command && command.entityType === 'wealthSnapshot',
    )
    await section(page).getByRole('button', { name: 'Cerrar abril' }).click()
    await saved
    await expect(status(page)).toHaveText('Abril cerrado')

    await expect(net(page)).toHaveText(before)
    await tracker.reload()
    await expect(net(page)).toHaveText(before)
  })

  test('completa las compras sin títulos desde su aviso sin perder lo ya escrito', async ({
    page,
    tracker,
  }) => {
    await serveMarchCloses(page)
    await holdQuotedAndUnquoted(page)
    await leaveTitlesOut(page)
    await tracker.openWealth()
    await section(page).getByRole('button', { name: 'Cerrar marzo' }).click()
    const field = (name: string) =>
      section(page).getByRole('textbox', { name: `Saldo de ${name} en marzo` })
    await expect(field('Bróker')).toHaveAccessibleDescription(
      'Por revisar Faltan títulos anteriores a 2026 y 1 más',
    )
    await field('Plan').fill('1050')

    await section(page).getByRole('button', { name: 'Opciones de Bróker' }).press('Enter')
    await section(page).getByRole('button', { name: '2 compras sin títulos' }).press('Enter')

    const rows = tracker.transactionsSection.locator('[data-tx-id]')
    await expect(rows).toHaveCount(2)
    for (const purchase of ['Aportación 1', 'Aportación 2']) {
      await rows.filter({ hasText: purchase }).click()
      const detail = page.locator('[data-movement-detail]')
      await detail.getByRole('button', { name: 'Editar' }).click()
      await detail.getByLabel('Títulos').fill('1')
      await detail.getByLabel('Precio').fill('100')
      await detail.getByRole('button', { name: 'Guardar' }).click()
      await detail.getByRole('button', { name: 'Cerrar' }).click()
    }

    await page.goBack()
    await expect(field('Bróker')).toBeFocused()
    await expect(field('Plan')).toHaveValue('1.050,00')
    await expect(field('Bróker')).toHaveAccessibleDescription(
      'Por revisar Faltan títulos anteriores a 2026',
    )

    await section(page).getByRole('button', { name: 'Opciones de Bróker' }).click()
    await section(page).getByRole('switch', { name: 'Llevar Bróker a mano' }).click()
    await expect(field('Bróker')).toHaveAccessibleDescription('Por revisar La llevas a mano')
  })
})
