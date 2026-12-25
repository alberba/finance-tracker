import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { expect, it } from 'vitest'

import SetupEntityList from '../../src/neon/onboarding/steps/SetupEntityList.vue'
import { useFinancialStateStore } from '../../src/stores/financial-state'

it('en la puesta en marcha, un saldo que no se entiende avisa bajo su campo y no crea la cuenta', async () => {
  setActivePinia(createPinia())
  const wrapper = mount(SetupEntityList, { props: { kind: 'cash' } })
  const before = useFinancialStateStore().state.accounts.length
  const [name, balance] = wrapper.findAll('form input')
  await name.setValue('Cuenta nómina')
  await balance.setValue('abc')
  await wrapper.get('form').trigger('submit')

  const error = wrapper.get('[role="alert"]')
  expect(error.text()).toBe('El saldo inicial no es un número.')
  expect(balance.attributes('aria-describedby')).toBe(error.attributes('id'))
  expect(useFinancialStateStore().state.accounts).toHaveLength(before)

  // The currency alone is an empty balance: it starts at zero.
  await balance.setValue('US$')
  await wrapper.get('form').trigger('submit')
  expect(useFinancialStateStore().state.accounts).toHaveLength(before + 1)
  wrapper.unmount()
})
