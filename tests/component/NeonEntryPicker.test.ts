import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'

import NeonEntryPicker from '../../src/neon/entry/NeonEntryPicker.vue'

it('el Intro que confirma una composición (IME) no elige la primera coincidencia', async () => {
  const wrapper = mount(NeonEntryPicker, {
    props: {
      label: 'Categoría',
      searchable: true,
      modelValue: 'ocio',
      options: [
        { value: 'ocio', label: 'Ocio' },
        { value: 'comida', label: 'Comida' },
      ],
    },
  })
  // happy-dom has no popovers.
  Object.assign(wrapper.get('[popover]').element, { hidePopover() {} })
  const search = wrapper.get('[role="searchbox"]')
  await search.setValue('comi')

  await search.trigger('keydown', { key: 'Enter', isComposing: true })
  expect(wrapper.emitted('update:modelValue')).toBeUndefined()

  await search.trigger('keydown', { key: 'Enter' })
  expect(wrapper.emitted('update:modelValue')).toEqual([['comida']])
  wrapper.unmount()
})
