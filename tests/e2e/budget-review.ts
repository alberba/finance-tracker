import type { Page } from '@playwright/test'
import type { Month } from '../../src/lib/month'
import type { State } from '../../src/scripts/types'
import { editScenarioState } from './seed-sync'

/** A movement of last December: with it, February closes with three months of history. */
export async function seedHistory(page: Page): Promise<void> {
  await editScenarioState(page, addHistory)
}

function addHistory(state: State): void {
  state.transactions.push({
    ...state.transactions.find((tx) => tx.type === 'income')!,
    id: 'e2e-december',
    date: '2025-12-10',
    month: 12,
  })
}

/** Leaves Regalo and Salud with nothing to change in the review of February. */
export async function seedReviewInOrder(page: Page): Promise<void> {
  // Both average within their budget of 100; only Salud went over in February.
  const spent = { Regalo: [90, 90], Salud: [80, 120] }
  await editScenarioState(page, (state) => {
    addHistory(state)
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
