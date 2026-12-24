import type { Page } from '@playwright/test'
import type { Month } from '../../src/lib/month'
import { editScenarioState } from './seed-sync'

/** Leaves Regalo and Salud with nothing to change in the review of February. */
export async function seedReviewInOrder(page: Page): Promise<void> {
  // Both average within their budget of 100; only Salud went over in February.
  const spent = { Regalo: [90, 90], Salud: [80, 120] }
  await editScenarioState(page, (state) => {
    for (const [name, amounts] of Object.entries(spent)) {
      const categoryId = state.categories.find((c) => c.kind === 'expense' && c.name === name)!.id
      state.budgetCells = state.budgetCells.filter((cell) => cell.categoryId !== categoryId)
      state.transactions = state.transactions.filter((tx) => tx.categoryId !== categoryId)
      amounts.forEach((amount, index) => {
        const month = (index + 1) as Month
        state.budgetCells.push({ categoryId, year: state.year, month, amount: 100 })
        state.transactions.push({
          id: `e2e-${name}-${month}`,
          date: `2026-0${month}-05`,
          month,
          type: 'expense',
          accountId: state.accounts[0].id,
          categoryId,
          description: `e2e ${name}`,
          amount,
        })
      })
    }
  })
}
