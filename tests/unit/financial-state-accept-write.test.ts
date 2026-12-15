import { setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createTestPinia } from '../helpers/pinia'

const showToast = vi.hoisted(() => vi.fn())
vi.mock('../../src/scripts/toast', () => ({ showToast }))

import { useFinancialStateStore } from '../../src/stores/financial-state'

beforeEach(() => {
  showToast.mockClear()
  setActivePinia(createTestPinia())
})

describe('acceptWrite — the acceptance half of a write', () => {
  it('returns true and stays quiet when the publish queues', async () => {
    const store = useFinancialStateStore()

    await expect(
      store.acceptWrite(async () => true, { failureMessage: 'No se pudo guardar.' }),
    ).resolves.toBe(true)
    expect(showToast).not.toHaveBeenCalled()
  })

  it('a publish that reports false surfaces the failure message once', async () => {
    const store = useFinancialStateStore()

    await expect(
      store.acceptWrite(async () => false, { failureMessage: 'No se pudo guardar.' }),
    ).resolves.toBe(false)
    expect(showToast).toHaveBeenCalledTimes(1)
    expect(showToast).toHaveBeenCalledWith('No se pudo guardar.')
  })

  it('a rejected publish is a failed save, not an escaping rejection', async () => {
    const store = useFinancialStateStore()

    await expect(
      store.acceptWrite(
        async () => {
          throw new Error('storage gone')
        },
        { failureMessage: 'No se pudo guardar.' },
      ),
    ).resolves.toBe(false)
    expect(showToast).toHaveBeenCalledWith('No se pudo guardar.')
  })

  it('without a failure message a failed publish stays quiet (sync-store surfacing owns it)', async () => {
    const store = useFinancialStateStore()

    await expect(store.acceptWrite(async () => false)).resolves.toBe(false)
    expect(showToast).not.toHaveBeenCalled()
  })
})
