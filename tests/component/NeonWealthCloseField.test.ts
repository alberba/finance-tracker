import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'

import type { SnapshotField } from '../../src/composables/useSnapshotEdit'
import NeonWealthCloseField from '../../src/neon/sections/wealth/NeonWealthCloseField.vue'

const proposal = (text: string, parsed: number): SnapshotField => ({
  text,
  parsed,
  invalid: false,
  edited: false,
  typed: false,
  effective: parsed,
})

it('un precio que llega con el campo enfocado espera a que se salga de él', async () => {
  const wrapper = mount(NeonWealthCloseField, {
    props: {
      field: proposal('8611,86', 8611.86),
      label: 'Saldo de Fondo en marzo',
      placeholder: '',
      filled: true,
    },
  })
  const input = wrapper.get('input')

  await input.trigger('focus')
  await wrapper.setProps({ field: proposal('8612,3', 8612.3) })
  expect(input.element.value).toBe('8611,86')

  await input.trigger('blur')
  expect(input.element.value).toBe('8.612,30')
  wrapper.unmount()
})
